// A term lives in its token while it is edited: loading turns each [[term-key]]
// and its `terms` entry into one, a save writes the map from the tokens the text
// holds, and what the text does to a token (delete, undo, paste) it does to the term.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  EditorState, EditorSelection, EditorView, history, undo, redo, deleteCharBackward, deleteCharForward,
  encodeTermToken, decodeTermPayload, findTermTokens, termPlainText, displayParts,
  holdTerms, releaseTerms, draftTerms, TermTokenError,
  termTokens, termTokenText, pastedTermText,
} = require('../out/test/webview.js')

const PRIME = {
  id: 'prime-id', name: 'prime', slug: 'prim', display: '[prím]', default: 'prim',
  variants: { prim: { canonical: 'prím', cases: { acc: { base: 'prím', suffix: 'et' } } }, primszam: { canonical: 'prímszám', synonym: true } },
}
const PSEUDO = {
  id: 'pseudo-id', name: 'pseudoprime', slug: 'alprim', display: '[univerzális álprím]nek vagy [Carmichael-szám]nak', default: 'alprim',
  variants: { alprim: { canonical: 'univerzális álprím' } },
}
const ORPHAN = { id: 'orphan-id', name: 'orphan', slug: '', display: '', default: 'arva', variants: { arva: { canonical: 'árva' } } }

const definition = (body, terms) => ({ id: 'd', name: 'd', type: 'definition', namespacePath: '', locale: 'hu', selectedId: null, terms, body })
const narrative = (content, id = 'b1') => ({ id, blockType: 'narrative', content })

test('a token holds the whole term and reads back as it, and stays a [[...]] marker of the inline grammar', () => {
  const token = encodeTermToken(PRIME)
  assert.match(token, /^\[\[TERM[0-9A-F]+\]\]$/)
  assert.match(token, /^\[\[[a-zA-Z][a-zA-Z0-9-]*\]\]$/, 'the site reads it as a term marker, as it read [[prime]]')
  const [found] = findTermTokens(`Egy szám ${token}, ha`)
  assert.deepEqual(found.term, PRIME)
  assert.equal(found.from, 9)
  assert.equal(decodeTermPayload('ZZ'), undefined)
  assert.equal(findTermTokens('[[TERM0]]')[0].term, undefined, 'a damaged payload is a token with no term')
})

test('a term reads as its display without brackets, or its word while it has none', () => {
  assert.deepEqual(displayParts(PSEUDO.display), [
    { text: 'univerzális álprím', marked: true }, { text: 'nek vagy ', marked: false },
    { text: 'Carmichael-szám', marked: true }, { text: 'nak', marked: false },
  ])
  assert.equal(termPlainText(PSEUDO), 'univerzális álprímnek vagy Carmichael-számnak')
  assert.deepEqual(displayParts('gyűrűaxiómák'), [{ text: 'gyűrűaxiómák', marked: true }], 'a display with no brackets is marked whole, as on the site')
  assert.deepEqual(displayParts('a [] b'), [{ text: 'a [] b', marked: true }], 'an empty bracket marks nothing, as on the site')
  assert.equal(termPlainText({ ...PRIME, display: '' }), 'prím')
})

