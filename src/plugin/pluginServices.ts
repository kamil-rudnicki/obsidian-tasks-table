import { FileSystemAdapter, MarkdownView, normalizePath, Notice, TFile, type App, type Plugin } from 'obsidian'
import type { ApiChannel, ApiHandlers, ApiInput, ApiOutput, OpenTarget } from '@shared/apiContract'
import { getToday, toLocalDateTime } from '@shared/dateLogic'
import type { Settings, SettingsPatch } from '@shared/settingsTypes'
import type { AppEvent } from '@shared/syncTypes'
import { UserError } from '@shared/userError'
import { DataStore, type DataStorage } from '../storage/dataStore'
import { legacyDatabaseFileName } from '../storage/legacyDatabase'
import { loadStoredData, type LegacyFile } from '../storage/loadStoredData'
import { createSettingsRepository, type SettingsRepository } from '../storage/settingsRepository'
import { createViewsRepository, type ViewsRepository } from '../storage/viewsRepository'
import { parseTasksPluginDefaults } from '../vault/dailyNotes'
import { DailyNoteDates } from '../vault/dailyNoteDates'
import { TaskIndex } from '../vault/taskIndex'
import { createTaskWriter, type TaskWriter } from '../vault/taskWriter'
import { readConfigJson } from '../vault/vaultConfig'
import { VaultIndexer } from '../vault/vaultIndexer'
import { runHandler } from './apiHandlers'
import { createChatLink, createTaskPrompt } from './chatLinks'
import { getTasksPluginToggle, tasksPluginId } from './tasksPlugin'

export type AppEventListener = (event: AppEvent) => void

type Started = {
  store: DataStore
  settings: SettingsRepository
  views: ViewsRepository
  writer: TaskWriter
}

// Owns the plugin's data: the settings and views in `data.json`, the
// in-memory task index, and the indexer that keeps it equal to the vault.
// The React UI reaches all of it through `invoke`.
export class PluginServices {
  private readonly listeners = new Set<AppEventListener>()
  private readonly index = new TaskIndex()
  private readonly dailyNoteDates: DailyNoteDates
  private readonly indexer: VaultIndexer
  private readonly started: Promise<Started>
  private resolveStarted!: (started: Started) => void
  private rejectStarted!: (error: unknown) => void
  private tasksChangedTimer: number | null = null
  private current: Started | null = null

  constructor(private readonly plugin: Plugin) {
    this.started = new Promise((resolve, reject) => {
      this.resolveStarted = resolve
      this.rejectStarted = reject
    })
    // The UI shows its own error state; this keeps the rejection from being reported twice.
    this.started.catch(() => undefined)
    this.dailyNoteDates = new DailyNoteDates(plugin.app)
    this.indexer = new VaultIndexer({
      app: plugin.app,
      index: this.index,
      // Many notes can change at once; the UI refetches once per burst.
      onTasksChanged: () => {
        this.tasksChangedTimer ??= window.setTimeout(() => {
          this.tasksChangedTimer = null
          this.emit({ type: 'tasks-changed' })
        }, 50)
      },
      onStatusChanged: (status) => this.emit({ type: 'sync-status', status }),
    })
  }

  async start(): Promise<void> {
    try {
      const storage = this.createDataStorage()
      const { data, legacyFile } = await loadStoredData(storage, this.createLegacyFile())
      if (legacyFile === 'kept') {
        new Notice(
          `Tasks Table could not move all saved views and settings from ${legacyDatabaseFileName}. The file stays in the plugin folder.`,
        )
      }
      const store = new DataStore(data, storage)
      const settings = createSettingsRepository(store)
      const views = createViewsRepository(store)
      const writer = createTaskWriter({
        app: this.plugin.app,
        index: this.index,
        indexer: this.indexer,
        getSettings: settings.getSettings,
        getQueryContext: () => this.dailyNoteDates.getQueryContext(),
        getTasksPluginToggle: () => getTasksPluginToggle(this.plugin.app),
      })

      views.seedDefaultViews()
      this.current = { store, settings, views, writer }
      await this.adoptTasksPluginDefaults(this.current)
      this.resolveStarted(this.current)
    } catch (error) {
      console.error('Tasks table: could not load the settings and views', error)
      this.rejectStarted(error)
      return
    }

    await this.indexer.start()
  }

  async stop(): Promise<void> {
    this.indexer.stop()
    if (this.tasksChangedTimer) {
      window.clearTimeout(this.tasksChangedTimer)
    }
    this.listeners.clear()
    await this.current?.store.flush()
    this.current = null
  }

  // After sync changed `data.json`.
  async reloadData(): Promise<void> {
    if (await this.current?.store.reload()) {
      this.emit({ type: 'settings-changed' })
      this.emit({ type: 'views-changed' })
    }
  }

  // Null until the settings are loaded.
  getSettings(): Settings | null {
    return this.current?.settings.getSettings() ?? null
  }

