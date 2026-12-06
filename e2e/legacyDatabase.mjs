// Writes the SQLite file in which Tasks Table 0.5.0 and older kept the
// settings and views, with the tables its migrations made.
import { writeFile } from 'node:fs/promises'
import initSqlJs from 'sql.js'

const schema = `
  create table schema_migrations (
    name text primary key,
    checksum text not null,
    applied_at text not null
  ) strict;

  create table settings (
    name text primary key,
    value text not null
  ) strict;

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

export const writeLegacyDatabase = async (filePath, { settings, views }) => {
  const SQL = await initSqlJs()
  const database = new SQL.Database()
  database.exec(schema)
  for (const [name, value] of Object.entries(settings)) {
    database.run('insert into settings values (?, ?)', [name, JSON.stringify(value)])
  }
  for (const view of views) {
    database.run('insert into views values (?, ?, ?, ?, ?, ?)', [
      view.id,
      view.name,
      view.position,
      JSON.stringify(view.config),
      view.createdAt,
      view.updatedAt,
    ])
  }
  await writeFile(filePath, database.export())
  database.close()
}
