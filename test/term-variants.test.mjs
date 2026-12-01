// A term's words are variants: `default` names the one that is its canonical form,
// and the variants marked `synonym: true` are the names the glossary lists. These
// pin how the editor reads that shape, writes it back, carries it over the wire,
// and lets a proof define terms the way a remark does.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Module from 'node:module'
import { createRequire } from 'node:module'
import yaml from 'js-yaml'

const realLoad = Module._load
Module._load = function (request, ...rest) {
  if (request === 'vscode') return {}
  return realLoad.call(this, request, ...rest)
}

const {
  loadContent, saveFromModel, serializeTerms, updateModelTerms, registerHandlers, termsYaml,
} = await import('../out/test/host.js')
const require = createRequire(import.meta.url)
const { withCanonical, withSynonyms } = require('../out/test/webview.js')

const DEF = path.join('knowledge-base', 'proba', 'definitions', 'kongruencia.yaml')
const PROOF = path.join('knowledge-base', 'proba', 'proofs', 'bizonyitas.yaml')

const CONGRUENCE = `  congruence-of-integers:
    slug: egesz-szamok-kozotti-kongruencia
    display: '[egész számok közötti kongruenciá]nak'
    default: egesz-szamok-kozotti-kongruencia
    variants:
      egesz-szamok-kozotti-kongruencia:
        canonical: egész számok közötti kongruencia
        cases:
          acc: { base: egész számok közötti kongruenciá, suffix: t }
      kongruencia:
        canonical: kongruencia
        synonym: true
        cases:
          acc: { base: kongruenciá, suffix: t }
          ins: { base: kongruenciá, suffix: val }
      kongruens:
        canonical: kongruens
`

function fixture({ terms = CONGRUENCE, proofTerms = '' } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'yp-term-variants-'))
  const write = (rel, text) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    writeFileSync(path.join(root, rel), text)
  }
  write('knowledge-base/proba/namespace.yaml', 'type: namespace\nname: proba\nlocale: hu\ntitle: Próba\n')
  write(DEF, `type: definition\nname: kongruencia\nslug: kongruencia\nlocale: hu\ntitle: Kongruencia\nterms:\n${terms}body:\n  - type: narrative\n    content: Az [[congruence-of-integers]] fogalma.\n`)
  write('knowledge-base/proba/theorems/tetel.yaml', 'type: theorem\nname: tetel\nslug: tetel\nlocale: hu\nproofs:\n  - bizonyitas\nbody:\n  - type: narrative\n    content: Tétel.\n')
  write(PROOF, `type: proof\nname: bizonyitas\nlocale: hu\n${proofTerms}body:\n  - type: narrative\n    content: Az [[euclid]] lépései.\n`)
  return root
}

const EUCLID = 'terms:\n  euclid:\n    slug: euklideszi-algoritmus\n    display: \'[euklideszi algoritmus]\'\n    default: euklideszi-algoritmus\n    variants:\n      euklideszi-algoritmus:\n        canonical: euklideszi algoritmus\n'

function node(content, root, rel) {
  for (const [id, file] of content.idToFilePath) {
    if (path.relative(root, file) === rel) return { id, obj: content.idToObject.get(id) }
  }
  return undefined
}

const read = (root, rel) => readFileSync(path.join(root, rel), 'utf8')

test('the loader reads a term\'s default and its variants, cases included', () => {
  const root = fixture()
  const content = loadContent(root, 'hu')
  assert.deepEqual(content.problems, [])
  const [term] = node(content, root, DEF).obj.terms
  assert.equal(term.name, 'congruence-of-integers')
  assert.equal(term.slug, 'egesz-szamok-kozotti-kongruencia')
  assert.equal(term.default, 'egesz-szamok-kozotti-kongruencia')
  assert.deepEqual(Object.keys(term.variants), ['egesz-szamok-kozotti-kongruencia', 'kongruencia', 'kongruens'])
  assert.deepEqual(term.variants.kongruencia, {
    canonical: 'kongruencia', synonym: true,
    cases: { acc: { base: 'kongruenciá', suffix: 't' }, ins: { base: 'kongruenciá', suffix: 'val' } },
  })
  assert.deepEqual(term.variants.kongruens, { canonical: 'kongruens' })
  assert.ok(!('canonical' in term) && !('synonyms' in term), 'the model holds the variants, not the derived names')
})

test('a term in the shape before variants fails its file, with the migration script named', () => {
  const root = fixture({ terms: '  prime:\n    canonical: prím\n    synonyms: [prímszám]\n' })
  const content = loadContent(root, 'hu')
  assert.equal(node(content, root, DEF), undefined, 'the entity is not loaded, so a save can\'t drop the term')
  assert.equal(content.problems.length, 1)
  assert.match(content.problems[0].message, /kongruencia\.yaml could not be loaded: terms\.prime: 'canonical' and 'synonyms' on a term are no longer supported/)
  assert.match(content.problems[0].message, /scripts\/migrate-term-forms\.mjs/)
})

