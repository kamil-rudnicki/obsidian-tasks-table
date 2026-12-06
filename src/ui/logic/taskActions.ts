import { getToday, toLocalDateTime } from '@shared/dateLogic'
import type { ChatApp, OpenTarget, UndoneChange } from '@shared/apiContract'
import type { Settings } from '@shared/settingsTypes'
import type { CreateTaskInput, EditTaskCommentInput, Task, TaskChanges, TaskLink } from '@shared/taskTypes'
import { invoke } from '@/lib/api'
import { notify, notifyError } from '@/lib/notify'
import { queryKeys } from '@/lib/queries'
import { queryClient } from '@/lib/queryClient'
import { isClosedAwayFromToday, offerMoveToToday } from '@/logic/moveToTodayLogic'
import { applyChangesLocally, getDisplayTitle } from '@/logic/taskDisplayLogic'
import { emitTaskIdChange } from '@/logic/taskIdChanges'

const refreshTasks = (): Promise<void> =>
  queryClient.invalidateQueries({ queryKey: queryKeys.tasks })

// Shows a change in every task list before the note is saved. Returns a
// function that undoes it.
const changeTaskLocally = async (id: string, change: (task: Task) => Task): Promise<() => void> => {
  await queryClient.cancelQueries({ queryKey: queryKeys.taskLists })
  const snapshots = queryClient.getQueriesData<Task[]>({ queryKey: queryKeys.taskLists })
  queryClient.setQueriesData<Task[]>({ queryKey: queryKeys.taskLists }, (tasks) =>
    tasks?.map((item) => (item.id === id ? change(item) : item)),
  )

  return () => {
    for (const [queryKey, data] of snapshots) {
      queryClient.setQueryData(queryKey, data)
    }
  }
}

export const updateTask = async (task: Task, changes: TaskChanges): Promise<void> => {
  const settings = queryClient.getQueryData<Settings>(queryKeys.settings)
  const options = { today: getToday(), setDoneDate: settings?.setDoneDate ?? true }
  const undo = await changeTaskLocally(task.id, (item) => applyChangesLocally(item, changes, options))
  let updated: Task | undefined

  try {
    updated = await invoke('tasks:update', { id: task.id, changes })
    if (updated.filePath !== task.filePath) {
      notify(`Moved to ${updated.note}`)
    }
  } catch (error) {
    undo()
    notifyError(error)
  }
  await refreshTasks()
  if (!updated) {
    return
  }
  // After the refresh, the task's row is in the table under its new id. The
  // offer to move the task comes after, so the table follows each new id in turn.
  if (updated.id !== task.id) {
    emitTaskIdChange(task.id, updated.id)
  }
  if (updated.filePath === task.filePath && isClosedAwayFromToday(task, updated, options.today)) {
    void offerMoveToToday(updated)
  }
}

// Returns false when the comment could not be saved.
export const addComment = async (task: Task, text: string): Promise<boolean> => {
  const comment = { time: toLocalDateTime(new Date()), text: text.replace(/\s+/gu, ' ').trim() }
  const undo = await changeTaskLocally(task.id, (item) => ({ ...item, comments: [...item.comments, comment] }))

  try {
    await invoke('tasks:comment', { id: task.id, text: comment.text })
    return true
  } catch (error) {
    undo()
    notifyError(error)
    return false
  } finally {
    void refreshTasks()
  }
}

export const editComment = async ({ id, index, original, text }: EditTaskCommentInput): Promise<boolean> => {
  const normalized = text.replace(/\s+/gu, ' ').trim()
  const undo = await changeTaskLocally(id, (item) => ({
    ...item,
    comments: item.comments.map((comment, at) =>
      at === index && comment.time === original.time && comment.text === original.text
        ? { ...comment, text: normalized }
        : comment,
    ),
  }))

  try {
    await invoke('tasks:editComment', { id, index, original, text: normalized })
    return true
  } catch (error) {
    undo()
    notifyError(error)
    return false
  } finally {
    void refreshTasks()
  }
}

export const createTask = async (input: CreateTaskInput): Promise<Task | null> => {
  try {
    const task = await invoke('tasks:create', input)
    notify(`Added to ${task.note}`)
    void refreshTasks()
    return task
  } catch (error) {
    notifyError(error)
    return null
  }
}

export const deleteTask = async (task: Task): Promise<void> => {
  try {
    await invoke('tasks:delete', { id: task.id })
    notify(`Removed “${getDisplayTitle(task.description)}” from ${task.note}`)
  } catch (error) {
    notifyError(error)
  } finally {
    void refreshTasks()
  }
}

export const cutTask = async (task: Task): Promise<void> => {
  try {
    await invoke('tasks:cut', { id: task.id })
    notify(`Cut “${getDisplayTitle(task.description)}” from ${task.note}. Paste it into any note.`)
  } catch (error) {
    notifyError(error)
  } finally {
    void refreshTasks()
  }
}

// Mod+Z: puts back the task line the table changed last, such as a status.
export const undoLastChange = async (): Promise<void> => {
  let undone: UndoneChange | null = null
  try {
    undone = await invoke('tasks:undo', null)
    notify(undone ? `Undid the last change to “${getDisplayTitle(undone.task.description)}”` : 'Nothing to undo')
  } catch (error) {
    notifyError(error)
  }
  await refreshTasks()
  // After the refresh, the task's row is in the table under the id it had before the change.
  if (undone?.previousId && undone.previousId !== undone.task.id) {
    emitTaskIdChange(undone.previousId, undone.task.id)
  }
}

// A modifier key (Cmd on macOS, Ctrl elsewhere) opens the note in a split.
export const openTask = async (task: Task, target: OpenTarget = 'tab'): Promise<void> => {
  try {
    await invoke('tasks:open', { id: task.id, target })
  } catch (error) {
    notifyError(error)
  }
}

// Opens a new chat in a desktop app with the task and its note in the message.
export const openTaskInChat = async (task: Task, app: ChatApp): Promise<void> => {
  try {
    await invoke('tasks:openChat', { id: task.id, app })
  } catch (error) {
    notifyError(error)
  }
}

// Opens a link to a note the way the note itself would: relative to the task's note.
export const openTaskLink = async (task: Task, link: TaskLink, target: OpenTarget): Promise<void> => {
  try {
    await invoke('tasks:openLink', { id: task.id, link: link.target, target })
  } catch (error) {
    notifyError(error)
  }
}
