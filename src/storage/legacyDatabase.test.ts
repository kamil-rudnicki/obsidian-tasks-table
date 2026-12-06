import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import initSqlJs, { type Database } from 'sql.js'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { defaultSettings } from '@shared/settingsTypes'
import { createDefaultViewConfig } from '@shared/taskColumns'
import { DataStore, type DataStorage } from './dataStore'
import { readLegacyDatabase } from './legacyDatabase'
import { loadStoredData, type LegacyFile } from './loadStoredData'
import { createSettingsRepository } from './settingsRepository'
import { parseColumnNames, readSqliteFile, SqliteReadError } from './sqliteReader'
import { serializeStoredData, type StoredData } from './storedData'
import { createViewsRepository } from './viewsRepository'

afterEach(() => {
  vi.restoreAllMocks()
})

const require = createRequire(import.meta.url)
const sqlJs = initSqlJs({
  wasmBinary: new Uint8Array(readFileSync(require.resolve('sql.js/dist/sql-wasm.wasm'))).buffer,
})

// The tables Tasks Table 0.5.0 created, as its migrations wrote them.
const legacySchema = `
  create table if not exists schema_migrations (
    name text primary key,
    checksum text not null,
    applied_at text not null
  ) strict;

  -- One row per general setting. \`value\` holds JSON.
  create table settings (
    name text primary key,
    value text not null
  ) strict;

  -- Saved table views. \`config\` holds the filters, sorting and columns as JSON.
  create table views (
    id text primary key,
    name text not null,
    position integer not null,
    config text not null,
    created_at text not null,
    updated_at text not null
  ) strict;

  insert into schema_migrations values ('0001_create_settings_and_views', 'checksum', '2026-11-01T10:00:00.000Z');
`

const createDatabase = async (sql: string): Promise<Database> => {
  const SQL = await sqlJs
  const database = new SQL.Database()
  database.exec(sql)
  return database
}

// What sql.js reads from the table, in row id order, as the reader gives it.
const selectAll = (database: Database, table: string) => {
  const [result] = database.exec(`select * from ${table} order by rowid`)
  return { columns: result.columns, rows: result.values.map((row) => row.map((value) => value ?? null)) }
}

const insertView = (database: Database, view: { id: string; name: string; position: number; config: string }) => {
  database.run('insert into views values (?, ?, ?, ?, ?, ?)', [
    view.id,
    view.name,
    view.position,
    view.config,
    '2026-11-01T10:00:00.000Z',
    '2026-11-02T10:00:00.000Z',
  ])
}

// A valid config that gets longer with `size`, so large ones need overflow pages.
const longConfig = (size: number) =>
  JSON.stringify({
    ...createDefaultViewConfig(),
    collapsedGroups: Array.from({ length: size }, (_, index) => `group:zadanie ✅ ${index}>subgroup:ważne`),
  })

