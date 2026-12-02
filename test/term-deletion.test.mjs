// A term other files reference can't lose its token: every way the author could
// remove it is refused whole, the token flashes and a tooltip says why. A term
// only its own file references, or none does, deletes as before.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  EditorState, EditorSelection, EditorView, history, undo, redo, undoDepth, deleteCharBackward, deleteCharForward,
  encodeTermToken, findTermTokens, termTokens, termsIn, confirmTermSpec, openTermPopup,
  blockedDeletionField, clearBlockedDeletion, removedReferencedTerms, referencedTermsMessage, guardHistoryCommand,
} = require('../out/test/webview.js')

const PRIME = { id: 'prime-id', name: 'prime', slug: 'prim', display: '[prím]', default: 'prim', variants: { prim: { canonical: 'prím' } } }
const PSEUDO = { id: 'pseudo-id', name: 'pseudoprime', slug: 'alprim', display: '[álprím]', default: 'alprim', variants: { alprim: { canonical: 'álprím' } } }
const LOCAL = { id: 'local-id', name: 'local', slug: 'helyi', display: '[helyi]', default: 'helyi', variants: { helyi: { canonical: 'helyi' } } }
const COUNTS = {
  'prime-id': { total: 3, otherFiles: 3, variants: { prim: 3 }, fromOtherFiles: [{ file: 'a.yaml', references: 2 }, { file: 'b.yaml', references: 1 }] },
  'pseudo-id': { total: 1, otherFiles: 1, variants: { alprim: 1 }, fromOtherFiles: [{ file: 'a.yaml', references: 1 }] },
}
const referencedElsewhere = (id) => COUNTS[id]

const prime = encodeTermToken(PRIME)
const pseudo = encodeTermToken(PSEUDO)
const local = encodeTermToken(LOCAL)

function field(doc, selection, shown = []) {
  return EditorState.create({
    doc, selection,
    extensions: [history(), termTokens({
      holdsTerms: true, ownTermIds: () => new Set(['prime-id', 'pseudo-id', 'local-id']),
      guard: { referencedElsewhere, showReferences: (...args) => shown.push(args) },
    })],
  })
}
const apply = (state, spec) => state.update(spec).state
function run(state, command) {
  let next = state
  assert.ok(command({ state, dispatch: (tr) => { next = tr.state } }))
  return next
}
const ids = (state) => findTermTokens(state.doc.toString()).map((token) => token.term.id)
const blocked = (state) => state.field(blockedDeletionField)

function flashed(state) {
  const out = []
  for (const source of state.facet(EditorView.decorations)) {
    if (typeof source === 'function') continue
    source.between(0, state.doc.length, (from, _to, decoration) => { if (decoration.spec.widget?.marks?.blocked) out.push(from) })
  }
  return out
}

test('Backspace and Delete next to a term other files reference are refused, with the counts at the token', () => {
  const doc = `Egy ${prime}.`
  let state = field(doc, EditorSelection.cursor(4 + prime.length))
  state = run(state, deleteCharBackward)
  assert.equal(state.doc.toString(), doc)
  assert.deepEqual(blocked(state), {
    tokens: [{ from: 4, to: 4 + prime.length }],
    lines: ['"prím" is referenced 3 times from 2 other files.'],
    advice: 'Remove or retarget those references before you delete the term.',
  })
  assert.deepEqual(flashed(state), [4], 'the token that blocked the edit flashes')
  state = apply(state, { selection: EditorSelection.cursor(4) })
  assert.equal(blocked(state), null, 'the next move closes the tooltip')
  state = run(state, deleteCharForward)
  assert.equal(state.doc.toString(), doc)
  assert.ok(blocked(state))
})

test('deleting, typing over or cutting a selection that holds the term is refused whole, not in part', () => {
  const doc = `Egy ${prime} és ${local}.`
  const all = EditorSelection.range(0, doc.length - 1)
  for (const userEvent of ['delete.selection', 'input.type', 'delete.cut', 'input.paste']) {
    const state = apply(field(doc, all), { changes: { from: 0, to: doc.length - 1, insert: userEvent === 'input.type' ? 'x' : '' }, userEvent })
    assert.equal(state.doc.toString(), doc, userEvent)
    assert.deepEqual(blocked(state).tokens, [{ from: 4, to: 4 + prime.length }], `${userEvent}: only the referenced term blocks`)
  }
  const partial = apply(field(doc), { changes: { from: 6, to: 4 + prime.length + 3, insert: '' }, userEvent: 'delete.selection' })
  assert.equal(partial.doc.toString(), doc, 'a change that starts inside the token is refused too')
})

