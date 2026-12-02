// The editor reads its locales and label variants from a services
// checkout instead of keeping copies. These pin how that checkout is found, what
// is read from it, and what happens when a file is missing or malformed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Module from 'node:module'

const realLoad = Module._load
Module._load = function (request, ...rest) {
  if (request === 'vscode') return {}
  return realLoad.call(this, request, ...rest)
}

const {
  readServicesData, resolveServicesRoot, ServicesDataError, LOCALES_FILE, LABELS_FILE,
  entityLabelFields,
} = await import('../out/test/host.js')

const LOCALES = { locales: { xx: { displayName: 'Xx' }, yy: { displayName: 'Yy' } } }

const form = (word, suffix) => ({ canonical: word, cases: { c1: { base: word, suffix } } })
const single = (key, word) => ({ default: key, variants: { [key]: form(word, '-x') } })
const localeLabels = () => ({
  cases: ['c1'],
  definition: single('plain', 'meghatározás'),
  theorem: { default: 'main', variants: { main: form('főszó', '-a'), minor: form('mellék', '-b') } },
  proof: single('only', 'egyetlen'),
  remark: single('note', 'jegyzet'),
  claim: single('statement', 'állítás'),
})
const REGISTRY = { xx: localeLabels(), yy: localeLabels() }

function servicesDir({ locales = LOCALES, registry = REGISTRY } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'yp-services-'))
  mkdirSync(path.join(root, path.dirname(LOCALES_FILE)), { recursive: true })
  const write = (file, data) => {
    if (data === null) return
    writeFileSync(path.join(root, file), typeof data === 'string' ? data : JSON.stringify(data))
  }
  write(LOCALES_FILE, locales)
  write(LABELS_FILE, registry)
  return root
}

test('servicesRoot defaults to a services folder beside the content repo', () => {
  const contentRoot = path.join('/repos', 'content', 'content')
  assert.equal(resolveServicesRoot(undefined, '/ws', contentRoot), path.join('/repos', 'services'))
  assert.equal(resolveServicesRoot('  ', '/ws', contentRoot), path.join('/repos', 'services'))
  assert.equal(resolveServicesRoot('../svc', '/ws/content', contentRoot), path.join('/ws', 'svc'))
  assert.equal(resolveServicesRoot('/abs/svc', '/ws', contentRoot), '/abs/svc')
})

test('locales and label variants are read from the services checkout', () => {
  const data = readServicesData(servicesDir())
  assert.deepEqual(data.localeConfig, { locales: ['xx', 'yy'], defaultLocale: 'xx' })
  assert.equal(data.labelRegistryError, undefined)
  assert.deepEqual(data.labelRegistry.xx.cases, ['c1'])
  assert.deepEqual(data.labelRegistry.xx.theorem.variants.minor, { canonical: 'mellék', cases: { c1: { base: 'mellék', suffix: '-b' } } })
})

test('the webview gets each variant as a key and its canonical word', () => {
  const fields = entityLabelFields({ type: 'theorem', locale: 'xx' }, readServicesData(servicesDir()))
  assert.deepEqual(fields.labelVariants, {
    default: 'main',
    variants: [{ key: 'main', canonical: 'főszó' }, { key: 'minor', canonical: 'mellék' }],
  })
})

test('a registry the site build would reject is reported with what is wrong', () => {
  const registry = { xx: localeLabels(), yy: localeLabels() }
  registry.yy.theorem.variants.minor.cases.c2 = { base: 'mellék', suffix: '-c' }
  registry.yy.proof.variants.only.cases.c1.base = ''
  registry.zz = localeLabels()
  const root = servicesDir({ registry })
  const data = readServicesData(root)
  assert.equal(data.labelRegistry, null)
  assert.ok(data.labelRegistryError.includes(path.join(root, LABELS_FILE)), data.labelRegistryError)
  assert.match(data.labelRegistryError, /yy\.theorem\.minor: case 'c2' is not declared for 'yy'/)
  assert.match(data.labelRegistryError, /yy\.proof\.only: case 'c1' has no base/)
  assert.match(data.labelRegistryError, /'zz' is not a configured locale/)
})