describe('readSqliteFile', () => {
  test.each([512, 4096, 65536])(
    'reads the tables as sql.js does, with interior and overflow pages of %i bytes',
    async (pageSize) => {
      const database = await createDatabase(`pragma page_size = ${pageSize}; ${legacySchema}`)
      database.run('insert into settings values (?, ?)', ['newTaskHeading', JSON.stringify('Zadania 🗂️ ąę')])
      for (let index = 0; index < 150; index += 1) {
        insertView(database, { id: `view-${index}`, name: `Widok ${index} 🙂`, position: index, config: longConfig(index) })
      }
      // Longer than two pages of the largest size.
      insertView(database, { id: 'large', name: 'Large', position: 150, config: 'ł'.repeat(80_000) })
      // Free pages and free space inside pages, as a used file has.
      database.run("delete from views where cast(substr(id, 6) as integer) % 3 = 0")
      const bytes = database.export()

      const file = readSqliteFile(bytes)
      expect(database.exec('pragma page_size')[0].values[0][0]).toBe(pageSize)
      for (const table of ['schema_migrations', 'settings', 'views']) {
        expect(file.readTable(table)).toEqual(selectAll(database, table))
      }
    },
  )

  test.each(['UTF-16le', 'UTF-16be'])('reads text saved as %s', async (encoding) => {
    const database = await createDatabase(`pragma encoding = '${encoding}'; ${legacySchema}`)
    insertView(database, { id: 'a', name: 'Zażółć gęślą jaźń 📅', position: 0, config: longConfig(400) })

    expect(readSqliteFile(database.export()).readTable('views')).toEqual(selectAll(database, 'views'))
  })

  test('reads every type of value', async () => {
    const database = await createDatabase(`
      create table "value types" (value);
      insert into "value types" values
        (null), (0), (1), (-1), (127), (-128), (32767), (-32768), (8388607), (-8388608),
        (2147483647), (-2147483648), (140737488355327), (-140737488355328),
        (9007199254740991), (9007199254740992), (9223372036854775807), (-9223372036854775808),
        (1.5), (-0.25), (1e300), (x'00ff10'), (x''), (''), ('tekst');
    `)

    expect(readSqliteFile(database.export()).readTable('value types')?.rows.flat()).toEqual([
      null,
      0,
      1,
      -1,
      127,
      -128,
      32767,
      -32768,
      8388607,
      -8388608,
      2147483647,
      -2147483648,
      140737488355327,
      -140737488355328,
      9007199254740991,
      9007199254740992n,
      9223372036854775807n,
      -9223372036854775808n,
      1.5,
      -0.25,
      1e300,
      new Uint8Array([0, 255, 16]),
      new Uint8Array([]),
      '',
      'tekst',
    ])
  })

  test('names the columns as the table defines them, also columns added later', async () => {
    const database = await createDatabase(`
      create table Notes ("full name" text, [kind] integer, \`size\` real, plain,
        primary key ("full name"), check (kind > 0));
      insert into notes values ('a', 1, 2.5, x'01');
      alter table notes add column added text default 'x';
      insert into notes values ('b', 2, 3.5, null, 'y');
    `)

    expect(readSqliteFile(database.export()).readTable('notes')).toEqual({
      columns: ['full name', 'kind', 'size', 'plain', 'added'],
      // sql.js shows the default of a column added later; the reader gives null.
      rows: [
        ['a', 1, 2.5, new Uint8Array([1]), null],
        ['b', 2, 3.5, null, 'y'],
      ],
    })
    expect(parseColumnNames('create table t (a, "b ""c""" text, -- note\n d /* (e, f) */ default (1 + 2), unique (a))')).toEqual([
      'a',
      'b "c"',
      'd',
    ])
  })

  test('gives null for a table the file does not have', async () => {
    const database = await createDatabase(legacySchema)

    expect(readSqliteFile(database.export()).readTable('missing')).toBeNull()
  })

  test('refuses files that are not SQLite databases or are damaged', async () => {
    expect(() => readSqliteFile(new TextEncoder().encode('{"settings": {}}'))).toThrow(SqliteReadError)
    expect(() => readSqliteFile(new Uint8Array(4096))).toThrow('it is not a SQLite database')

    const database = await createDatabase(`pragma page_size = 512; ${legacySchema}`)
    for (let index = 0; index < 40; index += 1) {
      insertView(database, { id: `view-${index}`, name: 'View', position: index, config: longConfig(10) })
    }
    const bytes = database.export()
    const rootPage = database.exec("select rootpage from sqlite_master where name = 'views'")[0].values[0][0] as number
    const root = (rootPage - 1) * 512

    // A cut file: the tables continue on pages that are not there.
    expect(() => readSqliteFile(bytes.slice(0, root + 512)).readTable('views')).toThrow('is not in the file')

    // An interior page that points back to itself.
    expect(bytes[root]).toBe(5)
    const looped = bytes.slice()
    new DataView(looped.buffer).setUint32(root + 8, rootPage)
    expect(() => readSqliteFile(looped).readTable('views')).toThrow('a table page is used twice')

    // A page of a type that a table does not have.
    const wrongType = bytes.slice()
    wrongType[root] = 2
    expect(() => readSqliteFile(wrongType).readTable('views')).toThrow('is not a table page')
  })
})

