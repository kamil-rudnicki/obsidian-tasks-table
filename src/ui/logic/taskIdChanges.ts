// New task text, such as a new title or new tags, gives a task a new id (see
// createTaskId), so its row renders again under that id. The table listens to
// move the keyboard's place in the grid to the task's new row.
type TaskIdChangeListener = (previousId: string, id: string) => void

const listeners = new Set<TaskIdChangeListener>()

export const onTaskIdChange = (listener: TaskIdChangeListener): (() => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const emitTaskIdChange = (previousId: string, id: string): void => {
  for (const listener of listeners) {
    listener(previousId, id)
  }
}