test('loading puts each term into its marker, keeps a term the text doesn\'t insert, and leaves math and second markers alone', () => {
  const loaded = definition([
    narrative('Egy szám [[prime]], és $\\mathbb{Z}[[x]]$.'),
    { id: 'b2', blockType: 'unordered-list', leadIn: 'Lásd [[pseudoprime]]:', items: ['[[prime]] megint', '[[missing]]'] },
    { id: 'b3', blockType: 'formula', content: 'R[[x]]', leadIn: '' },
    { id: 'b4', blockType: 'details', title: 'A [[orphan]]', blocks: [] },
  ], [PRIME, PSEUDO, ORPHAN])
  const held = holdTerms(loaded)
  assert.equal(held.body[0].content, `Egy szám ${encodeTermToken(PRIME)}, és $\\mathbb{Z}[[x]]$.`)
  assert.equal(held.body[1].leadIn, `Lásd ${encodeTermToken(PSEUDO)}:`)
  assert.equal(held.body[1].items[0], '[[prime]] megint', 'a key is inserted once, so a second marker stays as written')
  const [missing] = findTermTokens(held.body[1].items[1])
  assert.deepEqual({ ...missing.term, id: '' }, { id: '', name: 'missing', slug: '', display: '', default: '', variants: {} })
  assert.equal(held.body[2].content, 'R[[x]]', 'a formula\'s content holds no terms')
  assert.equal(held.body[3].title, `A ${encodeTermToken(ORPHAN)}`, 'a details title is a text field too')
  const left = { id: 'left-id', name: 'left', slug: '', display: '', default: 'x', variants: { x: { canonical: 'x' } } }
  assert.deepEqual(holdTerms(definition([narrative('Nincs.')], [left])).terms, [left], 'a term the text doesn\'t insert stays in terms')
  assert.deepEqual(draftTerms(held).map((term) => term.name), ['prime', 'pseudoprime', 'missing', 'orphan'])
})

test('saving writes the markers back and the map from the tokens, in reading order, then the terms no token holds', () => {
  const loaded = definition([
    narrative('Lásd [[pseudoprime]].'),
    { id: 'b2', blockType: 'subsection', title: 'Al', blocks: [narrative('Egy [[prime]].', 'b3')] },
  ], [PRIME, PSEUDO, ORPHAN])
  const released = releaseTerms(holdTerms(loaded))
  assert.deepEqual(released.body, loaded.body)
  assert.deepEqual(released.terms, [PSEUDO, PRIME, ORPHAN])
})

test('a term whose token is deleted, alone or with its block, is gone from the saved map', () => {
  const held = holdTerms(definition([narrative('Egy [[prime]].'), narrative('Lásd [[pseudoprime]].', 'b2')], [PRIME, PSEUDO]))
  const edited = { ...held, body: [{ ...held.body[0], content: 'Egy .' }] }
  assert.deepEqual(releaseTerms(edited).terms, [])
})

test('a save refuses two tokens of one key and a damaged one, and writes a token outside a term-bearing file as its words', () => {
  const token = encodeTermToken(PRIME)
  assert.throws(() => releaseTerms(definition([narrative(`${token} és ${token}`)], [])), (err) => err instanceof TermTokenError && /inserted twice/.test(err.message))
  assert.throws(() => releaseTerms(definition([narrative('[[TERM0]]')], [])), /damaged/)
  const section = { id: 's', name: 's', type: 'section', selectedId: null, body: [narrative(`Egy ${encodeTermToken(PSEUDO)}.`)] }
  assert.equal(releaseTerms(section).body[0].content, 'Egy univerzális álprímnek vagy Carmichael-számnak.')
})

function field(doc, { selection, names = [], holdsTerms = true, ownIds = ['prime-id', 'pseudo-id'] } = {}) {
  return EditorState.create({
    doc, selection,
    extensions: [history(), termTokens({ holdsTerms, fileTermNames: () => names, ownTermIds: () => new Set(ownIds) })],
  })
}
const apply = (state, spec) => state.update(spec).state
function run(state, command) {
  let next = state
  assert.ok(command({ state, dispatch: (tr) => { next = tr.state } }))
  return next
}
const terms = (state) => findTermTokens(state.doc.toString()).map((token) => token.term)

function shown(state) {
  const views = []
  for (const source of state.facet(EditorView.decorations)) {
    if (typeof source === 'function') continue
    source.between(0, state.doc.length, (_from, _to, decoration) => { views.push(termTokenText(decoration.spec.widget.view)) })
  }
  return views
}

