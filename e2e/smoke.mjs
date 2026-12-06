// End-to-end smoke test in a real Obsidian: `npm run test:e2e`.
// Builds nothing; run `npm run build` first. Uses a fixture vault in a temporary
// folder and a separate Obsidian profile, so no real vault is touched.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createFixtureVault } from './fixtureVault.mjs'
import { writeLegacyDatabase } from './legacyDatabase.mjs'
import { launchObsidian } from './obsidian.mjs'
import { installTasksPluginStub } from './tasksPluginStub.mjs'

const vaultPath = await mkdtemp(path.join(tmpdir(), 'tasks-table-smoke-'))
await createFixtureVault(vaultPath)

const obsidian = await launchObsidian({ vaultPath })
const { page } = obsidian
// Obsidian's notices, such as its indexing progress, can cover the toolbar's
// right edge. They only inform, so clicks go through them.
await page.addStyleTag({ content: '.notice-container { pointer-events: none; }' })
// Every action here takes well under a second; a broken step fails after 5s, not Playwright's 30s.
page.setDefaultTimeout(5000)
const errors = []
page.on('pageerror', (error) => errors.push(error.message))
page.on('console', (message) => {
  if (message.type() === 'error' && message.text().includes('Tasks table')) {
    errors.push(message.text())
  }
})

const dataPath = path.join(vaultPath, '.obsidian/plugins/tasks-table/data.json')
const legacyDatabasePath = path.join(vaultPath, '.obsidian/plugins/tasks-table/tasks-table.sqlite')
const read = (notePath) => readFile(path.join(vaultPath, notePath), 'utf8').catch(() => null)
const lineWith = async (notePath, text) => (await read(notePath))?.split('\n').find((line) => line.includes(text))
const root = page.locator('.tasks-table-mount')
const results = []

// Adds a filter from the toolbar. The menu's search box narrows the list first,
// as the list scrolls once the vault has inline fields.
const addFilter = async (field, value) => {
  await root.getByRole('button', { name: 'Filter', exact: true }).click()
  await page.getByPlaceholder('Filter by…').fill(field)
  // Hovering opens the field's values; a click right after it would close them again.
  const fieldOption = page.getByRole('option', { name: field, exact: true })
  const valueOption = page.getByRole('option', { name: value, exact: true })
  await fieldOption.hover()
  await valueOption.waitFor({ timeout: 2000 }).catch(() => fieldOption.click())
  await valueOption.click()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  // The menu gives the focus back to its button as it closes, so the next keys
  // wait until it is gone.
  await page.locator('[data-slot=dropdown-menu-content]').waitFor({ state: 'detached' })
}

const step = async (name, run) => {
  try {
    await run()
    results.push({ name, ok: true })
    console.log(`✓ ${name}`)
  } catch (error) {
    results.push({ name, ok: false })
    console.log(`✗ ${name}\n  ${error instanceof Error ? error.message : String(error)}`)
    await page.screenshot({ path: path.join(vaultPath, `failure-${results.length}.png`) }).catch(() => undefined)
  }
}

const waitFor = async (check, message, timeout = 5000) => {
  const start = Date.now()
  for (;;) {
    const value = await check()
    if (value) {
      return value
    }
    if (Date.now() - start > timeout) {
      throw new Error(message)
    }
    await page.waitForTimeout(100)
  }
}

