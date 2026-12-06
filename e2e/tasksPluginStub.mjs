// A stand-in for the Obsidian Tasks plugin with only the part of its API that
// the table uses: the toggle that checks a task off and, for a recurring task,
// adds its next occurrence. It is installed off; a step turns it on.
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

const manifest = {
  id: 'obsidian-tasks-plugin',
  name: 'Tasks (test stand-in)',
  version: '0.0.0',
  minAppVersion: '1.0.0',
  description: 'Stands in for the Tasks plugin API in end-to-end tests.',
  author: 'Tasks Table',
  isDesktopOnly: false,
}

// Like the Tasks plugin with its default settings, for a task that repeats
// every day: the next occurrence, due a day later, comes before the done task.
const main = `const { Plugin } = require('obsidian')

const format = (date) => window.moment(date).format('YYYY-MM-DD')

const toggle = (line) => {
  const done = line.replace('[ ]', '[x]') + ' [completion:: ' + format() + ']'
  if (!line.includes('[repeat:: every day]')) {
    return done
  }
  const next = line.replace(/\\[due:: (\\d{4}-\\d{2}-\\d{2})\\]/u, (_match, due) =>
    '[due:: ' + format(window.moment(due).add(1, 'day')) + ']')
  return next + '\\n' + done
}

module.exports = class TasksPluginStandIn extends Plugin {
  get apiV1() {
    return { executeToggleTaskDoneCommand: toggle }
  }
}
`

export const installTasksPluginStub = async (vaultPath) => {
  const folder = path.join(vaultPath, '.obsidian', 'plugins', manifest.id)
  await mkdir(folder, { recursive: true })
  await writeFile(path.join(folder, 'manifest.json'), JSON.stringify(manifest, null, 2))
  await writeFile(path.join(folder, 'main.js'), main)
}
