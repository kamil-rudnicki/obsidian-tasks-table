import { afterEach, describe, expect, test, vi } from 'vitest'
import { defaultSettings } from '@shared/settingsTypes'
import { createDefaultViewConfig } from '@shared/taskColumns'
import { DataStore, type DataStorage } from './dataStore'
import { createSettingsRepository } from './settingsRepository'
import { createEmptyStoredData, parseStoredData, serializeStoredData, type StoredData } from './storedData'
import { createViewsRepository } from './viewsRepository'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

// Like Obsidian's `loadData` and `saveData`: the data goes through JSON.
const memoryStorage = (initial: unknown = null) => {
  let saved = initial === null ? null : JSON.stringify(initial)
  const storage = {
    load: vi.fn(() => Promise.resolve(saved === null ? null : (JSON.parse(saved) as unknown))),
    save: vi.fn((data: unknown) => {
      saved = JSON.stringify(data)
      return Promise.resolve()
    }),
    // Stands for a change that sync makes to the file.
    write: (data: unknown) => {
      saved = JSON.stringify(data)
    },
  } satisfies DataStorage & { write: (data: unknown) => void }
  return storage
}

const openStore = (data: StoredData = createEmptyStoredData()) => {
  const storage = memoryStorage()
  return { store: new DataStore(data, storage), storage }
}

const view = (id: string, position: number, createdAt = '2026-11-01T10:00:00.000Z') => ({
  id,
  name: id,
  position,
  config: createDefaultViewConfig(),
  createdAt,
  updatedAt: createdAt,
})

describe('stored data', () => {
  test('saves the version with the data and reads it back', () => {
    const data: StoredData = { settings: { taskFormat: 'dataview' }, views: [view('a', 0)] }

    expect(serializeStoredData(data)).toEqual({ version: 1, ...data })
    expect(parseStoredData(JSON.parse(JSON.stringify(serializeStoredData(data))))).toEqual(data)
  })

  test('keeps unknown settings and leaves out views it cannot read', () => {
    expect(
      parseStoredData({
        settings: { futureSetting: [1, 2] },
        views: [view('a', 0), { id: 'b', name: 'No dates', position: 1, config: {} }, 'view', { ...view('c', 2), config: undefined }],
      }),
    ).toEqual({ settings: { futureSetting: [1, 2] }, views: [view('a', 0), { ...view('c', 2), config: null }] })
    expect(parseStoredData({ settings: 'none', views: {} })).toEqual(createEmptyStoredData())
  })

  test('refuses data it does not know', () => {
    expect(() => parseStoredData('settings')).toThrow('does not contain Tasks Table data')
    expect(() => parseStoredData([])).toThrow('does not contain Tasks Table data')
    expect(() => parseStoredData({ version: 2, settings: {}, views: [] })).toThrow('newer version of the plugin')
  })
})