test('a label variant may leave out a declared case, as the site build allows', () => {
  const registry = { xx: localeLabels(), yy: localeLabels() }
  delete registry.yy.theorem.variants.minor.cases.c1
  const data = readServicesData(servicesDir({ registry }))
  assert.equal(data.labelRegistryError, undefined)
  assert.deepEqual(data.labelRegistry.yy.theorem.variants.minor.cases, {})
})

test('entity data carries the variants for its own locale and type', () => {
  const services = readServicesData(servicesDir())
  const fields = entityLabelFields({ type: 'theorem', locale: 'xx', label: 'minor' }, services)
  assert.equal(fields.label, 'minor')
  assert.deepEqual(fields.labelVariants.variants.map((v) => v.key), ['main', 'minor'])
  assert.equal(entityLabelFields({ type: 'theorem', locale: 'zz' }, services).labelVariants, undefined)
})

test('a definition, theorem or remark carries its claim noun and the claim variants, and a proof neither', () => {
  const services = readServicesData(servicesDir())
  for (const type of ['definition', 'theorem', 'remark']) {
    const fields = entityLabelFields({ type, locale: 'xx', claimLabel: 'statement' }, services)
    assert.equal(fields.claimLabel, 'statement', type)
    assert.deepEqual(fields.claimLabelVariants, { default: 'statement', variants: [{ key: 'statement', canonical: 'állítás' }] }, type)
  }
  const proof = entityLabelFields({ type: 'proof', locale: 'xx', claimLabel: 'statement' }, services)
  assert.equal(proof.claimLabel, undefined)
  assert.equal(proof.claimLabelVariants, undefined)
})

test('a missing locales.json is an error naming the path and the setting', () => {
  const root = servicesDir({ locales: null })
  assert.throws(() => readServicesData(root), (err) => {
    assert.ok(err instanceof ServicesDataError)
    assert.ok(err.message.includes(path.join(root, LOCALES_FILE)), err.message)
    assert.match(err.message, /youproof\.servicesRoot/)
    return true
  })
})

test('a locales.json with no locales is an error too, not a silent fallback', () => {
  assert.throws(() => readServicesData(servicesDir({ locales: { locales: {} } })), ServicesDataError)
  assert.throws(() => readServicesData(servicesDir({ locales: '{ not json' })), ServicesDataError)
})

test('a missing or malformed registry leaves locales loaded and reports the path', () => {
  for (const registry of [null, '{ not json', { xx: { theorem: { default: 'main' } } }, { xx: null }]) {
    const root = servicesDir({ registry })
    const data = readServicesData(root)
    assert.deepEqual(data.localeConfig.locales, ['xx', 'yy'])
    assert.equal(data.labelRegistry, null)
    assert.ok(data.labelRegistryError.includes(path.join(root, LABELS_FILE)), data.labelRegistryError)
    const fields = entityLabelFields({ type: 'theorem', locale: 'xx', hasLabelsBlock: true }, data)
    assert.equal(fields.labelVariants, undefined)
    assert.equal(fields.hasLabelsBlock, true)
    assert.match(fields.labelRegistryError, /youproof\.servicesRoot/)
  }
})

test('youproof.defaultLocale picks the startup locale when it is configured', () => {
  assert.equal(readServicesData(servicesDir(), 'yy').localeConfig.defaultLocale, 'yy')
})

test('an unset youproof.defaultLocale falls to the first configured locale', () => {
  assert.equal(readServicesData(servicesDir(), undefined).localeConfig.defaultLocale, 'xx')
  assert.equal(readServicesData(servicesDir(), '').localeConfig.defaultLocale, 'xx')
})

test('a youproof.defaultLocale that is not configured is an error naming it and the locales', () => {
  assert.throws(() => readServicesData(servicesDir(), 'zz'), (err) => {
    assert.ok(err instanceof ServicesDataError)
    assert.match(err.message, /youproof\.defaultLocale is 'zz'/)
    assert.match(err.message, /xx, yy/)
    return true
  })
})
