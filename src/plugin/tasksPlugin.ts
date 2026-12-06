import type { App } from 'obsidian'
import type { TasksPluginToggle } from '../vault/recurringTasks'

export const tasksPluginId = 'obsidian-tasks-plugin'

type TasksPluginApi = { executeToggleTaskDoneCommand?: (line: string, path: string) => unknown }

// Obsidian lists the plugins that are on in `app.plugins`, which is not in its
// public API. Other plugins reach the Tasks plugin's API the same way.
type AppWithPlugins = App & {
  plugins?: { getPlugin?: (id: string) => { apiV1?: TasksPluginApi } | null }
}

// The Tasks plugin's toggle, or null when the Tasks plugin is off, missing or
// too old to have it.
export const getTasksPluginToggle = (app: App): TasksPluginToggle | null => {
  const api = (app as AppWithPlugins).plugins?.getPlugin?.(tasksPluginId)?.apiV1
  const toggle = api?.executeToggleTaskDoneCommand

  if (typeof toggle !== 'function') {
    return null
  }
  return (line, notePath) => {
    const text = toggle.call(api, line, notePath)
    if (typeof text !== 'string') {
      throw new TypeError('The Tasks plugin did not return a task line.')
    }
    return text
  }
}
