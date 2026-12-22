// The standalone items in the sidebar and in a panel: an article's three block
// fields, its sections numbered within it, and what the site doesn't support on a
// standalone page left out: the embed block and the figure self-reference.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeBrowser, openSession, waitFor } from './session.mjs'
import { fieldWith, pause, save, tokenTexts } from './helpers.mjs'

after(closeBrowser)
const fresh = async (t) => { const session = await openSession(); t.after(() => session.close()); return session }
const ARTICLE = 'articles/egy-cikk/article.yaml'
const SECTION = 'articles/egy-cikk/01-abrak.yaml'

test('the sidebar lists each standalone kind with items as a group after the knowledge base, each item with its sections', async (t) => {
  const s = await fresh(t)
  await s.sidebar.locator('.tree-row', { hasText: 'Impresszum' }).waitFor()
  const groups = await s.sidebar.locator('.tree-row').allTextContents()
  const labels = groups.map((text) => text.replace(/\s+/g, ' ').trim())
  const at = (label) => labels.findIndex((text) => text.endsWith(label))
  assert.ok(at('Knowledge Base') < at('Articles') && at('Articles') < at('Pages'), labels.join(' | '))
  assert.ok(at('Egy cikk') > at('Articles') && at('Impresszum') > at('Pages'), labels.join(' | '))
  const { standalones } = await s.request('getContentTree', {})
  assert.deepEqual(standalones[0].children[0].children.map((section) => [section.type, section.label]), [['section', 'Ábrák']])
  assert.equal(labels.some((text) => text.endsWith('Newsletters')), false, 'a kind with no items has no group')
})

test('an article\'s panel shows its abstract, prologue and epilogue, and its references render with its section numbers', async (t) => {
  const s = await fresh(t)
  const page = await s.open('Egy cikk')
  assert.deepEqual(await page.locator('.chapter-section-label').allTextContents(), ['Abstract', 'Prologue', 'Epilogue'])
  assert.deepEqual(await tokenTexts(page), ['az [1. szakasz]'])
})

test('an article section\'s figure has no self-reference field, and its block menu has no embed', async (t) => {
  const s = await fresh(t)
  const page = await s.open('Ábrák')
  assert.deepEqual(await page.locator('.field-label').allTextContents(), ['Lead-in', 'Alt', 'Caption', 'Source', 'Size'])
  const slot = page.locator('.insertion-slot').last()
  await slot.hover()
  await slot.locator('.insertion-btn').click()
  const offered = await page.locator('.block-type-popup-item').allInnerTexts()
  assert.ok(offered.includes('Figure') && !offered.includes('Embed'), offered.join(', '))
  await page.keyboard.press('Escape')

  const chapter = await s.open('Prímek')
  assert.ok((await chapter.locator('.field-label').allTextContents()).includes('Self-reference'), 'a chapter\'s figure keeps it')
})

test('a [*] in an article figure\'s lead-in shows as an error, and the save is refused with the reason', async (t) => {
  const s = await fresh(t)
  const page = await s.open('Ábrák')
  const before = s.read(SECTION)
  const lead = await fieldWith(page, 'Az ábra egy kört mutat.')
  await lead.click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.insertText(' Lásd [*].')
  await pause(page)
  const tip = await lead.locator('.cm-yp-ref-self').getAttribute('data-tip')
  assert.match(tip, /numbers no figure on an article's page/)
  await page.keyboard.press('ControlOrMeta+s')
  await waitFor(() => page.locator('.msg').count())
  assert.match(await page.locator('.msg').innerText(), /a \[\*\], which a section of an article doesn't support/)
  assert.equal(s.read(SECTION), before)
})

test('an edit to an article is saved into its file, its metadata kept in place', async (t) => {
  const s = await fresh(t)
  const page = await s.open('Egy cikk')
  const before = s.read(ARTICLE)
  const abstract = await fieldWith(page, 'A cikk absztraktja.')
  await abstract.click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.insertText(' Kiegészítve.')
  await save(page)
  assert.equal(s.read(ARTICLE), before.replace('A cikk absztraktja.', 'A cikk absztraktja. Kiegészítve.'))
})
