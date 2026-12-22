// The standalone items: articles, newsletters, pages and landings, found by directory
// as the site finds them. Each is a chapter's fields without the book and without
// `prerequisite-warning`, with sections numbered within it. The editor loads,
// shows, numbers and saves them like chapters, offers them and their sections as
// reference targets (a page only pages, as the site allows), and refuses to save an
// embed, a figure self-reference or a `[*]` in one, since the site numbers neither
// embeds nor figures on a standalone page.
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

const {
  loadContent, numberContent, readDisplayTemplates, buildReferenceChoices, buildContentTree, registerHandlers,
  saveFromModel, serializeBlocks, updateModelBlocks, encodeReferenceToken, resolveReferenceToken,
} = await import('../out/test/host.js')

const form = (word) => ({ canonical: word, cases: {} })
const single = (key, word) => ({ default: key, variants: { [key]: form(word) } })
const REGISTRY = {
  xx: {
    cases: [],
    definition: single('definition', 'definíció'),
    theorem: single('theorem', 'tétel'),
    proof: single('proof', 'bizonyítás'),
    remark: single('remark', 'megjegyzés'),
  },
}

const TEMPLATES = `section-index:
  targets: [section]
  template: '[{target.index} szakasz]'
`

const yamlFile = (dir, name, text) => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, name), text)
}

const ARTICLE = `type: article
name: cikk
slug: cikk
locale: xx
title: Egy cikk
legacy-path: /regi-cikk
meta:
  title: Cikk
thumbnail:
  src: thumbnail
  alt: Kép
excerpt: Rövid leírás.
references:
  - { display: section-index, target: articles.cikk.sections.masodik }
  - { text: '[a hírlevél]', target: newsletters.hir }
abstract:
  - type: narrative
    content: Absztrakt.
prologue:
  - type: narrative
    content: Lásd [0] és [1].
sections:
  - elso
  - masodik
`

/**
 * An article with two sections, the second cited from its prologue; a newsletter
 * with a section, which a page's section cites; two pages, the first citing the
 * second; a landing; and an article in another locale, which isn't loaded.
 */
function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'yp-standalone-'))
  yamlFile(path.join(root, 'display-templates'), 'display-templates.xx.yaml', TEMPLATES)
  const cikk = path.join(root, 'articles', 'egy-cikk')
  yamlFile(cikk, 'article.yaml', ARTICLE)
  yamlFile(cikk, '01-elso.yaml', 'type: section\nname: elso\nlocale: xx\ntitle: Első\nbody:\n  - type: narrative\n    content: Egy.\n')
  yamlFile(cikk, '02-masodik.yaml', `type: section
name: masodik
locale: xx
title: Második
body:
  - type: figure
    lead-in: Az ábra.
    src: 01-abra
    caption: Ábra
`)
  yamlFile(path.join(root, 'articles', 'masik'), 'article.yaml', 'type: article\nname: masik\nlocale: yy\ntitle: Other\n')
  const hir = path.join(root, 'newsletter', 'hir')
  yamlFile(hir, 'newsletter.yaml', 'type: newsletter\nname: hir\nlocale: xx\ntitle: Hír\npublished-at: \'2026-01-01 10:00:00\'\nprologue:\n  - type: narrative\n    content: Hír.\nsections:\n  - resz\n')
  yamlFile(hir, 'resz.yaml', 'type: section\nname: resz\nlocale: xx\ntitle: Rész\nbody:\n  - type: narrative\n    content: Rész.\n')
  yamlFile(path.join(root, 'pages', 'b-oldal'), 'page.yaml', `type: page
name: b-oldal
locale: xx
title: B oldal
cookie-policy-version: 1
references:
  - { text: '[az A oldal]', target: pages.a-oldal }
prologue:
  - type: narrative
    content: Lásd [0].
sections:
  - b-resz
`)
  yamlFile(path.join(root, 'pages', 'b-oldal'), 'b-resz.yaml', `type: section
name: b-resz
locale: xx
title: B rész
references:
  - { display: section-index, target: newsletters.hir.sections.resz }
body:
  - type: narrative
    content: Lásd [0].
`)
  yamlFile(path.join(root, 'pages', 'a-oldal'), 'page.yaml', 'type: page\nname: a-oldal\nlocale: xx\ntitle: A oldal\nprologue:\n  - type: narrative\n    content: A.\n')
  yamlFile(path.join(root, 'landing', 'kezdo'), 'landing.yaml', 'type: landing\nname: kezdo\nlocale: xx\ntitle: Kezdő\nprologue:\n  - type: narrative\n    content: Kezdj.\n')
  return root
}

