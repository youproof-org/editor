// The editor reads each locale's rulesets from content/rulesets with the shared
// reader, so the() gives the articles the site build gives and the editor refuses
// what the build refuses. These pin how the files are found, what a broken file
// reports, and the check that every template has the rulesets it applies.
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

const { readRulesets, rulesetFile, rulesetsDir, missingRulesets, describeRulesetErrors, applyRuleset } =
  await import('../out/test/host.js')

const LOCALES = ['xx', 'yy']
const ARTICLES = "- { if: regex, params: ['^1'], then: az }\n- { if: starts-with, params: [a, e], then: az }\n- { if: always, then: a }\n"

function contentRoot(files) {
  const root = mkdtempSync(path.join(tmpdir(), 'yp-rulesets-'))
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(rulesetsDir(root), { recursive: true })
    if (text === null) mkdirSync(path.join(rulesetsDir(root), name))
    else writeFileSync(path.join(rulesetsDir(root), name), text)
  }
  return root
}

test('a ruleset is read from content/rulesets/<name>.<locale>.yaml, and only the loaded locale\'s are read', () => {
  const root = contentRoot({ 'definite-articles.xx.yaml': ARTICLES, 'definite-articles.yy.yaml': '- { if: always, then: the }\n' })
  assert.equal(rulesetFile(root, 'definite-articles', 'xx'), path.join(root, 'rulesets', 'definite-articles.xx.yaml'))
  const read = readRulesets(root, 'xx', LOCALES)
  assert.equal(read.locale, 'xx')
  assert.equal(read.dir, path.join(root, 'rulesets'))
  assert.deepEqual(read.errors, [])
  assert.deepEqual(Object.keys(read.rulesets), ['definite-articles'])
  const articles = read.rulesets['definite-articles']
  assert.deepEqual([articles.name, articles.locale], ['definite-articles', 'xx'])
  assert.deepEqual(['12', 'Euler', 'gráf'].map((text) => applyRuleset(articles, text)), ['az', 'az', 'a'])
  assert.equal(applyRuleset(readRulesets(root, 'yy', LOCALES).rulesets['definite-articles'], 'x'), 'the')
})

test('without a rulesets folder a locale has no rulesets and no problems', () => {
  assert.deepEqual(readRulesets(contentRoot({}), 'xx', LOCALES).rulesets, {})
  assert.deepEqual(readRulesets(contentRoot({}), 'xx', LOCALES).errors, [])
})

test('a ruleset file with a problem is left out and reported by file and rule, and the others still load', () => {
  const root = contentRoot({
    'definite-articles.xx.yaml': "- { if: regex, params: ['('], then: az }\n- { if: always, then: a }\n- { if: always, then: a }\n",
    'plurals.xx.yaml': '- { if: always, then: s }\n',
    'broken.xx.yaml': '- [unclosed\n',
  })
  const read = readRulesets(root, 'xx', LOCALES)
  assert.deepEqual(Object.keys(read.rulesets), ['plurals'])
  const file = (name) => path.join(root, 'rulesets', name)
  assert.ok(read.errors.some((error) => error.startsWith(`${file('broken.xx.yaml')}: `)), read.errors.join('\n'))
  assert.ok(read.errors.some((error) => error.startsWith(`${file('definite-articles.xx.yaml')}: rule 1: pattern '(' doesn't compile`)))
  assert.ok(read.errors.includes(`${file('definite-articles.xx.yaml')}: rule 3: it comes after an 'always' rule, which must be the last.`))
})

test('a file the site would refuse by its name is reported whatever its locale', () => {
  const root = contentRoot({ 'Articles.xx.yaml': ARTICLES, 'definite-articles.zz.yaml': ARTICLES, 'notes.txt': 'x', 'sub': null, '.DS_Store': 'x' })
  const read = readRulesets(root, 'xx', LOCALES)
  const file = (name) => path.join(root, 'rulesets', name)
  assert.deepEqual(read.errors, [
    `${file('Articles.xx.yaml')}: a ruleset file is named {ruleset-name}.{locale}.yaml, with a kebab-case ruleset name`,
    `${file('definite-articles.zz.yaml')}: 'zz' is not a configured locale. Configured: xx, yy`,
    `${file('notes.txt')}: a ruleset file is named {ruleset-name}.{locale}.yaml, with a kebab-case ruleset name`,
    `${file('sub')}: a ruleset file is named {ruleset-name}.{locale}.yaml, with a kebab-case ruleset name`,
  ])
})

test('a template that applies a ruleset its locale lacks is found, and every problem goes into one pop-up message', () => {
  const collection = {
    'chapter-the': { name: 'chapter-the', kind: 'single', targets: ['chapter'], template: '{the(target.index)} [{target.index}]' },
    plain: { name: 'plain', kind: 'single', targets: ['chapter'], template: '[{target.index}]' },
  }
  const root = contentRoot({ 'definite-articles.xx.yaml': '- [unclosed\n' })
  const read = readRulesets(root, 'xx', LOCALES)
  const missing = missingRulesets(collection, read)
  assert.deepEqual(missing, [
    "template 'chapter-the': the() needs the 'definite-articles' ruleset, and 'xx' has none: add definite-articles.xx.yaml",
  ])
  const message = describeRulesetErrors(read, missing)
  assert.match(message, /^The rulesets have 2 problems: /)
  assert.ok(message.includes(path.join(root, 'rulesets', 'definite-articles.xx.yaml')), message)
  assert.ok(message.includes(missing[0]), message)
  assert.equal(describeRulesetErrors(readRulesets(contentRoot({ 'definite-articles.xx.yaml': ARTICLES }), 'xx', LOCALES), []), undefined)
  assert.deepEqual(missingRulesets(collection, readRulesets(contentRoot({ 'definite-articles.xx.yaml': ARTICLES }), 'xx', LOCALES)), [])
})
