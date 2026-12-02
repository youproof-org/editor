// The claim noun dropdown in the entity header: it writes and removes
// `claim-label`, and a claim reference in another open panel follows it.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import yaml from 'js-yaml'
import { closeBrowser, FIXTURE, openSession, waitFor } from './session.mjs'
import { save, tokenTexts } from './helpers.mjs'

after(closeBrowser)

const PRIM = 'knowledge-base/alap/definitions/prim.yaml'
const TETELEK = 'books/konyv/01-resz/01-egy/02-tetelek.yaml'
const TEMPLATES = 'display-templates/display-templates.hu.yaml'

function contentWithClaimReference() {
  const dir = mkdtempSync(path.join(tmpdir(), 'yp-ui-claim-'))
  cpSync(FIXTURE, dir, { recursive: true })
  const edit = (rel, change) => writeFileSync(path.join(dir, rel), change(readFileSync(path.join(dir, rel), 'utf8')))
  edit(TEMPLATES, (text) => `${text}\nclaim-noun:\n  targets: [claim]\n  template: '[{target.index} {target.label.canonical}]'\n`)
  edit(TETELEK, (text) => text
    .replace('  - { display: the-index-label-ine, target: definitions.oszto }\n',
      '  - { display: the-index-label-ine, target: definitions.oszto }\n  - { display: claim-noun, target: definitions.prim.claims.elso }\n')
    .replace('amely [1] áll.', 'amely [1] áll, és [2].'))
  return dir
}

test('the claim noun dropdown writes claim-label, removes it for the default, and a claim reference and its popup\'s previews follow it', async (t) => {
  const content = contentWithClaimReference()
  const s = await openSession({ content })
  t.after(async () => { await s.close(); rmSync(content, { recursive: true, force: true }) })

  const before = s.read(PRIM)
  const tetelek = await s.open('Tételek', { permanent: true })
  assert.equal((await tokenTexts(tetelek))[2], '[1. állítás]')

  const prim = await s.open('Prím', { permanent: true })
  const picker = prim.locator('.claim-label-picker')
  assert.equal(await picker.inputValue(), 'statement')
  assert.equal(await picker.locator('option:checked').innerText(), 'állítás (statement), default')

  await picker.selectOption('ring-axiom')
  assert.equal(await picker.locator('option:checked').innerText(), 'gyűrűaxióma (ring-axiom)')
  await save(prim)
  const keys = Object.keys(yaml.load(s.read(PRIM)))
  assert.equal(keys[keys.indexOf('title') + 1], 'claim-label')
  assert.match(s.read(PRIM), /^claim-label: ring-axiom$/m)
  await waitFor(async () => (await tokenTexts(tetelek))[2] === '[1. gyűrűaxióma]')
  await tetelek.locator('.cm-yp-ref', { hasText: 'gyűrűaxióma' }).click()
  const preview = tetelek.locator('.ref-popup-list .ref-popup-row', { has: tetelek.locator('.ref-popup-name', { hasText: /^claim-noun$/ }) })
  await waitFor(async () => /\[1\. gyűrűaxióma\]/.test(await preview.innerText()))
  await tetelek.keyboard.press('Escape')

  await picker.selectOption('statement')
  await save(prim)
  assert.doesNotMatch(s.read(PRIM), /claim-label/)
  await waitFor(async () => (await tokenTexts(tetelek))[2] === '[1. állítás]')
  assert.deepEqual(yaml.load(s.read(PRIM)), yaml.load(before), 'the default writes the data back as it was')
})

test('the claim noun dropdown is not on an entity without claims, appears when a claim block is added, and shows an unknown value', async (t) => {
  const s = await openSession()
  t.after(() => s.close())

  const page = await s.open('Osztó')
  assert.equal(await page.locator('.claim-label-picker').count(), 0)

  s.write(PRIM, s.read(PRIM).replace('title: Prím\n', 'title: Prím\nclaim-label: no-such-noun\n'))
  await s.request('reloadModel', {})
  const prim = await s.open('Prím')
  const picker = prim.locator('.claim-label-picker')
  assert.equal(await picker.inputValue(), 'no-such-noun')
  assert.match(await picker.getAttribute('class'), /field-input--invalid/)
  assert.match((await prim.locator('.field-hint').allInnerTexts()).join('\n'), /no-such-noun is not a claim label in hu\. The site build rejects it\./)

  const theorem = await s.open('A számelmélet alaptétele')
  assert.equal(await theorem.locator('.claim-label-picker').count(), 0)
  const slot = theorem.locator('.insertion-slot').last()
  await slot.hover()
  await slot.locator('.insertion-btn').click()
  await theorem.getByRole('button', { name: 'Claim', exact: true }).click()
  await waitFor(async () => (await theorem.locator('.claim-label-picker').count()) === 1)
})