test('every problem of a terms map is reported at once', () => {
  const root = fixture({ terms: '  a:\n    default: missing\n    variants:\n      Rossz: { canonical: x }\n      b: {}\n' })
  const [problem] = loadContent(root, 'hu').problems
  assert.match(problem.message, /terms\.a\.variants\.Rossz: variant key is not kebab-case/)
  assert.match(problem.message, /terms\.a\.variants\.b: no canonical word/)
  assert.match(problem.message, /terms\.a: default 'missing' is not one of its variants/)
})

test('case keys are checked against the locale\'s when they are given, and taken as declared when not', () => {
  const root = fixture()
  assert.deepEqual(loadContent(root, 'hu', 'hu', undefined, ['acc', 'ins']).problems, [])
  const [problem] = loadContent(root, 'hu', 'hu', undefined, ['acc']).problems
  assert.match(problem.message, /terms\.congruence-of-integers\.variants\.kongruencia: case 'ins' is not declared for 'hu'/)
  assert.deepEqual(loadContent(root, 'hu').problems, [])
})

test('the writer orders a term as slug, display, default, variants, and a variant as canonical, synonym, cases', () => {
  const written = termsYaml([{
    name: 't', slug: 's', display: '[d]', default: 'a',
    variants: {
      a: { cases: { acc: { suffix: 't', base: 'á' } }, canonical: 'a' },
      b: { synonym: true, canonical: 'b' },
      c: { cases: { nom: { base: 'c' } }, synonym: false, canonical: 'c' },
    },
  }])
  assert.deepEqual(Object.keys(written.t), ['slug', 'display', 'default', 'variants'])
  assert.deepEqual(Object.keys(written.t.variants.a), ['canonical', 'cases'])
  assert.deepEqual(Object.keys(written.t.variants.a.cases.acc), ['base', 'suffix'])
  assert.deepEqual(Object.keys(written.t.variants.b), ['canonical', 'synonym'])
  assert.deepEqual(Object.keys(written.t.variants.c), ['canonical', 'synonym', 'cases'])
  assert.deepEqual(written.t.variants.c.cases.nom, { base: 'c' }, 'a case without a suffix writes none')
  assert.deepEqual(Object.keys(termsYaml([{ name: 't', slug: '', display: '', default: 'a', variants: { a: { canonical: 'a' } } }]).t),
    ['default', 'variants'], 'an empty slug or display writes no key')
})

test('an edited variant is written back through the panel, and the rest of the term is kept', () => {
  const root = fixture()
  const content = loadContent(root, 'hu')
  const { id, obj } = node(content, root, DEF)
  const [wire] = serializeTerms(obj.terms)
  assert.deepEqual(Object.keys(wire), ['id', 'name', 'slug', 'display', 'default', 'variants'])
  const edited = { ...wire, variants: { ...wire.variants, kongruens: { canonical: 'kongruens', cases: { pl: { base: 'kongruens', suffix: 'ek' } } } } }
  updateModelTerms(obj, [edited], content.idToObject)
  saveFromModel(id, content)
  const term = yaml.load(read(root, DEF)).terms['congruence-of-integers']
  assert.deepEqual(term.variants.kongruens, { canonical: 'kongruens', cases: { pl: { base: 'kongruens', suffix: 'ek' } } })
  assert.deepEqual(term.variants.kongruencia.cases.ins, { base: 'kongruenciá', suffix: 'val' })
  assert.equal(term.default, 'egesz-szamok-kozotti-kongruencia')
})

test('an unedited term saves the file unchanged', () => {
  const root = fixture()
  const before = read(root, DEF)
  const content = loadContent(root, 'hu')
  const { id, obj } = node(content, root, DEF)
  updateModelTerms(obj, serializeTerms(obj.terms), content.idToObject)
  saveFromModel(id, content)
  assert.equal(read(root, DEF), before)
})

test('a term with no canonical form is refused, and the file is left as it was', () => {
  const root = fixture()
  const before = read(root, DEF)
  const content = loadContent(root, 'hu')
  const { id, obj } = node(content, root, DEF)
  updateModelTerms(obj, [...serializeTerms(obj.terms), { id: 'new', name: 'fresh', slug: '', display: '', default: '', variants: {} }], content.idToObject)
  assert.throws(() => saveFromModel(id, content), /The term "fresh" has no canonical form/)
  assert.equal(read(root, DEF), before)
})