describe('readLegacyDatabase', () => {
  test('reads the settings and views of a Tasks Table 0.5.0 file', async () => {
    const config = createDefaultViewConfig({ sorting: [{ id: 'dueDate', desc: false }] })
    const database = await createDatabase(legacySchema)
    database.run(`insert into settings values ('taskFormat', '"dataview"'), ('chatFolder', '"/Users/you/Projects"'),
      ('setDoneDate', 'not json'), ('removedSetting', '1')`)
    insertView(database, { id: 'b', name: 'Later', position: 1, config: JSON.stringify(config) })
    insertView(database, { id: 'a', name: 'First', position: 0, config: 'not json' })

    expect(readLegacyDatabase(database.export())).toEqual({
      data: {
        // A value that is not JSON read as the default, and still does.
        settings: { taskFormat: 'dataview', chatFolder: '/Users/you/Projects', removedSetting: 1 },
        views: [
          { id: 'b', name: 'Later', position: 1, config, createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-02T10:00:00.000Z' },
          { id: 'a', name: 'First', position: 0, config: null, createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-02T10:00:00.000Z' },
        ],
      },
      unreadRows: 0,
    })
  })

  test('counts the rows it cannot read', async () => {
    const database = await createDatabase(`
      create table settings (name, value);
      create table views (id, name, position, config, created_at, updated_at);
      insert into settings values ('taskFormat', '"emoji"'), (1, '"x"');
      insert into views values ('a', 'Open', 'first', '{}', 'now', 'now'), ('b', 'Done', 2, '{}', 'now', 'now');
    `)

    const legacy = readLegacyDatabase(database.export())
    expect(legacy.unreadRows).toBe(2)
    expect(legacy.data.settings).toEqual({ taskFormat: 'emoji' })
    expect(legacy.data.views.map((view) => view.id)).toEqual(['b'])
  })
})

const memoryStorage = (initial: unknown = null) => {
  let saved = initial
  const storage = {
    load: vi.fn(() => Promise.resolve(saved === null ? null : (JSON.parse(JSON.stringify(saved)) as unknown))),
    save: vi.fn((data: unknown) => {
      saved = data
      return Promise.resolve()
    }),
  } satisfies DataStorage
  return storage
}

const memoryLegacyFile = (bytes: Uint8Array | null) =>
  ({
    read: vi.fn(() => Promise.resolve(bytes)),
    remove: vi.fn(() => Promise.resolve()),
  }) satisfies LegacyFile

const createLegacyFile = async () => {
  const database = await createDatabase(legacySchema)
  database.run(`insert into settings values ('taskFormat', '"dataview"'), ('moveClosedToToday', '"always"')`)
  insertView(database, { id: 'today', name: 'Today', position: 4, config: longConfig(300) })
  insertView(database, { id: 'open', name: 'Open', position: 0, config: JSON.stringify(createDefaultViewConfig()) })
  return database.export()
}

describe('loadStoredData', () => {
  test('moves the settings and views of the old file to data.json, then removes the file', async () => {
    const storage = memoryStorage()
    const legacyFile = memoryLegacyFile(await createLegacyFile())

    const loaded = await loadStoredData(storage, legacyFile)

    expect(loaded.legacyFile).toBe('moved')
    expect(storage.save).toHaveBeenCalledWith(serializeStoredData(loaded.data))
    expect(legacyFile.remove).toHaveBeenCalledOnce()

    const store = new DataStore(loaded.data, storage)
    expect(createSettingsRepository(store).getSettings()).toEqual({
      ...defaultSettings,
      taskFormat: 'dataview',
      moveClosedToToday: 'always',
    })
    expect(createViewsRepository(store).listViews()).toMatchObject([
      { id: 'open', name: 'Open', position: 0, config: createDefaultViewConfig() },
      { id: 'today', name: 'Today', position: 4, config: JSON.parse(longConfig(300)) as unknown },
    ])
  })

  test('reads data.json when it is there and leaves the old file alone', async () => {
    const data: StoredData = { settings: { taskFormat: 'dataview' }, views: [] }
    const legacyFile = memoryLegacyFile(await createLegacyFile())

    expect(await loadStoredData(memoryStorage(serializeStoredData(data)), legacyFile)).toEqual({ data, legacyFile: 'none' })
    expect(legacyFile.read).not.toHaveBeenCalled()
    expect(legacyFile.remove).not.toHaveBeenCalled()
  })

  test('starts with no data when there is no file', async () => {
    const storage = memoryStorage()

    expect(await loadStoredData(storage, memoryLegacyFile(null))).toEqual({
      data: { settings: {}, views: [] },
      legacyFile: 'none',
    })
    expect(storage.save).not.toHaveBeenCalled()
  })

  test('keeps the old file when it cannot be read', async () => {
    const storage = memoryStorage()
    const legacyFile = memoryLegacyFile(new TextEncoder().encode('not a database'))
    vi.spyOn(console, 'error').mockImplementation(() => undefined)

    expect(await loadStoredData(storage, legacyFile)).toEqual({ data: { settings: {}, views: [] }, legacyFile: 'kept' })
    expect(legacyFile.remove).not.toHaveBeenCalled()
  })

  test('keeps the old file when data.json does not read back the same', async () => {
    const storage = memoryStorage()
    storage.save.mockResolvedValue(undefined)
    const legacyFile = memoryLegacyFile(await createLegacyFile())
    vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const loaded = await loadStoredData(storage, legacyFile)
    expect(loaded.legacyFile).toBe('kept')
    expect(loaded.data.views).toHaveLength(2)
    expect(legacyFile.remove).not.toHaveBeenCalled()
  })

  test('keeps the old file when some rows cannot be read', async () => {
    const database = await createDatabase(`
      create table settings (name, value);
      create table views (id, name, position, config, created_at, updated_at);
      insert into views values (1, 'Open', 0, '{}', 'now', 'now');
    `)
    const storage = memoryStorage()
    const legacyFile = memoryLegacyFile(database.export())
    vi.spyOn(console, 'error').mockImplementation(() => undefined)

    expect(await loadStoredData(storage, legacyFile)).toEqual({ data: { settings: {}, views: [] }, legacyFile: 'kept' })
    expect(storage.save).toHaveBeenCalledOnce()
    expect(legacyFile.remove).not.toHaveBeenCalled()
  })
})
