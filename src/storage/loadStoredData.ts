import type { DataStorage } from './dataStore'
import { readLegacyDatabase, type LegacyData } from './legacyDatabase'
import { createEmptyStoredData, parseStoredData, serializeStoredData, type StoredData } from './storedData'

// The SQLite file of Tasks Table 0.5.0 and older.
export type LegacyFile = {
  // Null when there is no file.
  read: () => Promise<Uint8Array | null>
  remove: () => Promise<void>
}

export type LoadedData = {
  data: StoredData
  // `moved`: the old file's data is now in `data.json`, and the file is removed.
  // `kept`: some of its data could not be moved, so the file stays.
  legacyFile: 'none' | 'moved' | 'kept'
}

// Reads `data.json`. On the first start after an update from 0.5.0 or older,
// there is no `data.json` yet: the settings and views move to it from the old
// SQLite file, which is removed only when `data.json` reads back the same.
export const loadStoredData = async (storage: DataStorage, legacyFile: LegacyFile): Promise<LoadedData> => {
  const saved = await storage.load()
  if (saved !== null) {
    return { data: parseStoredData(saved), legacyFile: 'none' }
  }

  const bytes = await legacyFile.read()
  if (!bytes) {
    return { data: createEmptyStoredData(), legacyFile: 'none' }
  }

  let legacy: LegacyData
  try {
    legacy = readLegacyDatabase(bytes)
  } catch (error) {
    console.error('Tasks table: could not read the settings and views in the old SQLite file', error)
    return { data: createEmptyStoredData(), legacyFile: 'kept' }
  }

  const { data, unreadRows } = legacy
  const json = serializeStoredData(data)
  await storage.save(json)
  const written = await storage.load()
  if (JSON.stringify(written) !== JSON.stringify(json)) {
    // `data.json` was not saved; the next start tries again.
    console.error('Tasks table: could not save the settings and views from the old SQLite file')
    return { data, legacyFile: 'kept' }
  }
  if (unreadRows > 0) {
    console.error(`Tasks table: could not read ${unreadRows} rows of the old SQLite file`)
    return { data, legacyFile: 'kept' }
  }

  try {
    await legacyFile.remove()
  } catch (error) {
    // `data.json` is read from now on, so the old file is no longer used.
    console.error('Tasks table: could not remove the old SQLite file', error)
  }
  return { data, legacyFile: 'moved' }
}