describe('data store', () => {
  test('saves once, shortly after a series of changes', async () => {
    vi.useFakeTimers()
    const { store, storage } = openStore()

    store.update((data) => ({ ...data, settings: { newTaskHeading: 'Tasks' } }))
    store.update((data) => ({ ...data, settings: { ...data.settings, taskFormat: 'dataview' } }))
    await vi.advanceTimersByTimeAsync(499)
    expect(storage.save).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(storage.save).toHaveBeenCalledExactlyOnceWith({
      version: 1,
      settings: { newTaskHeading: 'Tasks', taskFormat: 'dataview' },
      views: [],
    })
  })

  test('saves at once on flush, and only when something changed', async () => {
    const { store, storage } = openStore()

    await store.flush()
    expect(storage.save).not.toHaveBeenCalled()

    store.update((data) => ({ ...data, settings: { newTaskHeading: 'Tasks' } }))
    await store.flush()
    await store.flush()
    expect(storage.save).toHaveBeenCalledOnce()
  })

  test('tries again on the next flush when a save fails', async () => {
    const { store, storage } = openStore()
    storage.save.mockRejectedValueOnce(new Error('Disk full'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    store.update((data) => ({ ...data, settings: { newTaskHeading: 'Tasks' } }))
    await store.flush()
    expect(error).toHaveBeenCalledOnce()

    await store.flush()
    expect(storage.save).toHaveBeenCalledTimes(2)
    expect(await storage.load()).toMatchObject({ settings: { newTaskHeading: 'Tasks' } })
  })

  test('takes the data that sync saved, unless a change here is not saved yet', async () => {
    const { store, storage } = openStore()
    const synced = { version: 1, settings: { taskFormat: 'dataview' }, views: [view('a', 0)] }

    storage.write(synced)
    expect(await store.reload()).toBe(true)
    expect(store.data).toEqual(parseStoredData(synced))

    store.update((data) => ({ ...data, settings: { newTaskHeading: 'Tasks' } }))
    storage.write({ ...synced, settings: {} })
    expect(await store.reload()).toBe(false)
    expect(store.data.settings).toEqual({ newTaskHeading: 'Tasks' })

    await store.flush()
    expect(await storage.load()).toMatchObject({ settings: { newTaskHeading: 'Tasks' } })
  })

  test('keeps its data when the changed file cannot be read', async () => {
    const { store, storage } = openStore({ settings: { taskFormat: 'dataview' }, views: [] })
    vi.spyOn(console, 'error').mockImplementation(() => undefined)

    storage.write({ version: 9, settings: {}, views: [] })
    expect(await store.reload()).toBe(false)
    storage.load.mockRejectedValueOnce(new Error('Not JSON'))
    expect(await store.reload()).toBe(false)
    expect(store.data.settings).toEqual({ taskFormat: 'dataview' })
  })
})

describe('settings repository', () => {
  test('saves only the settings you change', () => {
    const { store } = openStore()
    const settings = createSettingsRepository(store)

    expect(settings.getSettings()).toEqual(defaultSettings)
    expect(settings.hasSetting('taskFormat')).toBe(false)
    expect(settings.updateSettings({ taskFormat: 'dataview', newTaskHeading: 'Inbox' })).toMatchObject({
      taskFormat: 'dataview',
      newTaskHeading: 'Inbox',
    })
    expect(settings.hasSetting('taskFormat')).toBe(true)
    expect(store.data.settings).toEqual({ taskFormat: 'dataview', newTaskHeading: 'Inbox' })
  })

  test('reads values that are not valid as their defaults and keeps unknown settings', () => {
    const { store } = openStore({
      settings: { taskFormat: 'blue', setDoneDate: 'yes', chatPrompt: 'Do it', newTaskHeading: 'Tasks', other: 1 },
      views: [],
    })
    const settings = createSettingsRepository(store)

    expect(settings.getSettings()).toEqual({ ...defaultSettings, newTaskHeading: 'Tasks' })
    settings.updateSettings({ setDoneDate: false })
    expect(store.data.settings).toMatchObject({ other: 1, taskFormat: 'blue', setDoneDate: false })
  })
})

describe('views repository', () => {
  test('seeds default views once and keeps at least one view', () => {
    const views = createViewsRepository(openStore().store)

    views.seedDefaultViews()
    views.seedDefaultViews()
    const seeded = views.listViews()
    expect(seeded.map((item) => [item.name, item.position])).toEqual([
      ['Open', 0],
      ['Upcoming', 1],
      ['Completed', 2],
      ['All tasks', 3],
    ])

    for (const item of seeded.slice(1)) {
      views.deleteView(item.id)
    }
    expect(() => views.deleteView(seeded[0].id)).toThrow('Keep at least one view.')
    expect(() => views.deleteView('missing')).toThrow('This view no longer exists.')
  })

  test('creates, renames and reconfigures views', () => {
    const { store } = openStore()
    const views = createViewsRepository(store)
    views.seedDefaultViews()
    const [open] = views.listViews()

    const created = views.createView({ name: 'Work', config: open.config })
    expect(created.position).toBe(4)

    const updated = views.updateView({
      id: created.id,
      name: 'Work tasks',
      config: { ...open.config, sorting: [{ id: 'note', desc: true }] },
    })
    expect(updated).toMatchObject({ name: 'Work tasks', config: { sorting: [{ id: 'note', desc: true }] } })
    expect(views.listViews().at(-1)).toEqual(updated)
    expect(store.data.views.at(-1)).toMatchObject({ name: 'Work tasks', config: { sorting: [{ id: 'note', desc: true }] } })
    expect(() => views.updateView({ id: 'missing' })).toThrow('This view no longer exists.')
  })

  test('lists views by position, then by creation, with a default config for one it cannot read', () => {
    const views = createViewsRepository(
      openStore({
        settings: {},
        views: [
          view('c', 2),
          { ...view('b', 1, '2026-11-02T10:00:00.000Z'), config: { filters: 'all' } },
          view('a', 1, '2026-11-01T10:00:00.000Z'),
        ],
      }).store,
    )

    const listed = views.listViews()
    expect(listed.map((item) => item.id)).toEqual(['a', 'b', 'c'])
    expect(listed[1].config).toEqual(createDefaultViewConfig())
  })
})