test('a selection with two referenced terms names both', () => {
  const doc = `${prime} és ${pseudo}`
  const state = apply(field(doc), { changes: { from: 0, to: doc.length, insert: '' }, userEvent: 'delete.selection' })
  assert.deepEqual(blocked(state).lines, ['"prím" is referenced 3 times from 2 other files.', '"álprím" is referenced 1 time from 1 other file.'])
  assert.equal(blocked(state).advice, 'Remove or retarget those references before you delete the terms.')
  assert.deepEqual(flashed(state), [0, prime.length + 4])
})

test('a term no other file references deletes and undoes as before, and an undo of a new term is unaffected', () => {
  let state = field(`Egy ${local}.`, EditorSelection.cursor(4 + local.length))
  state = run(state, deleteCharBackward)
  assert.equal(state.doc.toString(), 'Egy .')
  state = run(state, undo)
  assert.deepEqual(ids(state), ['local-id'])

  state = field('Egy .', EditorSelection.cursor(4))
  state = apply(state, { effects: openTermPopup.of({ mode: 'create', from: 4, to: 4 }) })
  state = apply(state, confirmTermSpec(state, { ...LOCAL, id: 'new-id' }))
  assert.deepEqual(ids(state), ['new-id'])
  state = run(state, undo)
  assert.equal(state.doc.toString(), 'Egy .')
  assert.equal(blocked(state), null)
})

test('an undo or redo that would remove a referenced term is refused, and the history keeps the step', () => {
  const guardedUndo = guardHistoryCommand(undo, referencedElsewhere)
  const guardedRedo = guardHistoryCommand(redo, referencedElsewhere)
  let state = field('Egy ', EditorSelection.cursor(4))
  state = apply(state, { changes: { from: 4, insert: prime }, userEvent: 'input.paste' })
  assert.deepEqual(ids(state), ['prime-id'], 'a token pasted back into its file keeps its term')
  state = run(state, guardedUndo)
  assert.equal(state.doc.toString(), `Egy ${prime}`)
  assert.ok(blocked(state))
  assert.equal(undoDepth(state), 1)

  state = field(`Egy ${prime}`)
  state = apply(state, { changes: { from: 0, to: 4, insert: '' }, userEvent: 'delete.selection' })
  state = run(state, guardedUndo)
  assert.equal(state.doc.toString(), `Egy ${prime}`, 'an undo that keeps the token is allowed')
  state = run(state, guardedRedo)
  assert.equal(state.doc.toString(), prime)
  assert.equal(blocked(state), null)
})

test('the popup\'s edit, a move of the token and the panel setting the text keep or skip the check', () => {
  const doc = `Egy ${prime}.`
  let state = field(doc)
  state = apply(state, { effects: openTermPopup.of({ mode: 'edit', from: 4, to: 4 + prime.length }) })
  state = apply(state, confirmTermSpec(state, { ...PRIME, display: '[prímet]' }))
  assert.deepEqual(ids(state), ['prime-id'], 'the edited term keeps its id, so it is kept')
  assert.equal(blocked(state), null)

  const moved = apply(field(doc), {
    changes: [{ from: 0, insert: prime }, { from: 4, to: 4 + prime.length, insert: '' }], userEvent: 'move.drop',
  })
  assert.equal(moved.doc.toString(), `${prime}Egy .`)

  const set = apply(field(doc), { changes: { from: 0, to: doc.length, insert: 'Más.' } })
  assert.equal(set.doc.toString(), 'Más.', 'a change with no user event is the editor\'s own')
})

test('the tooltip closes with its own effect, and the token stops flashing', () => {
  let state = run(field(`Egy ${prime}`, EditorSelection.cursor(4 + prime.length)), deleteCharBackward)
  assert.ok(blocked(state))
  state = apply(state, { effects: clearBlockedDeletion.of(null) })
  assert.equal(blocked(state), null)
  assert.deepEqual(flashed(state), [])
})

test('the tokens a change removes are found by term, and a block\'s terms are found in every field', () => {
  assert.deepEqual(removedReferencedTerms(`${prime} ${local}`, local, referencedElsewhere).map((t) => t.term.id), ['prime-id'])
  assert.deepEqual(removedReferencedTerms(`${prime} ${local}`, `x ${prime}`, referencedElsewhere), [])
  const details = {
    id: 'd', blockType: 'details', title: `A ${pseudo}`,
    blocks: [{ id: 'n', blockType: 'narrative', content: `Egy ${prime}.` }, { id: 'l', blockType: 'unordered-list', items: [local] }],
  }
  assert.deepEqual(termsIn(details).map((term) => term.id), ['pseudo-id', 'prime-id', 'local-id'])
  assert.equal(referencedTermsMessage([{ word: 'prím', references: 3, files: 2 }]),
    '"prím" is referenced 3 times from 2 other files. Remove or retarget those references before you delete the term.')
})
