// The term popup: what opening, confirming, deleting and closing it do to the
// field, and how its form edits a term's key, slug, display, variants and cases.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  EditorState, EditorSelection, history, undo, undoDepth, encodeTermToken, findTermTokens, termTokens,
  openTermPopup, termPopupField, confirmTermSpec, removeTermSpec, cancelTermSpec, termTokenAtCaret, selectedTermToken, termAtPopup,
  termForm, termFromForm, variantKeys, setVariantWord, setDefaultVariant, setSynonym, addVariant, removeVariant,
  addCase, setCase, removeCase, freeCaseKeys, termFormProblems, termFormWarnings, variantUses, variantRemovalBlock, termDeletionBlock, slugFollows,
} = require('../out/test/webview.js')

const CONGRUENCE = {
  id: 'c', name: 'congruence-of-integers', slug: 'egesz-szamok-kozotti-kongruencia', display: '[egész számok közötti kongruenciá]nak',
  default: 'egesz-szamok-kozotti-kongruencia',
  variants: {
    'egesz-szamok-kozotti-kongruencia': { canonical: 'egész számok közötti kongruencia', cases: { acc: { base: 'egész számok közötti kongruenciá', suffix: 't' } } },
    kongruencia: { canonical: 'kongruencia', synonym: true, cases: { acc: { base: 'kongruenciá', suffix: 't' }, ins: { base: 'kongruenciá', suffix: 'val' } } },
    fo: { canonical: 'kongruens' },
  },
}

const field = (doc, selection) => EditorState.create({ doc, selection, extensions: [history(), termTokens({ holdsTerms: true })] })
const apply = (state, spec) => state.update(spec).state
function run(state, command) {
  let next = state
  assert.ok(command({ state, dispatch: (tr) => { next = tr.state } }))
  return next
}

test('confirming the create popup puts the finished token at the caret as one step, and Escape changes nothing', () => {
  let state = field('Egy szám ', EditorSelection.cursor(9))
  state = apply(state, { effects: openTermPopup.of({ mode: 'create', from: 9, to: 9 }) })
  assert.equal(state.doc.toString(), 'Egy szám ', 'opening it inserts nothing')
  const cancelled = apply(state, cancelTermSpec())
  assert.equal(cancelled.doc.toString(), 'Egy szám ')
  assert.equal(cancelled.field(termPopupField), null)
  assert.equal(undoDepth(cancelled), 0)
  state = apply(state, confirmTermSpec(state, CONGRUENCE))
  assert.deepEqual(findTermTokens(state.doc.toString()).map((t) => t.term), [CONGRUENCE])
  assert.equal(state.selection.main.head, state.doc.length)
  assert.equal(state.field(termPopupField), null)
  state = run(state, undo)
  assert.equal(state.doc.toString(), 'Egy szám ')
})

test('an edit replaces the token, undo brings back the old term, and deleting the term removes its token', () => {
  const token = encodeTermToken(CONGRUENCE)
  const doc = `Az ${token} fogalma.`
  let state = apply(field(doc), { effects: openTermPopup.of({ mode: 'edit', from: 3, to: 3 + token.length }) })
  assert.deepEqual(termAtPopup(state), CONGRUENCE)
  const renamed = { ...CONGRUENCE, display: '[kongruenciá]nak' }
  state = apply(state, confirmTermSpec(state, renamed))
  assert.deepEqual(findTermTokens(state.doc.toString())[0].term, renamed)
  state = run(state, undo)
  assert.equal(state.doc.toString(), doc)
  state = apply(state, { effects: openTermPopup.of({ mode: 'edit', from: 3, to: 3 + token.length }) })
  state = apply(state, removeTermSpec(state))
  assert.equal(state.doc.toString(), 'Az  fogalma.')
})

test('the edit popup ends when its token goes, and F2 and Enter find the token at the caret and the selected one', () => {
  const token = encodeTermToken(CONGRUENCE)
  let state = apply(field(`Az ${token}.`), { effects: openTermPopup.of({ mode: 'edit', from: 3, to: 3 + token.length }) })
  state = apply(state, { changes: { from: 0, to: 3 + token.length, insert: '' } })
  assert.equal(state.field(termPopupField), null)
  const at = field(`Az ${token}.`, EditorSelection.cursor(3 + token.length))
  assert.deepEqual(termTokenAtCaret(at), { from: 3, to: 3 + token.length })
  assert.equal(termTokenAtCaret(field(`Az ${token}.`, EditorSelection.cursor(1))), null)
  assert.deepEqual(selectedTermToken(field(`Az ${token}.`, EditorSelection.range(3, 3 + token.length))), { from: 3, to: 3 + token.length })
  assert.equal(selectedTermToken(field(`Az ${token}.`, EditorSelection.range(0, 3 + token.length))), null)
})

test('the form reads a term back unchanged, keeps a key the file gave, and makes the others from the word', () => {
  const form = termForm(CONGRUENCE)
  assert.deepEqual(termFromForm(form), CONGRUENCE)
  assert.deepEqual(variantKeys(form), ['egesz-szamok-kozotti-kongruencia', 'kongruencia', 'fo'])
  const renamed = setVariantWord(form, form.rows[1].id, 'kongruenciák')
  assert.deepEqual(variantKeys(renamed), ['egesz-szamok-kozotti-kongruencia', 'kongruenciak', 'fo'])
  const hand = setVariantWord(form, form.rows[2].id, 'kongruensek')
  assert.equal(variantKeys(hand)[2], 'fo', 'a key that isn\'t its word\'s slug stays')
  const twin = addVariant(form)
  const same = setVariantWord(twin.form, twin.id, 'Kongruencia')
  assert.equal(variantKeys(same)[3], 'kongruencia-2', 'two words that make one key are numbered')
})

