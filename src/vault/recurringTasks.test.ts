import { describe, expect, test, vi } from 'vitest'
import { getNextOccurrence, type TasksPluginToggle } from './recurringTasks'

const notePath = 'Daily/2026-12-06.md'

// Checks a task off as the Tasks plugin does with its default statuses: the
// next occurrence, due a day later, comes before the done task.
const tasksToggle =
  ({ nextLine = false } = {}): TasksPluginToggle =>
  (line) => {
    const done = `${line.replace(/\[.\]/u, '[x]')} ✅ 2026-12-06`
    if (!/🔁|repeat::/u.test(line)) {
      return done
    }
    const next = line.replace(/\[.\]/u, '[ ]').replace('2026-12-06', '2026-12-07')
    return nextLine ? `${done}\n${next}` : `${next}\n${done}`
  }

describe('getNextOccurrence', () => {
  test('gives the next occurrence before the done task, as the Tasks plugin puts it', () => {
    expect(getNextOccurrence('- [ ] Water 🔁 every day 📅 2026-12-06', notePath, tasksToggle())).toEqual({
      before: ['- [ ] Water 🔁 every day 📅 2026-12-07'],
      after: [],
    })
  })

  test('gives the next occurrence after the done task when the Tasks plugin puts it there', () => {
    expect(
      getNextOccurrence('- [/] Water [repeat:: every day] [due:: 2026-12-06]', notePath, tasksToggle({ nextLine: true })),
    ).toEqual({ before: [], after: ['- [ ] Water [repeat:: every day] [due:: 2026-12-07]'] })
  })

  test('reads the recurrence in each Tasks format and gives the note path to the Tasks plugin', () => {
    const toggle = vi.fn(tasksToggle())
    expect(getNextOccurrence('  - [ ] Water (repeat:: every day) (due:: 2026-12-06)', notePath, toggle)).toEqual({
      before: ['  - [ ] Water (repeat:: every day) (due:: 2026-12-07)'],
      after: [],
    })
    expect(toggle).toHaveBeenCalledWith('  - [ ] Water (repeat:: every day) (due:: 2026-12-06)', notePath)
  })

  test('leaves tasks that do not recur or are done already to the table', () => {
    const toggle = vi.fn(tasksToggle())
    expect(getNextOccurrence('- [ ] Water 📅 2026-12-06', notePath, toggle)).toBeNull()
    expect(getNextOccurrence('- [x] Water 🔁 every day 📅 2026-12-06', notePath, toggle)).toBeNull()
    expect(getNextOccurrence('Water 🔁 every day', notePath, toggle)).toBeNull()
    expect(toggle).not.toHaveBeenCalled()
  })

  test('follows a status cycle with more steps to done', () => {
    const cycle: TasksPluginToggle = (line) =>
      line.includes('[ ]') ? line.replace('[ ]', '[/]') : tasksToggle()(line, notePath)
    expect(getNextOccurrence('- [ ] Water 🔁 every day 📅 2026-12-06', notePath, cycle)).toEqual({
      before: ['- [ ] Water 🔁 every day 📅 2026-12-07'],
      after: [],
    })
  })

  test('gives no occurrence when the Tasks plugin adds none', () => {
    const line = '- [ ] Water 🔁 every day 📅 2026-12-06'
    // A task outside the Tasks plugin's global filter only gets its checkbox checked.
    expect(getNextOccurrence(line, notePath, (text) => text.replace('[ ]', '[x]'))).toBeNull()
    // A status cycle that never reaches done.
    const neverDone = vi.fn<TasksPluginToggle>((text) => text.replace(/\[.\]/u, text.includes('[ ]') ? '[/]' : '[ ]'))
    expect(getNextOccurrence(line, notePath, neverDone)).toBeNull()
    expect(neverDone).toHaveBeenCalledTimes(4)
    // Text that is not one done task and its next occurrence.
    expect(getNextOccurrence(line, notePath, (text) => `- [x] Water\n${text.replace('[ ]', '[x]')}`)).toBeNull()
    expect(getNextOccurrence(line, notePath, (text) => `Note\n${text.replace('[ ]', '[x]')}`)).toBeNull()
    expect(getNextOccurrence(line, notePath, () => '')).toBeNull()
  })
})
