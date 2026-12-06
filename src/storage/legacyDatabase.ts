import { readSqliteFile, type SqliteTable, type SqliteValue } from './sqliteReader'
import { createEmptyStoredData, type StoredData, type StoredView } from './storedData'

// Tasks Table 0.5.0 and older kept the settings and views in this SQLite file
// in the plugin folder.
export const legacyDatabaseFileName = 'tasks-table.sqlite'

export type LegacyData = {
  data: StoredData
  // Rows that could not be read as a setting or a view.
  unreadRows: number
}

// A value that is not valid JSON read as the default before, and still does.
const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

const readRows = <Row>(
  table: SqliteTable | null,
  readRow: (value: (column: string) => SqliteValue) => Row | null,
): { rows: Row[]; unread: number } => {
  const rows: Row[] = []
  let unread = 0

  for (const values of table?.rows ?? []) {
    const row = readRow((column) => values[table?.columns.indexOf(column) ?? -1] ?? null)
    if (row === null) {
      unread += 1
    } else {
      rows.push(row)
    }
  }

  return { rows, unread }
}

// Reads the settings and views of the old SQLite file. Fails when the file
// cannot be read at all.
export const readLegacyDatabase = (bytes: Uint8Array): LegacyData => {
  const file = readSqliteFile(bytes)
  const data = createEmptyStoredData()

  // One row per setting you changed: `name`, and `value` as JSON.
  const settings = readRows(file.readTable('settings'), (value) => {
    const name = value('name')
    const json = value('value')
    return typeof name === 'string' && typeof json === 'string' ? { name, json } : null
  })
  for (const { name, json } of settings.rows) {
    const parsed = parseJson(json)
    if (parsed !== null) {
      data.settings[name] = parsed
    }
  }

  // One row per view. `config` holds the filters, sorting and columns as JSON.
  const views = readRows(file.readTable('views'), (value): StoredView | null => {
    const [id, name, position, config, createdAt, updatedAt] = [
      'id',
      'name',
      'position',
      'config',
      'created_at',
      'updated_at',
    ].map(value)
    if (
      typeof id !== 'string' ||
      id === '' ||
      typeof name !== 'string' ||
      typeof position !== 'number' ||
      typeof config !== 'string' ||
      typeof createdAt !== 'string' ||
      typeof updatedAt !== 'string'
    ) {
      return null
    }
    return { id, name, position, config: parseJson(config), createdAt, updatedAt }
  })
  data.views = views.rows

  return { data, unreadRows: settings.unread + views.unread }
}
