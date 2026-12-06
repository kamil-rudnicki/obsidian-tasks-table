import { createDefaultViewConfig, defaultViews } from '@shared/taskColumns'
import { UserError } from '@shared/userError'
import {
  viewConfigSchema,
  type CreateViewInput,
  type UpdateViewInput,
  type View,
  type ViewConfig,
} from '@shared/viewTypes'
import type { DataStore } from './dataStore'
import type { StoredView } from './storedData'

const parseConfig = (config: unknown): ViewConfig => {
  const result = viewConfigSchema.safeParse(config)
  return result.success ? result.data : createDefaultViewConfig()
}

const toView = (view: StoredView): View => ({ ...view, config: parseConfig(view.config) })

// Views in the order of their position, then of their creation.
const compareViews = (a: StoredView, b: StoredView): number =>
  a.position - b.position || (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0)

export const createViewsRepository = (store: DataStore) => {
  const findView = (id: string): StoredView => {
    const view = store.data.views.find((candidate) => candidate.id === id)

    if (!view) {
      throw new UserError('This view no longer exists.')
    }

    return view
  }

  const listViews = (): View[] => [...store.data.views].sort(compareViews).map(toView)

  const createStoredViews = (inputs: CreateViewInput[]): StoredView[] => {
    const now = new Date().toISOString()
    const start = Math.max(-1, ...store.data.views.map((view) => view.position)) + 1

    return inputs.map(({ name, config }, index) => ({
      id: crypto.randomUUID(),
      name,
      position: start + index,
      config: structuredClone(config),
      createdAt: now,
      updatedAt: now,
    }))
  }

  const createView = (input: CreateViewInput): View => {
    const [view] = createStoredViews([input])
    store.update((data) => ({ ...data, views: [...data.views, view] }))
    return toView(view)
  }

  const updateView = ({ id, name, config }: UpdateViewInput): View => {
    const view = findView(id)
    const updated: StoredView = {
      ...view,
      name: name ?? view.name,
      config: config ?? view.config,
      updatedAt: new Date().toISOString(),
    }

    store.update((data) => ({
      ...data,
      views: data.views.map((candidate) => (candidate.id === id ? updated : candidate)),
    }))

    return toView(updated)
  }

  const deleteView = (id: string): void => {
    findView(id)

    if (store.data.views.length <= 1) {
      throw new UserError('Keep at least one view.')
    }

    store.update((data) => ({ ...data, views: data.views.filter((view) => view.id !== id) }))
  }

  const seedDefaultViews = (): void => {
    if (store.data.views.length > 0) {
      return
    }

    const views = createStoredViews(defaultViews)
    store.update((data) => ({ ...data, views }))
  }

  return { listViews, createView, updateView, deleteView, seedDefaultViews }
}

export type ViewsRepository = ReturnType<typeof createViewsRepository>