function load(root) {
  const templates = readDisplayTemplates(root, 'xx', REGISTRY, ['xx'])
  assert.deepEqual(templates.errors, [])
  const content = loadContent(root, 'xx', 'xx', templates.collection)
  const numbering = numberContent(content)
  const resolution = { numbering, templates: templates.collection, registry: REGISTRY }
  return { content, templates: templates.collection, resolution, choices: buildReferenceChoices(content, resolution) }
}

const item = (content, type, name) => content.standalones.find((s) => s.type === type && s.name === name)

test('every standalone kind loads from its folder, in its locale only, with its fields and sections', () => {
  const { content } = load(fixture())
  assert.deepEqual(content.standalones.map((s) => `${s.type}.${s.name}`),
    ['article.cikk', 'newsletter.hir', 'page.a-oldal', 'page.b-oldal', 'landing.kezdo'],
    'by kind, each kind sorted by title; the article in another locale is left out')
  const cikk = item(content, 'article', 'cikk')
  assert.equal(cikk.title, 'Egy cikk')
  assert.deepEqual(cikk.sections.map((s) => s.name), ['elso', 'masodik'])
  assert.equal(cikk.sections[0].chapter, cikk)
  assert.equal(cikk.abstract[0].content, 'Absztrakt.')
  assert.equal(cikk.references.saved.length, 2)
  assert.deepEqual(cikk.references.problems, [])
  assert.deepEqual(content.problems, [])
  assert.ok(content.idToFilePath.get(cikk.sections[1].id).endsWith('02-masodik.yaml'))
})

test('a section listed but missing, or in another locale, is a load problem of its item', () => {
  const root = fixture()
  yamlFile(path.join(root, 'articles', 'egy-cikk'), '02-masodik.yaml', 'type: section\nname: masodik\nlocale: yy\ntitle: Second\n')
  const { content } = load(root)
  assert.deepEqual(item(content, 'article', 'cikk').sections.map((s) => s.name), ['elso'])
  assert.equal(content.problems.length, 1)
  assert.match(content.problems[0].message, /section 'masodik' could not be loaded .* locale 'yy', but its article is in 'xx'/)
  assert.deepEqual(content.problems[0].scope, { kind: 'standalone', fqn: 'articles.cikk' })
})

test('the sidebar has a group per kind with items, each item with its sections', () => {
  const { content } = load(fixture())
  const { standalones } = buildContentTree(content)
  assert.deepEqual(standalones.map((g) => [g.type, g.label, g.children.map((c) => `${c.type}:${c.label}`)]), [
    ['group', 'Articles', ['article:Egy cikk']],
    ['group', 'Newsletters', ['newsletter:Hír']],
    ['group', 'Pages', ['page:A oldal', 'page:B oldal']],
    ['group', 'Landing pages', ['landing:Kezdő']],
  ])
  assert.deepEqual(standalones[0].children[0].children.map((c) => [c.type, c.label, c.isFileBacked]), [['section', 'Első', true], ['section', 'Második', true]])
})

test('a standalone item\'s sections are numbered within it, and a reference to one renders that number', () => {
  const { content, resolution } = load(fixture())
  const cikk = item(content, 'article', 'cikk')
  const token = (target) => encodeReferenceToken({ display: 'section-index', target }).slice(2, -1)
  const link = (target) => resolveReferenceToken(token(target), 'xx', resolution).segments.find((s) => s.kind === 'link')
  assert.deepEqual(link('articles.cikk.sections.masodik'), { kind: 'link', text: '2. szakasz', target: 'articles.cikk.sections.masodik' })
  assert.equal(link('newsletters.hir.sections.resz').text, '1. szakasz')
  assert.equal(cikk.references.saved[0].target, 'articles.cikk.sections.masodik')
})

