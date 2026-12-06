import { addDays, parseIsoDate } from '@shared/dateLogic'
import type { Task, TaskChanges } from '@shared/taskTypes'

const tagPattern = /(^|\s)#[\p{L}\p{N}_/-]+/gu
const wikiLinkPattern = /\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/gu
const markdownLinkPattern = /\[([^\]]*)\]\([^)]*\)/gu
// `[key:: value]` and `(key:: value)`; a value may hold wiki links.
const inlineFieldPattern = /[[(][^[\]():]+?::[ \t]*(?:\[\[[^\]]*\]\]|[^[\]()])*?[\])]/gu
// Tasks plugin markers left without a value, such as a lone `🛫`. A marker with
// a value that is not a date, such as `🔁 every week`, stays with its value.
const strayMarkerPattern =
  /(^|\s)(?:(?:📅|📆|🗓|⏳|⌛|🛫|➕|✅|❌)\uFE0F?|(?:🔁|🏁|🆔|⛔)\uFE0F?(?![ \t]*[a-zA-Z0-9]))(?=\s|$)/gu

// Reads like the rendered note: links show their text, tags and inline fields are hidden.
export const getDisplayTitle = (description: string): string => {
  const title = description
    .replace(inlineFieldPattern, ' ')
    .replace(strayMarkerPattern, '$1')
    .replace(wikiLinkPattern, (_match, target: string, alias?: string) =>
      (alias ?? target.split('#')[0].split('/').pop() ?? target).trim(),
    )
    .replace(markdownLinkPattern, '$1')
    .replace(tagPattern, '$1')
    .replace(/\s+/gu, ' ')
    .trim()

  return title === '' ? description : title
}

// At most `maxLength` characters, cut after the last whole word when it is not
// too far back, and ended with "…". Emoji and other characters made of two
// code units are never split.
export const shortenText = (text: string, maxLength: number): string => {
  const characters = Array.from(text)
  if (characters.length <= maxLength) {
    return text
  }
  const cut = characters.slice(0, maxLength - 1).join('')
  const lastSpace = cut.search(/\s\S*$/u)
  const atWord = lastSpace >= cut.length / 2 ? cut.slice(0, lastSpace) : cut
  return `${atWord.replace(/[\s.,;:!?'"“”‘’([{_-]+$/u, '')}…`
}

// The title in a dialog's sentence: long enough to know the task, short enough
// to keep the dialog small.
export const getDialogTitle = (description: string): string => shortenText(getDisplayTitle(description), 80)

const monthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
const monthDayYear = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
})
const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long' })

export const formatTaskDate = (isoDate: string, today: string): string => {
  if (isoDate === today) {
    return 'Today'
  }
  if (isoDate === addDays(today, 1)) {
    return 'Tomorrow'
  }
  if (isoDate === addDays(today, -1)) {
    return 'Yesterday'
  }

  if (isoDate > today && isoDate <= addDays(today, 6)) {
    return weekday.format(parseIsoDate(isoDate))
  }

  return formatExactDate(isoDate, today)
}

// A date that does not move with today, such as a picked filter date:
// "Nov 5", or "Nov 5, 2025" in another year.
export const formatExactDate = (isoDate: string, today: string): string => {
  const date = parseIsoDate(isoDate)
  return date.getFullYear() === parseIsoDate(today).getFullYear()
    ? monthDay.format(date)
    : monthDayYear.format(date)
}

const commentTimePattern = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?/u

// "Today, 14:30" or "Oct 28, 09:12", as written in the note. Other times show as written.
export const formatCommentTime = (time: string, today: string): string => {
  const match = commentTimePattern.exec(time)
  if (!match) {
    return time
  }
  const [, date, clock] = match
  return clock ? `${formatTaskDate(date, today)}, ${clock}` : formatTaskDate(date, today)
}

// An inline field value as it reads in a note: links show their text.
export const getDisplayValue = (value: string): string =>
  value
    .replace(wikiLinkPattern, (_match, target: string, alias?: string) =>
      (alias ?? target.split('#')[0].split('/').pop() ?? target).trim(),
    )
    .replace(markdownLinkPattern, '$1')

// A run of text from a comment or an inline field value, or a link in it.
export type TextPart = { text: string; url?: string }

// Only these open from the table: web pages, Obsidian, and the chats of the
// ChatGPT and Claude desktop apps. Other schemes stay text.
const linkSchemes = new Set(['http', 'https', 'obsidian', 'codex', 'claude'])
// A link back to an agent's chat reads as the app: "Agent is running in ChatGPT".
const chatLinkNames: Record<string, string> = { codex: 'ChatGPT', claude: 'Claude' }
// Markdown links, [text](url), and bare addresses such as codex://threads/….
const linkPattern = /\[([^\]]*)\]\(([a-z][a-z0-9+.-]*:[^)\s]+)\)|([a-z][a-z0-9+.-]*:\/\/[^\s<>()[\]]+)/giu

// Splits a comment or an inline field value into text and links. Punctuation
// that ends a sentence is not part of a bare address.
export const getTextParts = (text: string): TextPart[] => {
  const parts: TextPart[] = []
  let cursor = 0

  for (const match of text.matchAll(linkPattern)) {
    const [whole, label, markdownUrl, bareUrl] = match
    const url = markdownUrl ?? bareUrl.replace(/[.,;:!?'"]+$/u, '')
    const scheme = url.slice(0, url.indexOf(':')).toLowerCase()
    if (!linkSchemes.has(scheme)) {
      continue
    }
    if (match.index > cursor) {
      parts.push({ text: getDisplayValue(text.slice(cursor, match.index)) })
    }
    parts.push({ text: label ?? chatLinkNames[scheme] ?? url, url })
    cursor = match.index + (markdownUrl ? whole.length : url.length)
  }

  if (cursor < text.length) {
    parts.push({ text: getDisplayValue(text.slice(cursor)) })
  }
  return parts
}

// A task put off for later is still open: its title is not struck through, and
// a past due date still shows as overdue.
export const isOpenTask = (task: Pick<Task, 'status'>): boolean =>
  task.status !== 'done' && task.status !== 'cancelled'

export const isOverdue = (task: Pick<Task, 'status' | 'dueDate'>, today: string): boolean =>
  isOpenTask(task) && task.dueDate !== null && task.dueDate < today

// Mirrors what main writes, so the row updates before the note is saved.
export const applyChangesLocally = (
  task: Task,
  changes: TaskChanges,
  options: { today: string; setDoneDate: boolean },
): Task => {
  const next: Task = { ...task, ...changes }

  // `changes` holds only the fields that change. An empty value removes a field.
  if (changes.fields) {
    next.fields = Object.fromEntries(
      Object.entries({ ...task.fields, ...changes.fields }).filter(([, value]) => value !== ''),
    )
  }

  if (changes.status !== undefined && changes.status !== task.status) {
    next.doneDate = changes.status === 'done'
      ? (task.doneDate ?? (options.setDoneDate ? options.today : null))
      : null
    next.cancelledDate = changes.status === 'cancelled'
      ? (task.cancelledDate ?? (options.setDoneDate ? options.today : null))
      : null
  }

  return next
}
