import { z } from 'zod'

// The plugin's `data.json`. Tasks are not stored here: the vault's Markdown
// notes are their only source.
//
// Values are kept as they were saved and checked when they are read, so a
// value that is not valid reads as its default and is not lost, and a setting
// from a newer plugin version stays in the file.
export type StoredView = {
  id: string
  name: string
  position: number
  // The filters, sorting and columns, checked with `viewConfigSchema` when read.
  config: unknown
  createdAt: string
  updatedAt: string
}

export type StoredData = {
  // Only the settings you changed. The others use their defaults.
  settings: Record<string, unknown>
  views: StoredView[]
}

// Increase it, with a conversion from the older shape, when the shape of
// `data.json` changes.
export const storedDataVersion = 1

export const createEmptyStoredData = (): StoredData => ({ settings: {}, views: [] })

const storedViewSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  position: z.number(),
  config: z.unknown(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

const storedDataSchema = z.object({
  version: z.number().optional(),
  settings: z.record(z.string(), z.unknown()).catch({}),
  views: z.array(z.unknown()).catch([]),
})

export const parseStoredData = (value: unknown): StoredData => {
  const result = storedDataSchema.safeParse(value)
  if (!result.success) {
    throw new Error('Tasks table: data.json does not contain Tasks Table data.')
  }

  const { version = storedDataVersion, settings, views } = result.data
  if (version > storedDataVersion) {
    throw new Error('Tasks table: data.json was saved by a newer version of the plugin. Update the plugin to open it.')
  }

  return {
    settings,
    views: views.flatMap((view) => {
      const parsed = storedViewSchema.safeParse(view)
      return parsed.success ? [{ ...parsed.data, config: parsed.data.config ?? null }] : []
    }),
  }
}

export const serializeStoredData = ({ settings, views }: StoredData) => ({
  version: storedDataVersion,
  settings,
  views,
})
