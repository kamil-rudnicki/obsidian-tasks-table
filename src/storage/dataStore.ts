import { parseStoredData, serializeStoredData, type StoredData } from './storedData'

// Where the data is saved: the plugin's `data.json`, through Obsidian's
// `loadData` and `saveData`. `load` gives null when there is no file, and
// fails when the file cannot be read.
export type DataStorage = {
  load: () => Promise<unknown>
  save: (data: unknown) => Promise<void>
}

const saveDelayMs = 500

// The settings and views in memory. Every change is saved shortly after, and
// at once on `flush()`.
export class DataStore {
  private saveTimer: number | null = null
  private saving: Promise<void> = Promise.resolve()
  private dirty = false

  constructor(
    private current: StoredData,
    private readonly storage: DataStorage,
  ) {}

  get data(): StoredData {
    return this.current
  }

  // `change` gives the new data and does not edit the data it gets.
  update(change: (data: StoredData) => StoredData): void {
    this.current = change(this.current)
    this.dirty = true
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer)
    }
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null
      void this.flush()
    }, saveDelayMs)
  }

  flush(): Promise<void> {
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer)
      this.saveTimer = null
    }

    this.saving = this.saving.then(async () => {
      if (!this.dirty) {
        return
      }
      this.dirty = false
      try {
        await this.storage.save(serializeStoredData(this.current))
      } catch (error) {
        this.dirty = true
        console.error('Tasks table: could not save the settings and views', error)
      }
    })

    return this.saving
  }

  // Reads `data.json` again after sync changed it. A change made here that
  // is not saved yet is newer, so it stays and replaces the file soon.
  // Returns true when the data changed.
  async reload(): Promise<boolean> {
    await this.saving
    if (this.dirty) {
      return false
    }

    let data: StoredData
    try {
      const saved = await this.storage.load()
      if (saved === null) {
        return false
      }
      data = parseStoredData(saved)
    } catch (error) {
      console.error('Tasks table: could not read the changed settings and views', error)
      return false
    }

    if (this.dirty) {
      return false
    }
    this.current = data
    return true
  }
}