test('a new term starts with one empty default variant, and the slug follows the default word until the author changes it', () => {
  let form = termForm()
  assert.equal(form.rows.length, 1)
  assert.equal(form.defaultRow, form.rows[0].id)
  form = setVariantWord(form, form.rows[0].id, 'prím')
  assert.equal(form.slug, 'prim')
  form = setVariantWord(form, form.rows[0].id, 'prímszám')
  assert.equal(form.slug, 'primszam')
  form = { ...form, slug: 'sajat' }
  assert.equal(slugFollows(form), false)
  form = setVariantWord(form, form.rows[0].id, 'törzsszám')
  assert.equal(form.slug, 'sajat')
  const term = termFromForm({ ...form, name: 'prime' })
  assert.deepEqual([term.default, term.variants], ['torzsszam', { torzsszam: { canonical: 'törzsszám' } }])
})

test('the default variant can\'t be a synonym or be removed, and making another the default moves the slug while it follows', () => {
  let form = termForm(CONGRUENCE)
  const [first, second, third] = form.rows
  assert.equal(setSynonym(form, first.id, true), form)
  assert.equal(removeVariant(form, first.id), form)
  form = setDefaultVariant(form, second.id)
  assert.equal(form.slug, 'kongruencia')
  const term = termFromForm(form)
  assert.equal(term.default, 'kongruencia')
  assert.equal(term.variants.kongruencia.synonym, undefined)
  form = removeVariant(setSynonym(form, third.id, true), first.id)
  assert.deepEqual(Object.keys(termFromForm(form).variants), ['kongruencia', 'fo'])
  assert.equal(termFromForm(form).variants.fo.synonym, true)
})

test('cases are added from the locale\'s keys with the word as their base, edited and removed', () => {
  let form = termForm(CONGRUENCE)
  const row = form.rows[2]
  assert.deepEqual(freeCaseKeys(form.rows[1], ['acc', 'ins', 'pl']), ['pl'])
  form = addCase(form, row.id, 'pl')
  form = setCase(form, row.id, form.rows[2].cases[0].id, { suffix: 'ek' })
  assert.deepEqual(termFromForm(form).variants.fo.cases, { pl: { base: 'kongruens', suffix: 'ek' } })
  form = removeCase(form, row.id, form.rows[2].cases[0].id)
  assert.deepEqual(termFromForm(form).variants.fo, { canonical: 'kongruens' })
})

test('the form says what keeps it from being confirmed', () => {
  const context = { otherNames: new Set(['prime']), cases: ['acc', 'ins'] }
  let form = termForm()
  assert.match(termFormProblems(form, context)[0], /key/)
  form = { ...form, name: 'Prime' }
  assert.match(termFormProblems(form, context)[0], /lower-case/)
  form = { ...form, name: 'prime' }
  assert.match(termFormProblems(form, context)[0], /Another term/)
  form = { ...form, name: 'prime-number' }
  assert.match(termFormProblems(form, context)[0], /default variant has no word/)
  form = setVariantWord(form, form.rows[0].id, 'prím')
  assert.deepEqual(termFormProblems(form, context), [])
  const twin = addVariant(form)
  form = setVariantWord(twin.form, twin.id, 'prím')
  assert.match(termFormProblems(form, context)[0], /same word/)
  form = setVariantWord(form, twin.id, 'prímszám')
  form = addCase(form, twin.id, 'pl')
  assert.match(termFormProblems(form, context)[0], /declares no case pl/)
  assert.deepEqual(termFormProblems(form, { ...context, cases: [] }), [], 'case keys aren\'t checked when the registry couldn\'t be read')
  form = setCase(form, twin.id, form.rows[1].cases[0].id, { key: 'acc', base: ' ' })
  assert.match(termFormProblems(form, context)[0], /no base/)
})

test('a variant references use can\'t be removed, nor a term another file references, and the counts say why', () => {
  const form = termForm(CONGRUENCE)
  const counts = { total: 4, otherFiles: 3, variants: { kongruencia: 2, 'egesz-szamok-kozotti-kongruencia': 2 } }
  assert.equal(variantUses(form.rows[1], counts), 2)
  assert.match(variantRemovalBlock(form, form.rows[1], counts), /^2 references use this variant/)
  assert.match(variantRemovalBlock(form, form.rows[0], counts), /default variant/)
  assert.equal(variantRemovalBlock(form, form.rows[2], counts), undefined)
  const added = addVariant(form)
  assert.equal(variantUses(added.form.rows[3], counts), 0, 'a new variant has no references')
  assert.match(termDeletionBlock(counts), /^3 references in other files/)
  assert.equal(termDeletionBlock({ total: 2, otherFiles: 0, variants: {} }), undefined, 'references from its own file don\'t block it')
  assert.equal(termDeletionBlock(undefined), undefined)
})

test('the form warns when a confirm would break references: a renamed key, or a used variant whose key changes', () => {
  const counts = { total: 4, otherFiles: 3, variants: { kongruencia: 2 } }
  let form = termForm(CONGRUENCE)
  assert.deepEqual(termFormWarnings(form, CONGRUENCE.name, counts), [])
  form = setVariantWord({ ...form, name: 'congruence' }, form.rows[1].id, 'kongruenciák')
  const warnings = termFormWarnings(form, CONGRUENCE.name, counts)
  assert.match(warnings[0], /^4 references name the key congruence-of-integers/)
  assert.match(warnings[1], /^2 references name the variant kongruencia, whose key becomes kongruenciak/)
  assert.deepEqual(termFormWarnings(form, undefined, undefined), [])
})
