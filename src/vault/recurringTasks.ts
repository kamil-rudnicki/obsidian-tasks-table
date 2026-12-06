import { parseTaskLine } from './taskLineSyntax'

// The Obsidian Tasks plugin's own toggle, `executeToggleTaskDoneCommand` in its
// API. It returns the text that takes the place of a task's line: for a
// recurring task it checks off, the next occurrence and the done task.
export type TasksPluginToggle = (line: string, notePath: string) => string

// The lines of a recurring task's next occurrence, in the place the Tasks
// plugin puts them: before the done task (its default) or after it.
export type NextOccurrence = { before: string[]; after: string[] }

// `🔁 every week` in the Tasks emoji format, `[repeat:: every week]` in its Dataview format.
const recurrencePattern = /🔁|[[(]repeat::/u

// A custom status cycle, such as todo, in progress, done, needs more than one
// toggle to reach done.
const maxToggles = 4

// The next occurrence of a recurring task that is not done yet, as the Tasks
// plugin writes it when it checks the task off. Null when the Tasks plugin
// adds none, such as for a task outside its global filter.
export const getNextOccurrence = (
  line: string,
  notePath: string,
  toggle: TasksPluginToggle,
): NextOccurrence | null => {
  const parsed = parseTaskLine(line)
  if (!parsed || parsed.status === 'done' || !recurrencePattern.test(parsed.body)) {
    return null
  }

  let current = line
  for (let count = 0; count < maxToggles; count += 1) {
    const lines = toggle(current, notePath).split('\n')
    const statuses = lines.map((text) => parseTaskLine(text)?.status)
    const doneIndex = statuses.indexOf('done')

    if (doneIndex !== -1) {
      const isOccurrence = (status: string | undefined, index: number) =>
        index === doneIndex || (status !== undefined && status !== 'done')
      return lines.length > 1 && statuses.every(isOccurrence)
        ? { before: lines.slice(0, doneIndex), after: lines.slice(doneIndex + 1) }
        : null
    }
    // A step of the status cycle, such as in progress, is one task line.
    if (lines.length !== 1 || statuses[0] === undefined) {
      return null
    }
    current = lines[0]
  }

  return null
}
