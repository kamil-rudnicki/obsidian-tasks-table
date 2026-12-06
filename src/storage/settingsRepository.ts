import {
  defaultSettings,
  settingNames,
  settingSchemas,
  type SettingName,
  type Settings,
  type SettingsPatch,
} from '@shared/settingsTypes'
import type { DataStore } from './dataStore'

const parseValue = (name: SettingName, value: unknown): unknown => {
  const result = settingSchemas[name].safeParse(value)
  return result.success ? result.data : defaultSettings[name]
}

export const createSettingsRepository = (store: DataStore) => {
  const getSettings = (): Settings => {
    const saved = store.data.settings
    const settings: Record<string, unknown> = { ...defaultSettings }

    for (const name of settingNames) {
      if (Object.hasOwn(saved, name)) {
        settings[name] = parseValue(name, saved[name])
      }
    }

    return settings as Settings
  }

  const hasSetting = (name: SettingName): boolean => Object.hasOwn(store.data.settings, name)

  // The patch must already be validated with `settingsPatchSchema`.
  const updateSettings = (patch: SettingsPatch): Settings => {
    const changes = Object.fromEntries(
      Object.entries(patch).filter(([name, value]) => (settingNames as string[]).includes(name) && value !== undefined),
    )
    if (Object.keys(changes).length > 0) {
      store.update((data) => ({ ...data, settings: { ...data.settings, ...changes } }))
    }

    return getSettings()
  }

  return { getSettings, hasSetting, updateSettings }
}

export type SettingsRepository = ReturnType<typeof createSettingsRepository>