test('a missing section withholds the numbers of its item\'s sections, and no other number', () => {
  const root = fixture()
  const file = path.join(root, 'articles', 'egy-cikk', 'article.yaml')
  writeFileSync(file, readFileSync(file, 'utf8').replace('  - elso\n', '  - nincs\n  - elso\n'))
  const { resolution } = load(root)
  const token = (target) => encodeReferenceToken({ display: 'section-index', target }).slice(2, -1)
  assert.match(resolveReferenceToken(token('articles.cikk.sections.masodik'), 'xx', resolution).error, /can't be numbered as the site numbers it, because .* lists section 'nincs'/)
  assert.equal(resolveReferenceToken(token('newsletters.hir.sections.resz'), 'xx', resolution).error, undefined)
})

test('the popup offers each item and its sections, and a page only pages', async () => {
  const root = fixture()
  const { content, resolution, choices } = load(root)
  const paths = choices.targets.map((t) => `${t.kind} ${t.path} ${t.label}${t.owner ? ` (${t.owner})` : ''}`)
  assert.deepEqual(paths, [
    'article articles.cikk Egy cikk',
    'section articles.cikk.sections.elso 1. (Egy cikk)',
    'section articles.cikk.sections.masodik 2. (Egy cikk)',
    'newsletter newsletters.hir Hír',
    'section newsletters.hir.sections.resz 1. (Hír)',
    'page pages.a-oldal A oldal',
    'page pages.b-oldal B oldal',
    'section pages.b-oldal.sections.b-resz 1. (B oldal)',
    'landing landings.kezdo Kezdő',
  ])
  const requests = new Map()
  const notified = []
  registerHandlers({
    server: { onRequest: (method, handler) => requests.set(method, handler), notify: (method, params) => notified.push({ method, params }) },
    getContent: () => content,
    getReferenceResolution: () => resolution,
  })
  const page = item(content, 'page', 'b-oldal')
  const forPage = await requests.get('getReferenceChoices')({ id: page.id })
  assert.deepEqual(forPage.targets.map((t) => t.path), ['pages.a-oldal', 'pages.b-oldal'], 'a page may reference pages and URLs only')
  const forPageSection = await requests.get('getReferenceChoices')({ id: page.sections[0].id })
  assert.equal(forPageSection.targets.length, paths.length, "the site doesn't hold a page's sections to it")
  for (const target of choices.targets) {
    await requests.get('beginSelectTarget')({ selectorId: 'popup', allowedTypes: [target.kind] })
    await requests.get('endSelectTarget')({ targetId: target.id })
    const { params } = notified.at(-1)
    assert.deepEqual([params.result.type, params.result.path], [target.kind, target.path])
  }
})

test('the panel gets an item\'s three block fields, and a section the kind of its item', async () => {
  const { content } = load(fixture())
  const requests = new Map()
  registerHandlers({
    server: { onRequest: (method, handler) => requests.set(method, handler), notify: () => {} },
    getContent: () => content,
    getSelectedId: () => null,
    getServices: () => ({ labelRegistry: REGISTRY }),
  })
  const cikk = item(content, 'article', 'cikk')
  const { contentObject } = await requests.get('getContentObject')({ id: cikk.id })
  assert.equal(contentObject.type, 'article')
  assert.deepEqual(Object.keys(contentObject).filter((k) => ['abstract', 'prerequisiteWarning', 'prologue', 'epilogue', 'body'].includes(k)), ['abstract', 'prologue', 'epilogue'])
  assert.equal(contentObject.abstract[0].content, 'Absztrakt.')
  const section = (await requests.get('getContentObject')({ id: cikk.sections[1].id })).contentObject
  assert.deepEqual([section.type, section.standalone, section.body[0].blockType], ['section', 'article', 'figure'])
  const chapterless = (await requests.get('getContentObject')({ id: item(content, 'landing', 'kezdo').id })).contentObject
  assert.equal(chapterless.type, 'landing')
})

/** Each block field of `obj` through the panel's round trip, as a save from the panel sends it. */
function roundTrip(content, obj) {
  for (const field of ['body', 'abstract', 'prologue', 'epilogue']) {
    if (Array.isArray(obj[field])) obj[field] = updateModelBlocks(serializeBlocks(obj[field]), obj, content.idToObject)
  }
}

test('saving an item unedited keeps every file byte for byte, its unmodelled metadata included', () => {
  const root = fixture()
  const { content, templates } = load(root)
  for (const [id, file] of content.idToFilePath) {
    const before = readFileSync(file, 'utf8')
    roundTrip(content, content.idToObject.get(id))
    assert.deepEqual(saveFromModel(id, content, templates), [], file)
    assert.equal(readFileSync(file, 'utf8'), before, file)
  }
})

test('an edited item is written with its keys in place and its references renumbered', () => {
  const root = fixture()
  const { content, templates } = load(root)
  const cikk = item(content, 'article', 'cikk')
  const [first, second] = cikk.prologue[0].content.match(/\[@[A-Za-z0-9_-]+\]/g) ?? []
  assert.ok(first && second, cikk.prologue[0].content)
  cikk.prologue[0].content = `Előbb ${second}, aztán ${first}.`
  cikk.epilogue = updateModelBlocks([{ id: 'uj', blockType: 'narrative', content: 'Vége.' }], cikk, content.idToObject)
  assert.deepEqual(saveFromModel(cikk.id, content, templates), [])
  const text = readFileSync(cikk.filePath, 'utf8')
  assert.equal(text, ARTICLE
    .replace(`  - { display: section-index, target: articles.cikk.sections.masodik }
  - { text: '[a hírlevél]', target: newsletters.hir }`, `  - { text: '[a hírlevél]', target: newsletters.hir }
  - { display: section-index, target: articles.cikk.sections.masodik }`)
    .replace('Lásd [0] és [1].', 'Előbb [0], aztán [1].')
    + 'epilogue:\n  - type: narrative\n    content: Vége.\n')
})

function saving(content) {
  const requests = new Map()
  registerHandlers({
    server: { onRequest: (method, handler) => requests.set(method, handler), notify: () => {} },
    panelManager: { setDirty: () => {} },
    getContent: () => content,
    getSelectedId: () => null,
    setSelectedId: () => {},
    contentChanged: () => {},
    getDisplayTemplates: () => undefined,
  })
  return (params) => requests.get('saveContentObject')(params)
}

const narrative = (id, text) => ({ id, blockType: 'narrative', content: text })

test('a save of an item or its section refuses an embed, a figure self-reference and a [*], and writes nothing', async () => {
  const root = fixture()
  const { content } = load(root)
  const save = saving(content)
  const cikk = item(content, 'article', 'cikk')
  const before = readFileSync(cikk.filePath, 'utf8')
  const embed = { id: 'e', blockType: 'embed', targetType: 'external', targetId: '' }
  await assert.rejects(save({ id: cikk.id, entityType: 'article', abstract: [embed], prologue: [], epilogue: [] }),
    /an embed block, which an article doesn't support/)
  const section = cikk.sections[1]
  const sectionBefore = readFileSync(section.filePath, 'utf8')
  const figure = serializeBlocks(section.body)[0]
  await assert.rejects(save({ id: section.id, entityType: 'section', body: [{ ...figure, selfReference: { display: 'abra' } }] }),
    /a self-reference, which a section of an article doesn't support/)
  await assert.rejects(save({ id: section.id, entityType: 'section', body: [{ ...figure, leadIn: 'Lásd [*].' }] }),
    /a \[\*\], which a section of an article doesn't support/)
  const nested = { id: 'd', blockType: 'details', blocks: [narrative('n', 'Ez [*].')] }
  await assert.rejects(save({ id: item(content, 'page', 'a-oldal').id, entityType: 'page', abstract: [], prologue: [nested], epilogue: [] }),
    /a \[\*\], which a page doesn't support/)
  assert.equal(readFileSync(cikk.filePath, 'utf8'), before)
  assert.equal(readFileSync(section.filePath, 'utf8'), sectionBefore)
  assert.equal(section.body[0].leadIn, 'Az ábra.', 'the model is left as it was')

  await save({ id: section.id, entityType: 'section', body: [{ ...figure, leadIn: 'Az ábra $[*]$.' }] })
  assert.match(readFileSync(section.filePath, 'utf8'), /lead-in: Az ábra \$\[\*\]\$\./, 'a [*] in a formula is no self-reference')
})

test('a file that already has an embed or a self-reference is refused on save, a chapter\'s is not', () => {
  const root = fixture()
  const file = path.join(root, 'articles', 'egy-cikk', '02-masodik.yaml')
  writeFileSync(file, readFileSync(file, 'utf8').replace('    src: 01-abra\n', '    src: 01-abra\n    self-reference:\n      display: abra\n'))
  const { content } = load(root)
  const section = item(content, 'article', 'cikk').sections[1]
  assert.throws(() => saveFromModel(section.id, content), /a self-reference, which a section of an article doesn't support/)
  const landing = path.join(root, 'landing', 'kezdo', 'landing.yaml')
  writeFileSync(landing, readFileSync(landing, 'utf8') + 'epilogue:\n  - type: embed\n    target: definitions.x\n')
  const reloaded = load(root).content
  assert.throws(() => saveFromModel(item(reloaded, 'landing', 'kezdo').id, reloaded), /an embed block, which a landing doesn't support/)
})

test('a save sent for another type than the object\'s is refused', async () => {
  const { content } = load(fixture())
  const save = saving(content)
  await assert.rejects(save({ id: item(content, 'article', 'cikk').id, entityType: 'chapter', abstract: [], prerequisiteWarning: [], prologue: [], epilogue: [] }),
    /A chapter save was sent for an article/)
})
