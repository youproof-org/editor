// A term other files reference can't be removed from its file: the counts the
// panel checks a deletion against follow every save, and the save refuses a file
// that leaves such a term out. "Add this form" for a term of another file goes
// through the host, which holds it until the owner's panel is ready.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Module from 'node:module'

const realLoad = Module._load
Module._load = function (request, ...rest) {
  if (request === 'vscode') return {}
  return realLoad.call(this, request, ...rest)
}

const { loadContent, registerHandlers, countTermReferences, encodeReferenceToken, TermFormRequests } = await import('../out/test/host.js')

const DEF = path.join('knowledge-base', 'proba', 'definitions', 'kongruencia.yaml')
const THEOREM = path.join('knowledge-base', 'proba', 'theorems', 'tetel.yaml')
const TARGET = 'definitions.kongruencia.terms.congruence'
const TERMS = 'terms:\n  congruence:\n    slug: kongruencia\n    display: \'[kongruencia]\'\n    default: kongruencia\n    variants:\n      kongruencia:\n        canonical: kongruencia\n'

function fixture({ theoremReferences = 0 } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'yp-referenced-terms-'))
  const write = (rel, text) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    writeFileSync(path.join(root, rel), text)
  }
  write('knowledge-base/proba/namespace.yaml', 'type: namespace\nname: proba\nlocale: hu\ntitle: Próba\n')
  write(DEF, `type: definition\nname: kongruencia\nslug: kongruencia\nlocale: hu\ntitle: Kongruencia\n${TERMS}body:\n  - type: narrative\n    content: Az [[congruence]] fogalma.\n`)
  const items = Array.from({ length: theoremReferences }, () => `  - { text: '[kongruencia]', target: ${TARGET} }\n`).join('')
  const marks = Array.from({ length: theoremReferences }, (_, i) => ` [${i}]`).join('')
  write(THEOREM, `type: theorem\nname: tetel\nslug: tetel\nlocale: hu\n${items ? `references:\n${items}` : ''}body:\n  - type: narrative\n    content: Tétel${marks}.\n`)
  const content = loadContent(root, 'hu')
  const idOf = (rel) => [...content.idToFilePath].find(([, file]) => path.relative(root, file) === rel)[0]
  return { root, content, def: idOf(DEF), theorem: idOf(THEOREM) }
}

function handlers(content, { calls = [], termForms = new TermFormRequests(() => {}) } = {}) {
  const requests = new Map()
  registerHandlers({
    server: { onRequest: (method, handler) => requests.set(method, handler), notify: () => {} },
    getContent: () => content,
    getServices: () => ({ labelRegistry: null }),
    getSelectedId: () => null,
    setSelectedId: () => {},
    getDisplayTemplates: () => undefined,
    panelManager: {
      setDirty: () => {},
      open: (id) => { calls.push(`open ${id}`) },
      promote: async (id) => { calls.push(`promote ${id}`) },
    },
    contentChanged: () => {},
    termForms,
  })
  return (method, params) => requests.get(method)(params)
}

const read = (root, rel) => readFileSync(path.join(root, rel), 'utf8')

test('the counts follow a save of another file that adds or removes a reference to the term', async () => {
  const { root, content, def, theorem } = fixture()
  const request = handlers(content)
  const termId = content.idToObject.get(def).terms[0].id
  const relative = (file) => path.relative(root, file)
  assert.equal(countTermReferences(content, def, relative)[termId].otherFiles, 0)

  const { contentObject } = await request('getContentObject', { id: theorem })
  const token = encodeReferenceToken({ text: '[kongruencia]', target: TARGET })
  const body = structuredClone(contentObject.body)
  body[0].content = `Tétel ${token} és ${token}.`
  await request('saveContentObject', { id: theorem, entityType: 'theorem', body, terms: [] })
  assert.deepEqual(countTermReferences(content, def, relative)[termId], {
    total: 2, otherFiles: 2, variants: { kongruencia: 2 }, fromOtherFiles: [{ file: THEOREM, references: 2 }],
  })

  body[0].content = 'Tétel.'
  await request('saveContentObject', { id: theorem, entityType: 'theorem', body, terms: [] })
  assert.equal(countTermReferences(content, def, relative)[termId].otherFiles, 0)
})