try {
  await page.setViewportSize({ width: 1400, height: 860 })

  await step('opens the table and indexes the vault', async () => {
    await page.evaluate(() => window.app.commands.executeCommandById('tasks-table:open-table'))
    await root.getByText(/\d[\d,]* results?/u).first().waitFor({ timeout: 15000 })
    await waitFor(async () => (await root.locator('tbody tr').count()) > 5, 'No task rows rendered.')
  })

  await step('completes a task with its checkbox', async () => {
    await root.getByRole('button', { name: /^Open/u }).click()
    await page.getByRole('menuitemradio', { name: 'All tasks' }).click()
    await root.getByRole('button', { name: 'Search' }).click()
    await page.getByRole('textbox', { name: 'Search tasks' }).fill('Review pricing')
    // The checkbox repeats the Status column, so it starts hidden. It stays on in
    // this view: later steps find cells by their position.
    await root.getByRole('button', { name: 'Properties' }).click()
    await page.getByRole('menuitemcheckbox', { name: 'Checkbox', exact: true }).click()
    await page.keyboard.press('Escape')
    await root.locator('tbody tr', { hasText: 'Review pricing page' }).getByRole('checkbox').click()
    // The task is not in today's daily note, so the table asks to move it there.
    const dialog = page.getByRole('alertdialog', { name: 'Move to today’s daily note?' })
    await dialog.getByText('“Review pricing page” and its subtasks move from Website to today’s daily note.').waitFor()
    await dialog.getByRole('button', { name: 'Keep in note' }).click()
    await dialog.waitFor({ state: 'detached' })
    const line = await waitFor(
      async () => {
        const current = await lineWith('Projects/Website.md', 'Review pricing page')
        return current?.startsWith('- [x]') ? current : null
      },
      'The task was not marked as done in the note.',
    )
    assert.match(line, /\[completion:: \d{4}-\d{2}-\d{2}\]/u)
  })

  await step('changes priority from the cell menu', async () => {
    await page.getByRole('textbox', { name: 'Search tasks' }).fill('Book dentist')
    await root.locator('tbody tr', { hasText: 'Book dentist' }).getByRole('button', { name: /^Priority/u }).click()
    await page.getByRole('menuitemradio', { name: 'Highest' }).click()
    await waitFor(
      async () => (await lineWith('Personal/Home.md', 'Book dentist'))?.includes('[priority:: highest]'),
      'The priority was not written.',
    )
  })

  await step('puts a task off for later, and undoes it with Mod+Z', async () => {
    await page.getByRole('textbox', { name: 'Search tasks' }).fill('Plan v2')
    const row = root.locator('tbody tr', { hasText: 'Plan v2' })
    await row.getByRole('button', { name: 'Status: To do' }).click()
    await page.getByRole('menuitemradio', { name: 'Later' }).click()
    await waitFor(
      async () => (await lineWith('Projects/Website.md', 'Plan v2'))?.startsWith('- [>] Plan v2'),
      'The task was not put off for later.',
    )
    // Mod+Z, with the table in focus, puts the line back as it was.
    await root.getByRole('grid').focus()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+KeyZ' : 'Control+KeyZ')
    await waitFor(
      async () => (await lineWith('Projects/Website.md', 'Plan v2'))?.startsWith('- [ ] Plan v2'),
      'Mod+Z did not undo the status change.',
    )
    await row.getByRole('button', { name: 'Status: To do' }).waitFor()
  })

  await step('adds the next occurrence of a recurring task with the Tasks plugin, and undoes it with Mod+Z', async () => {
    const [today, tomorrow] = await page.evaluate(() => [
      window.moment().format('YYYY-MM-DD'),
      window.moment().add(1, 'day').format('YYYY-MM-DD'),
    ])
    const notePath = 'Personal/Home.md'
    const setNote = (change) =>
      page.evaluate(
        async ([notePath, change]) => {
          const file = window.app.vault.getAbstractFileByPath(notePath)
          await window.app.vault.process(file, (data) => (change.append ? data + change.append : change.content))
        },
        [notePath, change],
      )
    const noteBefore = await read(notePath)
    const taskLine = `- [ ] Feed the cat [repeat:: every day] [due:: ${today}]`
    await installTasksPluginStub(vaultPath)
    await page.evaluate(async () => {
      await window.app.plugins.loadManifests()
      await window.app.plugins.enablePlugin('obsidian-tasks-plugin')
    })
    try {
      await setNote({ append: `${taskLine}\n` })
      await page.getByRole('textbox', { name: 'Search tasks' }).fill('Feed the cat')
      const rows = root.locator('tbody tr', { hasText: 'Feed the cat' })
      await rows.getByRole('button', { name: 'Status: To do' }).click()
      await page.getByRole('menuitemradio', { name: 'Done' }).click()
      const dialog = page.getByRole('alertdialog', { name: 'Move to today’s daily note?' })
      await dialog.getByRole('button', { name: 'Keep in note' }).click()
      await dialog.waitFor({ state: 'detached' })
      // The next occurrence comes from the Tasks plugin, in the place it gives.
      // The done task gets the table's own edit, as other tasks do.
      const next = `- [ ] Feed the cat [repeat:: every day] [due:: ${tomorrow}]`
      const done = `- [x] Feed the cat [repeat:: every day] [due:: ${today}] [completion:: ${today}]`
      await waitFor(
        async () => (await read(notePath))?.includes(`${next}\n${done}\n`),
        'The next occurrence was not added before the done task.',
      )
      await rows.getByRole('button', { name: 'Status: To do' }).waitFor()
      await rows.filter({ hasText: 'Tomorrow' }).waitFor()
      // The status of the row with the grid's focused cell, while the grid has the focus.
      const focusedStatus = () =>
        page.evaluate(() => {
          const cell = document.querySelector('.tasks-table-scope td[data-cell-focused]')
          if (document.activeElement?.getAttribute('data-slot') !== 'data-grid-table' || !cell) return ''
          return cell.closest('tr').querySelector('[aria-label^="Status: "]').getAttribute('aria-label')
        })
      // The next occurrence takes the done task's row, so the keyboard follows
      // the done task to its new row.
      await waitFor(async () => (await focusedStatus()) === 'Status: Done', 'The keyboard did not follow the done task.')
      // Mod+Z takes the next occurrence away and puts the task back as it was.
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+KeyZ' : 'Control+KeyZ')
      await waitFor(
        async () => (await read(notePath)) === `${noteBefore}${taskLine}\n`,
        'Mod+Z did not take the next occurrence away.',
      )
      await waitFor(async () => (await rows.count()) === 1, 'The table still shows the next occurrence.')
      await waitFor(async () => (await focusedStatus()) === 'Status: To do', 'The keyboard did not follow the task back.')
    } finally {
      await setNote({ content: noteBefore })
      await page.evaluate(() => window.app.plugins.disablePlugin('obsidian-tasks-plugin'))
    }
  })

  await step('adds and removes tags in the Tags cell', async () => {
    await page.getByRole('textbox', { name: 'Search tasks' }).fill('Book dentist')
    const row = root.locator('tbody tr', { hasText: 'Book dentist' })
    // Opens the editor from the start of the cell: the cell's center can be on
    // the × at the end of a tag, which removes the tag.
    const openTagEditor = (name) => row.getByRole('combobox', { name }).click({ position: { x: 4, y: 8 } })
    await openTagEditor('Tags: #health')
    // Typed text becomes a valid tag; Enter adds it.
    await page.getByRole('combobox', { name: 'Search or add tags' }).fill('Dental care')
    await page.getByRole('option', { name: 'Add #Dental-care' }).waitFor()
    await page.keyboard.press('Enter')
    await page.getByRole('option', { name: '#home', exact: true }).click()
    await page.getByRole('button', { name: 'Remove #health' }).click()
    // The note is written once, when the editor closes.
    assert.match(await lineWith('Personal/Home.md', 'Book dentist'), /#health/u)
    await page.keyboard.press('Escape')
    await waitFor(
      async () => /^- \[ \] Book dentist #Dental-care #home \[due:: [\d-]+\]/u.test(await lineWith('Personal/Home.md', 'Book dentist')),
      'The tags were not written.',
    )
    assert.doesNotMatch(await lineWith('Personal/Home.md', 'Book dentist'), /#health/u)
    await row.getByRole('combobox', { name: 'Tags: #Dental-care, #home' }).waitFor()
    // From the empty field, the left arrow goes to the last tag, and Alt with
    // the left arrow moves it before the tag next to it.
    await openTagEditor('Tags: #Dental-care, #home')
    await page.getByRole('combobox', { name: 'Search or add tags' }).press('ArrowLeft')
    await page.keyboard.press('Alt+ArrowLeft')
    await page.keyboard.press('Escape')
    await waitFor(
      async () => /^- \[ \] Book dentist #home #Dental-care \[due:: [\d-]+\]/u.test(await lineWith('Personal/Home.md', 'Book dentist')),
      'The new tag order was not written.',
    )
    await row.getByRole('combobox', { name: 'Tags: #home, #Dental-care' }).waitFor()
    // Pointing at a tag in the cell shows an × that removes it, without the editor.
    const dentalCare = row.locator('td[data-col-id=tags] [data-tag-color]', { hasText: '#Dental-care' })
    await dentalCare.hover()
    await dentalCare.locator('[data-slot=tag-remove]').click()
    await waitFor(
      async () => /^- \[ \] Book dentist #home \[due:: [\d-]+\]/u.test(await lineWith('Personal/Home.md', 'Book dentist')),
      'The tag was not removed from the cell.',
    )
    assert.equal(await page.locator('[data-slot=combobox-content]').count(), 0, 'The tag editor opened.')
    // Mod+Enter adds the typed tag and closes the editor. Obsidian's own
    // Mod+Enter hotkey kept the key from the editor. The new tags give the
    // row a new id, and the keyboard stays on its Tags cell.
    await row.getByRole('combobox', { name: 'Tags: #home' }).waitFor()
    await openTagEditor('Tags: #home')
    await page.getByRole('combobox', { name: 'Search or add tags' }).fill('Quick win')
    await page.getByRole('option', { name: 'Add #Quick-win' }).waitFor()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter')
    await waitFor(
      async () => /^- \[ \] Book dentist #home #Quick-win \[due:: [\d-]+\]/u.test(await lineWith('Personal/Home.md', 'Book dentist')),
      'Mod+Enter did not add the typed tag.',
    )
    // The note can change before the editor's closing animation ends.
    await waitFor(
      async () => (await page.locator('[data-slot=combobox-content]').count()) === 0,
      'Mod+Enter did not close the tag editor.',
      1000,
    )
    const focusedCell = () =>
      page.evaluate(() => {
        const cell = document.querySelector('.tasks-table-scope td[data-cell-focused]')
        if (document.activeElement?.getAttribute('data-slot') !== 'data-grid-table' || !cell) return ''
        return `${cell.getAttribute('data-col-id')} of ${cell.closest('tr').querySelector('td[data-col-id=description]').textContent}`
      })
    await waitFor(async () => (await focusedCell()).startsWith('tags of Book dentist'), 'The keyboard left the Tags cell.')
  })

  await step('edits a title inline', async () => {
    await page.getByRole('textbox', { name: 'Search tasks' }).fill('Call Ann')
    // One click on a title opens the inline editor.
    const row = root.locator('tbody tr', { hasText: 'Call Ann' })
    await row.locator('td').nth(1).click()
    const editor = root.locator('[data-slot=data-grid-cell-editor]')
    await editor.waitFor()
    // Long text wraps over the rows below while the row keeps its height, and
    // a line break becomes a space, as a task is one line.
    const rowHeight = (await row.boundingBox()).height
    await editor.fill(`Call Ann\n${'about the plans for the long weekend '.repeat(6)}`)
    assert.ok((await editor.boundingBox()).height > rowHeight * 2, 'The editor did not wrap the long title.')
    assert.equal((await row.boundingBox()).height, rowHeight)
    assert.doesNotMatch(await editor.inputValue(), /\n/u)
    await editor.fill('Call Ann about the trip #people')
    await page.keyboard.press('Enter')
    const yesterday = await page.evaluate(() => window.moment().subtract(1, 'day').format('YYYY-MM-DD'))
    await waitFor(
      async () => (await lineWith(`Daily/${yesterday}.md`, 'Call Ann'))?.includes('about the trip'),
      'The new title was not written.',
    )
  })

  await step('deletes a task after confirmation', async () => {
    await page.getByRole('textbox', { name: 'Search tasks' }).fill('Old redesign')
    await root.locator('tbody tr', { hasText: 'Old redesign idea' }).getByRole('button', { name: 'Task actions' }).click()
    await page.getByRole('menuitem', { name: 'Delete task…' }).click()
    await page.getByRole('button', { name: 'Delete task' }).click()
    await waitFor(
      async () => (await lineWith('Projects/Website.md', 'Old redesign idea')) === undefined,
      'The task line is still in the note.',
    )
    await page.getByRole('button', { name: 'Clear search' }).click()
  })

  await step('keeps a long task name short and inside the dialogs', async () => {
    const title =
      'Reply to https://timecampdev.atlassian.net/browse/TCD-13709_with_a_very_long_address_and_no_spaces and write down what the customer said about the new reports'
    // Gives back nothing: the new file object cannot be sent to the test.
    await page.evaluate(async (line) => {
      await window.app.vault.create('Notes/Long name.md', `- [ ] ${line}\n`)
    }, title)
    await root.getByRole('button', { name: 'Search' }).click()
    await page.getByRole('textbox', { name: 'Search tasks' }).fill('TCD-13709')
    const row = root.locator('tbody tr', { hasText: 'TCD-13709' })
    // The text wraps inside the dialog, the footer is as wide as the dialog,
    // and the name ends after 80 characters.
    const checkFits = async (dialog) => {
      const size = await dialog.evaluate((popup) => {
        const description = popup.querySelector('[data-slot=alert-dialog-description]')
        const footer = popup.querySelector('[data-slot=alert-dialog-footer]')
        return {
          popup: popup.getBoundingClientRect().width,
          footer: footer.getBoundingClientRect().width,
          textWidth: description.scrollWidth,
          room: description.clientWidth,
          text: description.textContent,
        }
      })
      assert.ok(size.textWidth <= size.room, `The text is ${size.textWidth}px wide in ${size.room}px.`)
      assert.ok(Math.abs(size.footer - size.popup) < 1, `The footer is ${size.footer}px wide in a ${size.popup}px dialog.`)
      assert.ok(size.text.includes('…”') && !size.text.includes('new reports'), size.text)
    }
    await row.getByRole('button', { name: 'Task actions' }).click()
    await page.getByRole('menuitem', { name: 'Delete task…' }).click()
    const deleteDialog = page.getByRole('alertdialog', { name: 'Delete this task?' })
    await checkFits(deleteDialog)
    await deleteDialog.getByRole('button', { name: 'Cancel' }).click()
    await deleteDialog.waitFor({ state: 'detached' })
    await row.getByRole('checkbox').click()
    const moveDialog = page.getByRole('alertdialog', { name: 'Move to today’s daily note?' })
    await checkFits(moveDialog)
    await moveDialog.getByRole('button', { name: 'Keep in note' }).click()
    await moveDialog.waitFor({ state: 'detached' })
    // The note goes again, so the next steps see the vault they expect.
    await page.evaluate(async () => {
      await window.app.vault.delete(window.app.vault.getAbstractFileByPath('Notes/Long name.md'))
    })
    await page.getByRole('button', { name: 'Clear search' }).click()
  })

  await step('cuts a task with its notes to the clipboard', async () => {
    // A stand-in for the clipboard, so a test run keeps the clipboard of the app in use.
    await page.evaluate(() => {
      Object.defineProperty(window.navigator.clipboard, 'writeText', {
        configurable: true,
        value: async (text) => {
          window.cutText = text
        },
      })
    })
    // Clear search in the step above closed the search field.
    await root.getByRole('button', { name: 'Search' }).click()
    await page.getByRole('textbox', { name: 'Search tasks' }).fill('Sort the receipts')
    await root.locator('tbody tr', { hasText: 'Sort the receipts' }).getByRole('button', { name: 'Task actions' }).click()
    await page.getByRole('menuitem', { name: 'Cut task' }).click()
    await waitFor(async () => !(await read('Notes/Inbox.md')).includes('Sort the receipts'), 'The task is still in its note.')
    assert.equal(await read('Notes/Inbox.md'), '# Inbox\n\n- [ ] Renew the passport\n')
    assert.equal(await page.evaluate(() => window.cutText), '- [ ] Sort the receipts\n  From the shoebox in the hall')
    await page.evaluate(() => delete window.navigator.clipboard.writeText)
    await page.getByRole('button', { name: 'Clear search' }).click()
  })

  await step('opens a task in a new ChatGPT or Claude desktop chat', async () => {
    // A stand-in for window.open, so the test opens no dialog and no app.
    await page.evaluate(() => {
      window.realOpen = window.open
      window.openedLinks = []
      window.open = (url) => {
        window.openedLinks.push(url)
        return null
      }
    })
    try {
      await root.getByRole('button', { name: 'Search' }).click()
      await page.getByRole('textbox', { name: 'Search tasks' }).fill('Write landing page copy')
      const actions = root.locator('tbody tr', { hasText: 'Write landing page copy' }).getByRole('button', { name: 'Task actions' })
      await actions.click()
      await page.getByRole('menuitem', { name: 'Run ChatGPT Desktop' }).click()
      await actions.click()
      await page.getByRole('menuitem', { name: 'Run Claude Desktop' }).click()
      const [chatGpt, claude] = (
        await waitFor(async () => {
          const links = await page.evaluate(() => window.openedLinks)
          return links.length === 2 ? links : null
        }, 'The chat links were not opened.')
      ).map((link) => new URL(link))
      const basePath = await page.evaluate(() => window.app.vault.adapter.getBasePath())
      const request = `Help me with this task ${await lineWith('Projects/Website.md', 'Write landing page copy')} ${path.join(basePath, 'Projects/Website.md')}.`
      // The prompt asks the agent to comment on the task that it is running,
      // with a link to its chat from the chat id in its environment.
      const checkPrompt = (prompt, chatLink, idVariable) => {
        assert.ok(prompt.startsWith(`${request}\n\nBefore you start, add this comment`), prompt)
        assert.match(prompt, /\[comment_\d{4}-\d{2}-\d{2} \d{2}:\d{2}:: Agent is running in /u)
        assert.ok(prompt.includes(`${chatLink}], with {id} replaced by the value of the ${idVariable} environment variable`), prompt)
      }
      // Without a folder in the settings, the chat works in the vault folder.
      assert.equal(`${chatGpt.protocol}//${chatGpt.host}${chatGpt.pathname}`, 'codex://threads/new')
      assert.equal(chatGpt.searchParams.get('path'), basePath)
      checkPrompt(chatGpt.searchParams.get('prompt'), 'codex://threads/{id}', 'CODEX_THREAD_ID')
      assert.equal(`${claude.protocol}//${claude.host}${claude.pathname}`, 'claude://code/new')
      assert.equal(claude.searchParams.get('folder'), basePath)
      checkPrompt(claude.searchParams.get('q'), 'claude://code/continue?session={id}', 'CLAUDE_CODE_HOST_SESSION_ID')

      // The Prompt setting is the message, with {task}, {note} and {comment} in it.
      // Typed into the settings tab rendered in the main window, as in "shows the settings tab".
      // Types `value`, or only reads the box with null, and waits until Obsidian
      // saves the prompt or shows why it does not.
      const typePrompt = (value) =>
        page.evaluate(async (value) => {
          const tab = window.app.setting.pluginTabs.find((candidate) => candidate.id === 'tasks-table')
          const { services } = window.app.plugins.plugins['tasks-table']
          tab.display()
          const box = tab.containerEl.querySelector('textarea')
          const item = box.closest('.setting-item')
          const shown = box.value
          let errorText = ''
          if (value !== null) {
            box.value = value
            box.dispatchEvent(new Event('input', { bubbles: true }))
            const start = Date.now()
            while (Date.now() - start < 3000) {
              if (item.classList.contains('is-invalid')) {
                errorText = item.querySelector('.setting-item-error').textContent
                break
              }
              if ((await services.invoke('settings:get', null)).chatPrompt === value.trim()) {
                break
              }
              await new Promise((resolve) => setTimeout(resolve, 50))
            }
          }
          tab.hide()
          return { shown, errorText }
        }, value)
      const storedPrompt = () =>
        page.evaluate(async () => (await window.app.plugins.plugins['tasks-table'].services.invoke('settings:get', null)).chatPrompt)
      const openClaudeWith = async (prompt) => {
        assert.equal((await typePrompt(prompt)).errorText, '')
        assert.equal(await storedPrompt(), prompt)
        const count = (await page.evaluate(() => window.openedLinks)).length
        await actions.click()
        await page.getByRole('menuitem', { name: 'Run Claude Desktop' }).click()
        const link = await waitFor(async () => (await page.evaluate(() => window.openedLinks))[count], 'The chat link was not opened.')
        return new URL(link).searchParams.get('q')
      }
      assert.deepEqual(await typePrompt('Plan this first: {task} {comment}'), {
        shown: 'Help me with this task {task} {note}.\n\n{comment}',
        errorText: 'Include {task} and {note} in the prompt.',
      })
      const task = (await lineWith('Projects/Website.md', 'Write landing page copy')).trim()
      const note = path.join(basePath, 'Projects/Website.md')
      const withComment = await openClaudeWith('{comment}\n\nThen plan this task:\n{task}\nThe note is {note}.')
      assert.ok(withComment.startsWith('Before you start, add this comment'), withComment)
      assert.ok(withComment.endsWith(`.\n\nThen plan this task:\n${task}\nThe note is ${note}.`), withComment)
      // Without {comment}, the message asks for no comment.
      assert.equal(await openClaudeWith('Review {task} in {note}.'), `Review ${task} in ${note}.`)
      // An empty box goes back to the default prompt, which the box then shows.
      assert.equal((await typePrompt('')).errorText, '')
      assert.equal(await storedPrompt(), '')
      assert.equal((await typePrompt(null)).shown, 'Help me with this task {task} {note}.\n\n{comment}')
    } finally {
      await page.evaluate(() => {
        window.open = window.realOpen
        delete window.realOpen
      })
    }
    await page.getByRole('button', { name: 'Clear search' }).click()
  })

  await step('adds, edits, cancels and undoes comments, and keeps them when the title changes', async () => {
    await root.getByRole('button', { name: 'Search' }).click()
    await page.getByRole('textbox', { name: 'Search tasks' }).fill('Renew the passport')
    const row = root.locator('tbody tr', { hasText: 'Renew the passport' })
    await row.getByRole('button', { name: 'Add a comment' }).click()
    // The field has the focus; Enter adds the comment with the current time.
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Book the photo [first]')
    await page.keyboard.press('Enter')
    const line = await waitFor(
      async () => {
        const current = await lineWith('Notes/Inbox.md', 'Renew the passport')
        return current?.includes('[comment_') ? current : null
      },
      'The comment was not written.',
    )
    assert.match(line, /^- \[ \] Renew the passport \[comment_\d{4}-\d{2}-\d{2} \d{2}:\d{2}:: Book the photo \[first\]\]$/u)
    await page.getByRole('list', { name: 'Comments' }).getByText('Book the photo [first]').waitFor()
    // A link back to an agent's chat shows as the app, ready to open.
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Agent is running in codex://threads/01a1a0f1-5cbe')
    await page.keyboard.press('Enter')
    const chatLink = page.getByRole('list', { name: 'Comments' }).getByRole('link', { name: 'ChatGPT' })
    await chatLink.waitFor()
    assert.equal(await chatLink.getAttribute('href'), 'codex://threads/01a1a0f1-5cbe')

    const comments = page.getByRole('list', { name: 'Comments' })
    const items = comments.getByRole('listitem')
    const editComment = page.getByRole('textbox', { name: 'Edit comment', exact: true })
    const beforeEdit = await waitFor(async () => {
      const current = await lineWith('Notes/Inbox.md', 'Renew the passport')
      return current?.includes(':: Agent is running in codex://threads/01a1a0f1-5cbe]') ? current : null
    }, 'The second comment was not saved.')
    await items.first().hover()
    await items.first().getByRole('button', { name: 'Edit comment', exact: true }).click()
    assert.equal(await editComment.inputValue(), 'Book the photo [first]')
    assert.ok(await editComment.evaluate((element) => element === document.activeElement))
    await editComment.fill('Book the photo [tomorrow]')
    await page.keyboard.press('Enter')
    await waitFor(
      async () => (await lineWith('Notes/Inbox.md', 'Renew the passport')) === beforeEdit.replace('Book the photo [first]', 'Book the photo [tomorrow]'),
      'The edited comment did not preserve its timestamp and the other comment.',
    )
    await comments.getByText('Book the photo [tomorrow]').waitFor()
    assert.equal(await chatLink.getAttribute('href'), 'codex://threads/01a1a0f1-5cbe')

    // Escape cancels just the edit and leaves the popup and the saved text open.
    await items.first().getByRole('button', { name: 'Edit comment', exact: true }).click()
    await editComment.fill('Discard this edit')
    await page.keyboard.press('Escape')
    await comments.getByText('Book the photo [tomorrow]').waitFor()
    assert.equal(await editComment.count(), 0)
    assert.equal(await lineWith('Notes/Inbox.md', 'Renew the passport'), beforeEdit.replace('Book the photo [first]', 'Book the photo [tomorrow]'))

    // Editing a link exposes its full text, and Save writes it back as a link.
    await items.last().hover()
    await items.last().getByRole('button', { name: 'Edit comment', exact: true }).click()
    assert.equal(await editComment.inputValue(), 'Agent is running in codex://threads/01a1a0f1-5cbe')
    await editComment.fill('Agent finished in codex://threads/01a1a0f1-5cbe')
    await page.getByRole('button', { name: 'Save comment', exact: true }).click()
    await waitFor(
      async () => (await lineWith('Notes/Inbox.md', 'Renew the passport'))?.includes(':: Agent finished in codex://threads/01a1a0f1-5cbe]'),
      'The edited link comment was not saved.',
    )
    await chatLink.waitFor()
    await row.getByRole('button', { name: '2 comments' }).click()
    await page.locator('[data-slot=popover-content]').waitFor({ state: 'detached' })
    await row.getByRole('button', { name: '2 comments' }).waitFor()

    // The table's Undo restores the comment before its edit, including its time.
    await root.getByRole('grid').focus()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+KeyZ' : 'Control+KeyZ')
    await waitFor(
      async () => (await lineWith('Notes/Inbox.md', 'Renew the passport')) === beforeEdit.replace('Book the photo [first]', 'Book the photo [tomorrow]'),
      'Undo did not restore the edited comment.',
    )
    // The title editor shows the title without the comment, and a new title keeps it.
    await row.locator('td[data-col-id=description]').click()
    const editor = root.locator('[data-slot=data-grid-cell-editor]')
    await editor.waitFor()
    assert.equal(await editor.inputValue(), 'Renew the passport')
    await editor.fill('Renew the passport early')
    await page.keyboard.press('Enter')
    await waitFor(
      async () => (await lineWith('Notes/Inbox.md', 'Renew the passport early'))?.includes(':: Book the photo [tomorrow]]'),
      'The new title did not keep the comment.',
    )
    await page.getByRole('button', { name: 'Clear search' }).click()
  })

  await step('adds a task to today’s daily note with Mod+N', async () => {
    // Focus the table without opening an editor, then press the shortcut.
    await root.getByRole('grid').focus()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+KeyN' : 'Control+KeyN')
    const input = page.getByRole('textbox', { name: 'New task' })
    await input.waitFor({ timeout: 3000 }).catch(async (error) => {
      const state = await page.evaluate(() => ({
        activeLeaf: window.app.workspace.activeLeaf?.view.getViewType(),
        activeElement: `${document.activeElement?.tagName} ${document.activeElement?.className}`.slice(0, 120),
        hasFocus: document.hasFocus(),
        activeWindowIsMain: window.activeWindow === window,
      }))
      throw new Error(`${error.message}\n  ${JSON.stringify(state)}`)
    })
    await input.fill('Buy milk #home')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    const today = await page.evaluate(() => window.moment().format('YYYY-MM-DD'))
    const line = await waitFor(() => lineWith(`Daily/${today}.md`, 'Buy milk'), 'The daily note has no new task.')
    assert.match(line, /^- \[ \] Buy milk #home \[created:: \d{4}-\d{2}-\d{2}\]$/u)
  })

  await step('filters tasks from daily notes', async () => {
    const filterDailyNote = (day) => addFilter('Daily note', day)
    // Yesterday's note holds "Call Ann" and "Gym"; the step above created today's note.
    await filterDailyNote('Any day')
    await root.getByText('3 results').waitFor()
    await root.getByRole('button', { name: 'Remove filter' }).click()
    await filterDailyNote('Today')
    await root.getByText('1 result', { exact: true }).waitFor()
    assert.equal(await root.locator('tbody tr', { hasText: 'Buy milk' }).count(), 1)
    // A day picked from the calendar. Opened from the keyboard, the calendar
    // focuses today, so the left arrow moves to yesterday.
    // The keys wait until the value menu has the focus.
    await root.getByRole('button', { name: 'Daily note: Today' }).focus()
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.activeElement?.closest('[data-slot=dropdown-menu-content]'))
    await page.keyboard.press('End')
    await page.waitForFunction(() => document.activeElement?.textContent === 'Pick a date…')
    await page.keyboard.press('Enter')
    await page.locator('[data-slot=popover-content][data-open] [role=grid]').waitFor()
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('Enter')
    await root.getByText('2 results', { exact: true }).waitFor()
    const yesterday = await page.evaluate(() => window.moment().subtract(1, 'day').format('YYYY-MM-DD'))
    await waitFor(
      async () =>
        (await page.evaluate(async () => {
          const views = await window.app.plugins.plugins['tasks-table'].services.invoke('views:list', null)
          return views.find((view) => view.name === 'All tasks').config.filters.flatMap((filter) => filter.values).join()
        })) === yesterday,
      'The view did not save the picked day.',
    )
    await root.getByRole('button', { name: 'Remove filter' }).click()
  })

  await step('filters first-level tasks and subtasks', async () => {
    const resultCount = async () =>
      Number((await root.getByText(/^\d[\d,]* results?$/u).first().textContent()).replace(/\D/gu, ''))
    // From the index: the count on screen can still show the previous step's filter.
    const allCount = await page.evaluate(
      async () =>
        (
          await window.app.plugins.plugins['tasks-table'].services.invoke('tasks:list', {
            filters: [],
            sorting: [],
            search: '',
          })
        ).length,
    )
    // "Book venue" is the only subtask in the fixture vault.
    await addFilter('Level', 'Subtask')
    await root.getByText('1 result', { exact: true }).waitFor()
    assert.equal(await root.locator('tbody tr', { hasText: 'Book venue' }).count(), 1)
    await root.getByRole('button', { name: 'Remove filter' }).click()
    await addFilter('Level', 'First level')
    await waitFor(async () => (await resultCount()) === allCount - 1, 'First level did not leave out the subtask.')
    await root.getByRole('button', { name: 'Remove filter' }).click()
  })

  await step('shows edits made in notes', async () => {
    // Mod+F opens the search field and focuses it.
    await root.getByRole('grid').focus()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+KeyF' : 'Control+KeyF')
    await waitFor(
      () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Search tasks'),
      'Mod+F did not focus the search field.',
    )
    await page.getByRole('textbox', { name: 'Search tasks' }).fill('Pay rent')
    // Typing in Obsidian's editor reaches the table once Obsidian saves the note.
    await page.evaluate(async () => {
      const leaf = window.app.workspace.getLeaf('split')
      await leaf.openFile(window.app.vault.getAbstractFileByPath('Personal/Home.md'))
      const { editor } = leaf.view
      const line = editor.getValue().split('\n').findIndex((text) => text.includes('Pay rent'))
      editor.replaceRange(' today', { line, ch: editor.getLine(line).indexOf('Pay rent') + 'Pay rent'.length })
    })
    await root.getByText('Pay rent today').waitFor({ timeout: 10000 })
    // A change from outside Obsidian, such as sync, arrives through the file watcher.
    // It is written only after Obsidian saved the edit above, so the two do not race.
    await waitFor(async () => (await read('Personal/Home.md'))?.includes('Pay rent today'), 'Obsidian did not save.')
    const file = path.join(vaultPath, 'Personal/Home.md')
    await writeFile(file, (await readFile(file, 'utf8')).replace('Pay rent today', 'Pay rent tomorrow'))
    await root.getByText('Pay rent tomorrow').waitFor({ timeout: 5000 })
    await page.getByRole('button', { name: 'Clear search' }).click()
  })

  await step('moves a task to the daily note of its new start date, and undoes the move with Mod+Z', async () => {
    const sourceBefore = await read('Projects/Website.md')
    await root.getByRole('button', { name: 'Properties' }).click()
    await page.getByRole('menuitemcheckbox', { name: 'Start' }).click()
    await page.keyboard.press('Escape')
    await root.getByRole('button', { name: 'Search' }).click()
    await page.getByRole('textbox', { name: 'Search tasks' }).fill('Prepare offsite')
    const setStartTomorrow = async () => {
      await root.locator('tbody tr', { hasText: 'Prepare offsite agenda' }).getByRole('button', { name: /start date/u }).click()
      await page.getByRole('button', { name: 'Tomorrow' }).click()
    }
    await setStartTomorrow()
    const tomorrow = await page.evaluate(() => window.moment().add(1, 'day').format('YYYY-MM-DD'))
    // The daily note did not exist: it is created from the template, and the task
    // with its subtask goes after the last line with content, as new tasks do.
    const note = await waitFor(() => read(`Daily/${tomorrow}.md`), 'The daily note was not created.')
    assert.equal(note, `# ${tomorrow}\n- [ ] Prepare offsite agenda #work [start:: ${tomorrow}]\n\t- [ ] Book venue\n\n`)
    // The task is added to the daily note first and removed from its note after that.
    await waitFor(async () => {
      const source = await read('Projects/Website.md')
      return !source.includes('Prepare offsite agenda') && !source.includes('Book venue')
    }, 'The task is still in its old note.')
    await root.locator('tbody tr', { hasText: 'Prepare offsite agenda' }).getByText(tomorrow).waitFor()
    // Mod+Z puts the task, with its subtask, back where it was in its note,
    // without the start date, and takes it out of the daily note.
    await root.getByRole('grid').focus()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+KeyZ' : 'Control+KeyZ')
    await waitFor(
      async () => (await read('Projects/Website.md')) === sourceBefore,
      'Mod+Z did not move the task back to its note.',
    )
    // The task is put back first, so the daily note changes a moment later.
    await waitFor(
      async () => (await read(`Daily/${tomorrow}.md`)) === `# ${tomorrow}\n\n`,
      'Mod+Z did not take the task out of the daily note.',
    )
    await root.locator('tbody tr', { hasText: 'Prepare offsite agenda' }).getByText(tomorrow).waitFor({ state: 'detached' })
    // The next steps expect the task in tomorrow's daily note, so it moves there again.
    await setStartTomorrow()
    await waitFor(
      async () => (await read(`Daily/${tomorrow}.md`)) === note,
      'The task did not move to tomorrow’s daily note again.',
    )
    await page.getByRole('button', { name: 'Clear search' }).click()
    // Hide the column again, so the next steps see the table as before.
    await root.getByRole('button', { name: 'Properties' }).click()
    await page.getByRole('menuitemcheckbox', { name: 'Start' }).click()
    await page.keyboard.press('Escape')
    await root.locator('[data-slot=scroll-area-viewport]').first().evaluate((viewport) => {
      viewport.scrollLeft = 0
    })
  })

  await step('asks to move a cancelled task to today’s daily note, and saves the answer', async () => {
    const [today, tomorrow] = await page.evaluate(() => [
      window.moment().format('YYYY-MM-DD'),
      window.moment().add(1, 'day').format('YYYY-MM-DD'),
    ])
    const getMoveSetting = () =>
      page.evaluate(
        async () =>
          (await window.app.plugins.plugins['tasks-table'].services.invoke('settings:get', null)).moveClosedToToday,
      )
    const setStatus = async (title, status) => {
      await page.getByRole('textbox', { name: 'Search tasks' }).fill(title)
      await root.locator('tbody tr', { hasText: title }).getByRole('button', { name: /^Status: /u }).click()
      await page.getByRole('menuitemradio', { name: status }).click()
    }
    await root.getByRole('button', { name: 'Search' }).click()
    // The step above moved the task, with its subtask, to tomorrow's daily note.
    await setStatus('Prepare offsite agenda', 'Cancelled')
    const dialog = page.getByRole('alertdialog', { name: 'Move to today’s daily note?' })
    await dialog.getByText(`from ${tomorrow} to today’s daily note`).waitFor()
    // Move has the focus, so Enter moves the task.
    await page.waitForFunction(() => document.activeElement?.textContent === 'Move')
    await dialog.getByRole('checkbox', { name: 'Don’t ask again' }).click()
    await dialog.getByRole('button', { name: 'Move' }).click()
    const note = await waitFor(async () => {
      const content = await read(`Daily/${today}.md`)
      return content?.includes('Prepare offsite agenda') ? content : null
    }, 'The task was not moved to today’s daily note.')
    const moved = `- [-] Prepare offsite agenda #work [start:: ${tomorrow}] [cancelled:: ${today}]\n\t- [ ] Book venue\n`
    assert.ok(note.includes(moved), `Today’s daily note:\n${note}`)
    await waitFor(
      async () => !(await read(`Daily/${tomorrow}.md`)).includes('Prepare offsite agenda'),
      'The task is still in tomorrow’s daily note.',
    )
    assert.equal(await getMoveSetting(), 'always')
    // With the answer saved, the next completed task moves without a question.
    await setStatus('Ship beta', 'Done')
    await waitFor(
      async () => (await lineWith(`Daily/${today}.md`, 'Ship beta'))?.startsWith('- [x] Ship beta'),
      'The done task did not move to today’s daily note.',
    )
    assert.equal(await lineWith('Projects/Website.md', 'Ship beta'), undefined)
    assert.equal(await dialog.count(), 0)
    await page.evaluate(() =>
      window.app.plugins.plugins['tasks-table'].services.invoke('settings:update', { moveClosedToToday: 'ask' }),
    )
    await page.getByRole('button', { name: 'Clear search' }).click()
  })

  await step('shows the new day when the date changes', async () => {
    const tomorrow = await page.evaluate(() => window.moment().add(1, 'day').format('YYYY-MM-DD'))
    const taskLine = `- [ ] Water the plants [due:: ${tomorrow}]\n`
    // Moves the clock without a change in any note, then comes back to Obsidian.
    const setClock = (days) =>
      page.evaluate((offset) => {
        const RealDate = (window.realDate ??= window.Date)
        const now = () => RealDate.now() + offset
        window.Date = offset === 0
          ? RealDate
          : new Proxy(RealDate, {
              construct: (target, args) => (args.length === 0 ? new target(now()) : new target(...args)),
              get: (target, key) => (key === 'now' ? now : Reflect.get(target, key)),
            })
        window.dispatchEvent(new Event('focus'))
      }, days * 24 * 60 * 60 * 1000)
    const changeNote = (from, to) =>
      page.evaluate(
        async ([notePath, oldText, newText]) => {
          const file = window.app.vault.getAbstractFileByPath(notePath)
          await window.app.vault.process(file, (data) => (oldText === '' ? data + newText : data.replace(oldText, newText)))
        },
        [`Daily/${tomorrow}.md`, from, to],
      )
    const row = root.locator('tbody tr', { hasText: 'Water the plants' })
    await changeNote('', taskLine)
    await root.getByRole('button', { name: 'Search' }).click()
    await page.getByRole('textbox', { name: 'Search tasks' }).fill('Water the plants')
    await row.getByText('Tomorrow', { exact: true }).waitFor()
    try {
      // A row that stays in the list shows its dates for the new day.
      await setClock(1)
      await row.getByText('Today', { exact: true }).waitFor()
      await setClock(0)
      await row.getByText('Tomorrow', { exact: true }).waitFor()
      // Filters by day match the new day's tasks.
      await addFilter('Daily note', 'Today')
      await row.waitFor({ state: 'detached' })
      await setClock(1)
      await row.waitFor()
    } finally {
      await setClock(0)
    }
    await row.waitFor({ state: 'detached' })
    await root.getByRole('button', { name: 'Remove filter' }).click()
    await row.waitFor()
    // The tasks are on this computer, so the table also follows the notes offline.
    const session = await page.context().newCDPSession(page)
    const setOffline = (offline) =>
      session.send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
    await session.send('Network.enable')
    await setOffline(true)
    try {
      await page.waitForFunction(() => !navigator.onLine)
      await changeNote(taskLine, '')
      await row.waitFor({ state: 'detached' })
    } finally {
      await setOffline(false)
      await session.detach()
    }
    await page.getByRole('button', { name: 'Clear search' }).click()
  })

  await step('sorts by tags', async () => {
    const firstRowTags = () => root.locator('tbody tr').first().locator('td').nth(5).textContent()
    await root.locator('thead').getByRole('button', { name: /Tags/u }).click()
    await page.getByRole('menuitem', { name: 'Sort ascending' }).click()
    await waitFor(async () => (await firstRowTags())?.startsWith('#bulk/0'), 'Tags did not sort A to Z.')
    await root.locator('thead').getByRole('button', { name: /Tags/u }).click()
    await page.getByRole('menuitem', { name: 'Sort descending' }).click()
    await waitFor(async () => (await firstRowTags()) === '#work/marketing', 'Tags did not sort Z to A.')
    await root.getByRole('button', { name: 'Sort', exact: true }).click()
    await page.getByRole('button', { name: 'Remove sort by Tags' }).click()
    await page.keyboard.press('Escape')
  })

  await step('shows inline fields as properties and filters', async () => {
    const toggleProperties = async () => {
      await root.getByRole('button', { name: 'Properties' }).click()
      await page.getByRole('menuitemcheckbox', { name: 'type', exact: true }).click()
      await page.getByRole('menuitemcheckbox', { name: 'person', exact: true }).click()
      await page.keyboard.press('Escape')
    }
    await toggleProperties()
    await root.locator('thead').getByText('type', { exact: true }).waitFor()
    await root.getByRole('button', { name: 'Search' }).click()
    await page.getByRole('textbox', { name: 'Search tasks' }).fill('Fix bike')
    const row = root.locator('tbody tr', { hasText: 'Fix bike' })
    await row.getByText('home', { exact: true }).waitFor()
    // Links in values read as in the note.
    await row.getByText('Ann', { exact: true }).waitFor()
    // A value is edited in its cell, in place in the note.
    const editor = root.locator('[data-slot=data-grid-cell-editor]')
    await row.locator('td[data-col-id="field:type"]').click()
    assert.equal(await editor.inputValue(), 'home')
    await editor.fill('garage')
    await page.keyboard.press('Enter')
    await waitFor(
      async () => (await lineWith('Projects/Fields.md', 'Fix bike')) === '- [ ] Fix bike [type:: garage] [estimate:: 1] [person:: [[People/Ann Smith|Ann]]]',
      'The new field value was not written.',
    )
    // The cell of a link holds the link while it is edited.
    await row.locator('td[data-col-id="field:person"]').click()
    assert.equal(await editor.inputValue(), '[[People/Ann Smith|Ann]]')
    await page.keyboard.press('Escape')
    // An empty value removes the field; Mod+Z puts the line back.
    await row.locator('td[data-col-id="field:type"]').click()
    await editor.fill('')
    await page.keyboard.press('Enter')
    await waitFor(
      async () => (await lineWith('Projects/Fields.md', 'Fix bike')) === '- [ ] Fix bike [estimate:: 1] [person:: [[People/Ann Smith|Ann]]]',
      'Clearing the cell did not remove the field.',
    )
    await root.getByRole('grid').focus()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+KeyZ' : 'Control+KeyZ')
    await waitFor(
      async () => (await lineWith('Projects/Fields.md', 'Fix bike'))?.includes('[type:: garage]'),
      'Mod+Z did not bring the field back.',
    )
    // A link in a value is ready to open, and a link back to an agent's chat shows as the app.
    const typeCell = row.locator('td[data-col-id="field:type"]')
    await typeCell.click()
    await editor.fill('codex://threads/01a1a0f1-5cbe')
    await page.keyboard.press('Enter')
    const fieldLink = typeCell.getByRole('link', { name: 'ChatGPT' })
    await fieldLink.waitFor()
    assert.equal(await fieldLink.getAttribute('href'), 'codex://threads/01a1a0f1-5cbe')
    // A click on the link is the link's own and opens no editor. The click is
    // stopped from opening the address, so the test opens no dialog and no app.
    await page.evaluate(() => {
      window.clickedLinks = []
      window.keepLinkClosed = (event) => {
        const link = event.target.closest('a[href]')
        if (link) {
          window.clickedLinks.push(link.getAttribute('href'))
          event.preventDefault()
        }
      }
      window.addEventListener('click', window.keepLinkClosed, true)
    })
    try {
      await fieldLink.click()
      assert.deepEqual(await page.evaluate(() => window.clickedLinks), ['codex://threads/01a1a0f1-5cbe'])
      assert.equal(await editor.count(), 0, 'A click on the link opened the cell editor.')
    } finally {
      await page.evaluate(() => window.removeEventListener('click', window.keepLinkClosed, true))
    }
    // A click beside the link edits the value. The next step filters on the
    // value the vault started with.
    const { width, height } = await typeCell.boundingBox()
    await typeCell.click({ position: { x: width - 12, y: height / 2 } })
    assert.equal(await editor.inputValue(), 'codex://threads/01a1a0f1-5cbe')
    await editor.fill('home')
    await page.keyboard.press('Enter')
    await waitFor(
      async () => (await lineWith('Projects/Fields.md', 'Fix bike'))?.includes('[type:: home]'),
      'The field did not go back to its value.',
    )
    await page.getByRole('button', { name: 'Clear search' }).click()

    await addFilter('type', 'work')
    await root.getByText('1 result', { exact: true }).waitFor()
    assert.equal(await root.locator('tbody tr', { hasText: 'Draft budget' }).count(), 1)
    await root.getByRole('button', { name: 'Remove filter' }).click()

    // A field column keeps its own width: one made narrower gives no space to
    // the other field columns. The colon in "field:type" once kept the width
    // out of CSS, and every field column showed the same width.
    const fieldHeader = (key) => root.locator(`thead th[data-col-id="field:${key}"]`)
    const fieldWidth = async (key) => Math.round((await fieldHeader(key).boundingBox()).width)
    await fieldHeader('person').scrollIntoViewIfNeeded()
    const [typeWidth, personWidth] = [await fieldWidth('type'), await fieldWidth('person')]
    const typeHandle = await fieldHeader('type').locator('[data-slot=data-grid-table-resize-handle]').boundingBox()
    await page.mouse.move(typeHandle.x + typeHandle.width / 2, typeHandle.y + typeHandle.height / 2)
    await page.mouse.down()
    await page.mouse.move(typeHandle.x + typeHandle.width / 2 - 60, typeHandle.y + typeHandle.height / 2, { steps: 10 })
    await page.mouse.up()
    await waitFor(async () => (await fieldWidth('type')) === typeWidth - 60, 'The field column did not get narrower.')
    assert.equal(await fieldWidth('person'), personWidth, 'Another field column took the width.')
    // The narrowest column still holds its header's icons.
    const personHandle = await fieldHeader('person').locator('[data-slot=data-grid-table-resize-handle]').boundingBox()
    await page.mouse.move(personHandle.x + personHandle.width / 2, personHandle.y + personHandle.height / 2)
    await page.mouse.down()
    await page.mouse.move(personHandle.x + personHandle.width / 2 - 300, personHandle.y + personHandle.height / 2, { steps: 10 })
    await page.mouse.up()
    await waitFor(async () => (await fieldWidth('person')) < personWidth, 'The field column did not get narrower.')
    const icons = await fieldHeader('person').evaluate((cell) => {
      const { left, right } = cell.getBoundingClientRect()
      return [...cell.querySelectorAll('button svg')].map((icon) => {
        const box = icon.getBoundingClientRect()
        return box.left >= left && box.right <= right
      })
    })
    assert.deepEqual(icons, [true, true], 'A header icon is outside its narrow column.')
    await toggleProperties()
  })

  await step('groups tasks in two levels and closes a group', async () => {
    const groupHeaders = root.locator('[data-slot=data-grid-group-row]')
    const groupName = (index) => groupHeaders.nth(index).getByRole('button')
    const savedGrouping = () =>
      page.evaluate(async () => {
        const views = await window.app.plugins.plugins['tasks-table'].services.invoke('views:list', null)
        const { grouping, collapsedGroups } = views.find((view) => view.name === 'All tasks').config
        return `${grouping.map((level) => level.field).join()} ${collapsedGroups.join()}`
      })
    // An open, empty search field closes only after a press on Group is over,
    // so the button stays under the pointer: a press as long as a person's opens it.
    const search = page.getByRole('textbox', { name: 'Search tasks' })
    if (!(await search.count())) {
      await root.getByRole('button', { name: 'Search' }).click()
    }
    await search.fill('')
    await root.getByRole('button', { name: 'Group', exact: true }).click({ delay: 80 })
    await page.getByRole('combobox', { name: 'Group property' }).click()
    await page.getByRole('option', { name: 'Status', exact: true }).click()
    await page.keyboard.press('Escape')
    await groupHeaders.first().waitFor()
    assert.match(await groupHeaders.first().textContent(), /^StatusIn progress\d+$/u)
    // Only the name opens and closes a group, not the rest of its header.
    await groupHeaders.first().click({ position: { x: 600, y: 18 } })
    assert.equal(await groupName(0).getAttribute('aria-expanded'), 'true')
    // A closed group hides its tasks, so the next group's header follows it.
    await groupName(0).click()
    await waitFor(
      async () => (await groupHeaders.nth(1).textContent())?.startsWith('StatusTo do'),
      'The group did not close.',
    )
    assert.equal(await groupName(0).getAttribute('aria-expanded'), 'false')
    await waitFor(async () => (await savedGrouping()) === 'status group:in_progress', 'The view did not save the group.')
    // A second level groups each group again; the closed group stays closed.
    await root.getByRole('button', { name: 'Group', exact: true }).click()
    await page.getByRole('button', { name: 'Add subgroup' }).click()
    await page.keyboard.press('Escape')
    await waitFor(
      async () => (await groupHeaders.nth(2).textContent())?.startsWith('PriorityNormal'),
      'The priority subgroups did not put Normal first.',
    )
    assert.match(await groupHeaders.nth(1).textContent(), /^StatusTo do\d+$/u)
    await waitFor(
      async () => (await savedGrouping()) === 'status,priority group:in_progress',
      'The view did not save the second level.',
    )
    await root.getByRole('button', { name: 'Group', exact: true }).click()
    await page.getByRole('button', { name: 'Remove group by Priority' }).click()
    await page.getByRole('button', { name: 'Remove group by Status' }).click()
    await page.keyboard.press('Escape')
    await waitFor(async () => (await groupHeaders.count()) === 0, 'The groups did not go away.')
    await waitFor(async () => (await savedGrouping()) === ' ', 'The view did not save the removal.')
  })

  await step('adds a filter and a sort', async () => {
    await addFilter('Status', 'Done')
    await waitFor(async () => (await root.getByText('Done', { exact: true }).count()) > 0, 'No done tasks shown.')
    await root.getByRole('button', { name: 'Sort', exact: true }).click()
    await page.getByRole('button', { name: 'Add sort' }).click()
    await page.keyboard.press('Escape')
  })

  await step('switches a filter between is and is any of', async () => {
    const statusFilter = () =>
      page.evaluate(async () => {
        const views = await window.app.plugins.plugins['tasks-table'].services.invoke('views:list', null)
        // Views save a moment after the last change; until then there may be no filter.
        const filter = views.find((view) => view.name === 'All tasks').config.filters[0]
        return filter ? `${filter.operator} ${filter.values.join()}` : null
      })
    await root.getByRole('button', { name: 'is', exact: true }).click()
    // The operator menu only; another menu may still be closing.
    const operators = page
      .getByRole('menu')
      .filter({ has: page.getByRole('menuitem', { name: 'is not any of' }) })
      .getByRole('menuitem')
    await operators.last().waitFor()
    assert.deepEqual(await operators.allTextContents(), ['is', 'is not', 'is any of', 'is not any of'])
    // Each label stays on one line.
    const heights = await operators.evaluateAll((items) =>
      items.map((item) => Math.round(item.getBoundingClientRect().height)),
    )
    assert.equal(new Set(heights).size, 1, `Operator rows have different heights: ${heights.join()}`)
    await page.getByRole('menuitem', { name: 'is any of', exact: true }).click()
    // The filter chip's value; status cells in the table have the same name.
    await root.locator('[data-slot=button-group]').getByRole('button', { name: 'Status: Done' }).click()
    await page.getByRole('option', { name: 'Cancelled' }).click()
    await page.keyboard.press('Escape')
    await waitFor(async () => (await statusFilter()) === 'is_any_of done,cancelled', 'Is any of did not keep two values.')
    await root.getByRole('button', { name: 'is any of', exact: true }).click()
    await page.getByRole('menuitem', { name: 'is', exact: true }).click()
    await waitFor(async () => (await statusFilter()) === 'is done', 'Is did not keep only the first value.')
  })

  await step('saves view changes on its own', async () => {
    // Earlier steps can leave the table scrolled sideways, with the Task column's edge out of view.
    await root.locator('[data-slot=scroll-area-viewport]').first().evaluate((viewport) => {
      viewport.scrollLeft = 0
    })
    await root.getByRole('button', { name: 'Properties' }).click()
    await page.getByRole('menuitemcheckbox', { name: 'Folder' }).click()
    await page.keyboard.press('Escape')
    const handle = root.locator('thead th').nth(1).locator('[data-slot=data-grid-table-resize-handle]')
    const box = await handle.boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 - 100, box.y + box.height / 2, { steps: 10 })
    await page.mouse.up()
    await root.locator('thead').getByRole('button', { name: /Status/u }).click()
    await page.getByRole('menuitem', { name: 'Move to right' }).click()
    await page.keyboard.press('Escape')
    // No save step: after a reload the view comes back from data.json as it was left.
    await page.waitForTimeout(1500)
    await page.evaluate(async () => {
      await window.app.plugins.disablePlugin('tasks-table')
      await window.app.plugins.enablePlugin('tasks-table')
    })
    const { config } = await page.evaluate(async () =>
      (await window.app.plugins.plugins['tasks-table'].services.invoke('views:list', null)).find(
        (view) => view.name === 'All tasks',
      ),
    )
    assert.deepEqual(
      config.filters.map((filter) => `${filter.field} ${filter.values.join()}`),
      ['status done'],
    )
    assert.equal(config.sorting.length, 1)
    assert.notEqual(config.columnVisibility.folder, false)
    assert.equal(config.columnSizing.description, 320)
    assert.ok(config.columnOrder.indexOf('status') > config.columnOrder.indexOf('priority'))
  })

  await step('keeps a new view after the plugin reloads', async () => {
    await root.getByRole('button', { name: /^All tasks/u }).click()
    await page.getByRole('menuitem', { name: 'Duplicate view…' }).click()
    await page.getByRole('textbox', { name: 'Name' }).fill('Smoke view')
    await page.getByRole('button', { name: 'Duplicate view' }).click()
    await root.getByRole('button', { name: /^Smoke view/u }).waitFor()
    await page.waitForTimeout(800)
    await page.evaluate(async () => {
      await window.app.plugins.disablePlugin('tasks-table')
      await window.app.plugins.enablePlugin('tasks-table')
    })
    await root.getByRole('button', { name: /^Smoke view/u }).waitFor({ timeout: 10000 })
    const saved = JSON.parse(await readFile(dataPath, 'utf8'))
    assert.ok(saved.views.some((view) => view.name === 'Smoke view'))
    assert.equal(existsSync(legacyDatabasePath), false)
  })

  // The plugin saves its last changes after it unloads, so the files wait for that.
  const disablePlugin = async () => {
    await page.evaluate(() => window.app.plugins.disablePlugin('tasks-table'))
    await page.waitForTimeout(800)
  }

  await step('moves the saved views and settings of Tasks Table 0.5.0 to data.json', async () => {
    await disablePlugin()
    const before = await readFile(dataPath, 'utf8')
    const { settings, views } = JSON.parse(before)
    const moved = {
      ...views[0],
      id: 'moved-view',
      name: 'Moved view',
      position: views.length,
      config: { ...views[0].config, sorting: [{ id: 'dueDate', desc: true }] },
    }
    // As 0.5.0 left it: no data.json, and the data in its SQLite file.
    await writeLegacyDatabase(legacyDatabasePath, {
      settings: { ...settings, newTaskHeading: 'Moved heading' },
      views: [...views, moved],
    })
    await rm(dataPath)
    try {
      await page.evaluate(() => window.app.plugins.enablePlugin('tasks-table'))
      await waitFor(() => existsSync(dataPath) && !existsSync(legacyDatabasePath), 'The data did not move to data.json')
      const saved = JSON.parse(await readFile(dataPath, 'utf8'))
      assert.deepEqual(saved, {
        version: 1,
        settings: { ...settings, newTaskHeading: 'Moved heading' },
        views: [...views, moved],
      })
      const heading = await page.evaluate(
        () => window.app.plugins.plugins['tasks-table'].services.getSettings().newTaskHeading,
      )
      assert.equal(heading, 'Moved heading')
      await root.getByRole('button', { name: /^Smoke view/u }).click()
      await page.getByRole('menuitemradio', { name: 'Moved view' }).click()
      await root.getByRole('button', { name: /^Moved view/u }).waitFor()
    } finally {
      await disablePlugin()
      await writeFile(dataPath, before)
      await rm(legacyDatabasePath, { force: true })
      await page.evaluate(() => window.app.plugins.enablePlugin('tasks-table'))
    }
    // The selected view is gone, so the table shows the first view.
    await root.getByRole('button', { name: /^Open/u }).waitFor({ timeout: 10000 })
  })

  await step('shows the views that sync changes in data.json', async () => {
    const before = await readFile(dataPath, 'utf8')
    const data = JSON.parse(before)
    const synced = { ...data.views[0], id: 'synced-view', name: 'Synced view', position: data.views.length }
    await root.getByRole('button', { name: /^Open/u }).click()
    const item = page.getByRole('menuitemradio', { name: 'Synced view' })
    // Like sync from another device: the file changes while the plugin runs.
    await writeFile(dataPath, JSON.stringify({ ...data, views: [...data.views, synced] }, undefined, 2))
    await item.waitFor({ timeout: 10000 })
    await writeFile(dataPath, before)
    await item.waitFor({ state: 'detached', timeout: 10000 })
    await page.keyboard.press('Escape')
  })

  await step('shows the settings tab', async () => {
    // Rendered in the main window: Obsidian 1.15 shows its settings in a window
    // of its own, which would take the focus from the app in use.
    const readTab = () =>
      page.evaluate(() => {
        const tab = window.app.setting.pluginTabs.find((candidate) => candidate.id === 'tasks-table')
        if (!tab.containerEl.hasChildNodes()) {
          tab.display()
        }
        return tab.containerEl.textContent
      })
    await waitFor(
      async () => {
        const text = await readTab()
        return text.includes('Write dates and priority as') && /\d[\d,]* tasks in \d+ notes/u.test(text)
      },
      'The settings tab did not show its settings and the index status.',
    )
    await page.evaluate(() => window.app.setting.pluginTabs.find((tab) => tab.id === 'tasks-table').hide())
  })

  await step('logs no errors', () => {
    assert.deepEqual(errors, [], `Errors: ${errors.join(' | ')}`)
  })
} finally {
  await obsidian.close()
}

const failed = results.filter((result) => !result.ok)
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed.`)
// A failed run keeps the vault with its screenshots for a look; a passed run removes it.
if (failed.length > 0) {
  console.log(`Vault and screenshots: ${vaultPath}`)
  process.exitCode = 1
} else {
  await rm(vaultPath, { recursive: true, force: true })
}