test('a token shows its display, each bold-italic part in brackets, and its word while it has no display', () => {
  const state = field(`${encodeTermToken(PSEUDO)} és ${encodeTermToken({ ...PRIME, display: '' })}`)
  assert.deepEqual(shown(state), ['[univerzális álprím]nek vagy [Carmichael-szám]nak', '[prím]'])
})

test('Backspace and Delete remove a token whole, and undo brings the term back with its variants', () => {
  const token = encodeTermToken(PRIME)
  let state = field(`Egy ${token}.`, { selection: EditorSelection.cursor(4 + token.length) })
  state = run(state, deleteCharBackward)
  assert.equal(state.doc.toString(), 'Egy .')
  state = run(state, undo)
  assert.deepEqual(terms(state), [PRIME])
  state = run(state, redo)
  assert.deepEqual(terms(state), [])
  state = run(state, undo)
  state = apply(state, { selection: EditorSelection.cursor(4) })
  state = run(state, deleteCharForward)
  assert.equal(state.doc.toString(), 'Egy .')
})

test('no selection starts or ends inside a token, and nothing is typed into one', () => {
  const token = encodeTermToken(PRIME)
  let state = field(`Egy ${token} szám`)
  state = apply(state, { selection: EditorSelection.cursor(8) })
  assert.equal(state.selection.main.head, 4 + token.length, 'a caret moved into it from before goes after it')
  state = apply(state, { selection: EditorSelection.range(0, 8) })
  assert.deepEqual([state.selection.main.from, state.selection.main.to], [0, 4 + token.length])
  state = apply(state, { changes: { from: 10, insert: 'X' } })
  assert.equal(state.doc.toString(), `Egy ${token}X szám`)
  state = apply(state, { changes: { from: 6, to: 4 + token.length + 2, insert: '' } })
  assert.equal(state.doc.toString(), 'Egy szám', 'a deletion that ends past it takes it whole')
})

test('a pasted token whose key the file has becomes its words, and one from another file gets an id of its own', () => {
  const prime = encodeTermToken(PRIME)
  const foreign = encodeTermToken({ ...PSEUDO, id: 'elsewhere' })
  let state = field(`Egy ${prime}.`, { selection: EditorSelection.cursor(0) })
  state = apply(state, { changes: { from: 0, insert: `${prime} ${foreign} ` }, userEvent: 'input.paste' })
  const [pastedPseudo, kept] = terms(state)
  assert.ok(state.doc.toString().startsWith('prím '), 'the copy of a key the field already has is its words')
  assert.equal(kept.id, 'prime-id')
  assert.equal(pastedPseudo.name, 'pseudoprime')
  assert.notEqual(pastedPseudo.id, 'elsewhere')
  assert.deepEqual(pastedPseudo.variants, PSEUDO.variants)
  assert.equal(state.selection.main.head, state.doc.toString().indexOf(prime) - 4, 'the caret is after the pasted text')

  const other = apply(field('Itt: ', { names: ['prime'] }), { changes: { from: 5, insert: prime }, userEvent: 'input.paste' })
  assert.equal(other.doc.toString(), 'Itt: prím', 'a key another field of the file has')
  const section = apply(field('', { holdsTerms: false }), { changes: { from: 0, insert: prime }, userEvent: 'input.paste' })
  assert.equal(section.doc.toString(), 'prím', 'a field that can hold no term')
  const moved = apply(field(''), { changes: { from: 0, insert: prime }, userEvent: 'input.paste' })
  assert.deepEqual(terms(moved), [PRIME], 'a cut token pasted back in its file keeps its term and id')
})

test('pasted text with two copies of a new key keeps the first as the term', () => {
  const token = encodeTermToken(PSEUDO)
  const taken = new Set()
  const text = pastedTermText(`${token} ${token}`, taken, true, new Set(['pseudo-id']))
  assert.equal(text, `${token} univerzális álprímnek vagy Carmichael-számnak`)
  assert.deepEqual([...taken], ['pseudoprime'])
})