test('a term the site build would reject is refused, and the file is left as it was', () => {
  const root = fixture()
  const before = read(root, DEF)
  const content = loadContent(root, 'hu')
  const { id, obj } = node(content, root, DEF)
  const [wire] = serializeTerms(obj.terms)
  updateModelTerms(obj, [{ ...wire, variants: { ...wire.variants, 'Nem Kulcs': { canonical: 'más' } } }], content.idToObject)
  assert.throws(() => saveFromModel(id, content), /variant key is not kebab-case/)
  assert.equal(read(root, DEF), before)
})

test('a proof\'s terms are loaded, sent to the panel and written back', async () => {
  const root = fixture({ proofTerms: EUCLID })
  const content = loadContent(root, 'hu')
  const { id, obj } = node(content, root, PROOF)
  assert.deepEqual(obj.terms.map((t) => [t.name, t.default, t.parent === obj]), [['euclid', 'euklideszi-algoritmus', true]])

  const requests = new Map()
  registerHandlers({
    server: { onRequest: (method, handler) => requests.set(method, handler), notify: () => {} },
    getContent: () => content,
    getServices: () => ({ labelRegistry: null }),
    getSelectedId: () => null,
    setSelectedId: () => {},
    getDisplayTemplates: () => undefined,
    panelManager: { setDirty: () => {} },
    contentChanged: () => {},
  })
  const { contentObject } = await requests.get('getContentObject')({ id })
  assert.equal(contentObject.type, 'proof')
  assert.deepEqual(contentObject.terms.map((t) => t.name), ['euclid'])

  const [euclid] = contentObject.terms
  const added = { id: 'lnko', name: 'gcd', slug: 'legnagyobb-kozos-oszto', display: '[legnagyobb közös osztó]', default: 'lnko', variants: { lnko: { canonical: 'legnagyobb közös osztó' } } }
  await requests.get('saveContentObject')({ id, entityType: 'proof', body: contentObject.body, terms: [{ ...euclid, display: '[euklideszi algoritmus]sal' }, added] })
  const written = yaml.load(read(root, PROOF)).terms
  assert.deepEqual(Object.keys(written), ['euclid', 'gcd'])
  assert.equal(written.euclid.display, '[euklideszi algoritmus]sal')
  assert.deepEqual(written.gcd, { slug: 'legnagyobb-kozos-oszto', display: '[legnagyobb közös osztó]', default: 'lnko', variants: { lnko: { canonical: 'legnagyobb közös osztó' } } })
})

test('removing the last term of a proof removes its terms map', () => {
  const root = fixture({ proofTerms: EUCLID })
  const content = loadContent(root, 'hu')
  const { id, obj } = node(content, root, PROOF)
  updateModelTerms(obj, [], content.idToObject)
  saveFromModel(id, content)
  assert.ok(!('terms' in yaml.load(read(root, PROOF))))
})

const term = (variants, def) => ({ id: 'i', name: 'n', slug: '', display: '', default: def, variants })

test('the panel\'s canonical field edits the default variant, whose key follows the word while it is derived', () => {
  const fresh = withCanonical(term({}, ''), 'p')
  assert.deepEqual([fresh.default, fresh.variants], ['p', { p: { canonical: 'p' } }])
  const typed = withCanonical(fresh, 'prím')
  assert.deepEqual([typed.default, typed.variants], ['prim', { prim: { canonical: 'prím' } }])
  const handKeyed = withCanonical(term({ fo: { canonical: 'prím', cases: { acc: { base: 'prím', suffix: 'et' } } } }, 'fo'), 'prímszám')
  assert.deepEqual([handKeyed.default, handKeyed.variants], ['fo', { fo: { canonical: 'prímszám', cases: { acc: { base: 'prím', suffix: 'et' } } } }])
})

test('the panel\'s synonym list keeps the variants it still names, adds new ones and keeps their place', () => {
  const start = term({
    prim: { canonical: 'prím' },
    'primszam': { canonical: 'prímszám', synonym: true, cases: { acc: { base: 'prímszám', suffix: 'ot' } } },
    primseg: { canonical: 'prímség' },
  }, 'prim')
  const added = withSynonyms(start, ['prímszám', 'törzsszám'])
  assert.deepEqual(Object.keys(added.variants), ['prim', 'primszam', 'torzsszam', 'primseg'])
  assert.deepEqual(added.variants.torzsszam, { canonical: 'törzsszám', synonym: true })
  assert.deepEqual(added.variants.primszam.cases, { acc: { base: 'prímszám', suffix: 'ot' } })
  const removed = withSynonyms(added, ['törzsszám'])
  assert.deepEqual(Object.keys(removed.variants), ['prim', 'torzsszam', 'primseg'])
  const first = withSynonyms(term({ prim: { canonical: 'prím' }, primseg: { canonical: 'prímség' } }, 'prim'), ['prímszám'])
  assert.deepEqual(Object.keys(first.variants), ['prim', 'primszam', 'primseg'], 'the first synonym goes after the default variant')
})