  onEvent(listener: AppEventListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  emit(event: AppEvent): void {
    for (const listener of this.listeners) {
      listener(event)
    }
  }

  async invoke<Channel extends ApiChannel>(
    channel: Channel,
    input: ApiInput<Channel>,
  ): Promise<ApiOutput<Channel>> {
    // The sync status is known before the settings and views load.
    if (channel === 'vault:status') {
      return this.indexer.getStatus()
    }
    const started = await this.started
    return (await runHandler(this.createHandlers(started), channel, input)) as ApiOutput<Channel>
  }

  reindex(): Promise<void> {
    return this.indexer.scan({ force: true })
  }

  private createHandlers({ settings, views, writer }: Started): ApiHandlers {
    return {
      'tasks:list': async (query) =>
        this.index.listTasks(query, getToday(), await this.dailyNoteDates.getQueryContext()),
      'tasks:create': (input) => writer.createTask(input),
      'tasks:update': (input) => writer.updateTask(input),
      'tasks:moveToToday': ({ id }) => writer.moveTaskToToday(id),
      'tasks:comment': (input) => writer.addComment(input),
      'tasks:editComment': (input) => writer.editComment(input),
      'tasks:delete': async ({ id }) => {
        await writer.deleteTask(id)
        return null
      },
      'tasks:cut': async ({ id }) => {
        // The window in focus is where the user chose Cut, also a pop-out window.
        await writer.cutTask(id, (text) => activeWindow.navigator.clipboard.writeText(text))
        return null
      },
      'tasks:undo': () => writer.undoLastEdit(),
      'tasks:options': (input) => this.index.listOptions(input),
      'tasks:fields': () => this.index.listFields(),
      'tasks:open': async ({ id, target }) => {
        await this.openTask(id, target)
        return null
      },
      'tasks:openLink': async ({ id, link, target }) => {
        const task = this.index.getTask(id)
        if (!task) {
          throw new UserError('This task no longer exists.')
        }
        // Like a link in the note: relative paths and missing notes resolve as Obsidian does.
        await this.plugin.app.workspace.openLinkText(link, task.filePath, target)
        return null
      },
      'tasks:openChat': ({ id, app }) => {
        const task = this.index.getTask(id)
        if (!task) {
          throw new UserError('This task no longer exists.')
        }
        const { adapter } = this.plugin.app.vault
        if (!(adapter instanceof FileSystemAdapter)) {
          throw new UserError('Desktop chat apps open only from Obsidian on a computer.')
        }
        const { chatFolder, chatPrompt } = settings.getSettings()
        const folder = chatFolder || adapter.getBasePath()
        const prompt = createTaskPrompt({
          app,
          template: chatPrompt,
          line: task.raw,
          notePath: adapter.getFullPath(task.filePath),
          time: toLocalDateTime(new Date()),
        })
        // Obsidian asks before it opens `codex://` and `claude://` links, unless
        // you let it always open them.
        activeWindow.open(createChatLink(app, folder, prompt))
        return null
      },
      'views:list': () => views.listViews(),
      // Every React root shares one query cache, so view changes need no event.
      'views:create': (input) => views.createView(input),
      'views:update': (input) => views.updateView(input),
      'views:delete': ({ id }) => {
        views.deleteView(id)
        return null
      },
      'settings:get': () => settings.getSettings(),
      'settings:update': (patch) => {
        const next = settings.updateSettings(patch)
        this.emit({ type: 'settings-changed' })
        return next
      },
      'vault:reindex': async () => {
        await this.reindex()
        return null
      },
      'vault:status': () => this.indexer.getStatus(),
      'app:openSettings': () => {
        this.openSettings()
        return null
      },
    }
  }

  // Obsidian has no public API to open a plugin's settings tab; this is the
  // one other plugins use, and it fails quietly if Obsidian changes it.
  openSettings(): void {
    const { setting } = this.plugin.app as App & {
      setting?: { open?: () => void; openTabById?: (id: string) => void }
    }
    setting?.open?.()
    setting?.openTabById?.(this.plugin.manifest.id)
  }

  private async openTask(id: string, target: OpenTarget): Promise<void> {
    const { workspace, vault } = this.plugin.app
    const task = this.index.getTask(id)
    const file = task ? vault.getAbstractFileByPath(task.filePath) : null

    if (!task || !(file instanceof TFile)) {
      throw new UserError('This task no longer exists.')
    }

    const leaf = workspace.getLeaf(target)
    await leaf.openFile(file, { active: true, eState: { line: task.line } })

    if (leaf.view instanceof MarkdownView) {
      const { editor } = leaf.view
      const end = { line: task.line, ch: editor.getLine(task.line).length }
      editor.setCursor(end)
      editor.scrollIntoView({ from: end, to: end }, true)
    }
  }

  // The plugin's `data.json`, which syncs with the vault like the settings of
  // other plugins.
  private createDataStorage(): DataStorage {
    return {
      load: async () => {
        const data: unknown = await this.plugin.loadData()
        // Obsidian gives null when there is no file, and undefined when it cannot read it.
        if (data === undefined) {
          throw new Error('Tasks table: data.json cannot be read.')
        }
        return data
      },
      save: (data) => this.plugin.saveData(data),
    }
  }

  private createLegacyFile(): LegacyFile {
    const { adapter } = this.plugin.app.vault
    const path = normalizePath(`${this.plugin.manifest.dir ?? ''}/${legacyDatabaseFileName}`)

    return {
      read: async () => ((await adapter.exists(path)) ? new Uint8Array(await adapter.readBinary(path)) : null),
      remove: () => adapter.remove(path),
    }
  }

  // On the first start, write tasks the way the Obsidian Tasks plugin does.
  private async adoptTasksPluginDefaults({ settings }: Pick<Started, 'settings'>): Promise<void> {
    if (settings.hasSetting('taskFormat')) {
      return
    }

    const defaults = parseTasksPluginDefaults(
      await readConfigJson(this.plugin.app, `plugins/${tasksPluginId}/data.json`),
    )
    const patch: SettingsPatch = { taskFormat: defaults.taskFormat ?? settings.getSettings().taskFormat }
    if (defaults.setCreatedDate !== null) {
      patch.setCreatedDate = defaults.setCreatedDate
    }
    settings.updateSettings(patch)
  }
}