test('a save that leaves out a term other files reference is refused with the counts, and nothing is touched', async () => {
  const { root, content, def } = fixture({ theoremReferences: 3 })
  const request = handlers(content)
  const before = read(root, DEF)
  const { contentObject } = await request('getContentObject', { id: def })
  const body = structuredClone(contentObject.body)
  body[0].content = 'Az fogalma.'
  await assert.rejects(request('saveContentObject', { id: def, entityType: 'definition', body, terms: [] }), {
    message: '"kongruencia" is referenced 3 times from 1 other file. Remove or retarget those references before you delete the term.',
  })
  assert.equal(read(root, DEF), before)
  assert.equal(content.idToObject.get(def).terms.length, 1, 'the model keeps the term')
  assert.equal(content.idToObject.get(def).body[0].content.includes('[[congruence]]'), true, 'and the text')
})

test('a term kept under its id or its key saves, and one no other file references deletes freely', async () => {
  const referenced = fixture({ theoremReferences: 1 })
  let request = handlers(referenced.content)
  let { contentObject } = await request('getContentObject', { id: referenced.def })
  const [term] = contentObject.terms
  await request('saveContentObject', { id: referenced.def, entityType: 'definition', body: contentObject.body, terms: [{ ...term, id: 'new-id' }] })
  await request('saveContentObject', { id: referenced.def, entityType: 'definition', body: contentObject.body, terms: [{ ...term, id: 'new-id', display: '[kongruenciá]t' }] })

  const unreferenced = fixture()
  request = handlers(unreferenced.content);
  ({ contentObject } = await request('getContentObject', { id: unreferenced.def }))
  const body = structuredClone(contentObject.body)
  body[0].content = 'Fogalom.'
  await request('saveContentObject', { id: unreferenced.def, entityType: 'definition', body, terms: [] })
  assert.ok(!read(unreferenced.root, DEF).includes('terms:'))
})

test('a held form is delivered once, when its panel is ready, and at once to a panel that already is', () => {
  const delivered = []
  const forms = new TermFormRequests((owner, request) => delivered.push([owner, request.caseKey]))
  const form = (caseKey, ownerId = 'owner') => ({ termId: 't', termPath: 'p', ownerId, variant: 'v', caseKey })
  forms.request(form('acc'))
  assert.deepEqual(delivered, [], 'held while the panel loads')
  assert.equal(forms.panelReady('owner').caseKey, 'acc')
  assert.equal(forms.panelReady('owner'), null, 'taken once')
  forms.request(form('dat'))
  assert.deepEqual(delivered, [['owner', 'dat']], 'a ready panel gets it at once')
  assert.equal(forms.panelReady('owner'), null)
})

test('a held form is dropped when its panel closes first, and a panel holds the latest one', () => {
  const delivered = []
  const forms = new TermFormRequests((owner, request) => delivered.push([owner, request.caseKey]))
  const form = (caseKey) => ({ termId: 't', termPath: 'p', ownerId: 'owner', variant: 'v', caseKey })
  forms.request(form('acc'))
  forms.panelClosed('owner')
  assert.equal(forms.panelReady('owner'), null)
  forms.panelClosed('owner')
  forms.request(form('acc'))
  forms.request(form('dat'))
  assert.equal(forms.panelReady('owner').caseKey, 'dat')
  forms.panelClosed('owner')
  forms.request(form('ins'))
  assert.deepEqual(delivered, [], 'a closed panel is no longer ready')
})

test('requestTermForm opens the owner\'s panel beside the asking one and hands the form over when it is ready', async () => {
  const { content, def, theorem } = fixture()
  const calls = []
  const request = handlers(content, { calls })
  const form = { termId: 't', termPath: TARGET, ownerId: def, variant: 'kongruencia', caseKey: 'acc' }
  await request('requestTermForm', { ...form, openedFrom: theorem })
  assert.deepEqual(calls, [`promote ${theorem}`, `open ${def}`])
  assert.deepEqual(await request('panelReady', { id: def }), { termForm: form })
  assert.deepEqual(await request('panelReady', { id: def }), { termForm: null })
  await assert.rejects(request('requestTermForm', { ...form, ownerId: 'missing', openedFrom: theorem }), /No file for: missing/)
})
