// When the entity header offers its label and claim noun dropdowns. The label
// one shows when the type has a choice to make; the claim one where the entity has
// a claim to name or already declares a noun. Both show a value the registry
// doesn't know, so the bad value is visible.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { entityLabelChoice, claimLabelChoice, hasClaimBlock } = require('../out/test/webview.js')

const CLAIMS = {
  default: 'statement',
  variants: [{ key: 'statement', canonical: 'állítás' }, { key: 'ring-axiom', canonical: 'gyűrűaxióma' }],
}
const ONE = { default: 'theorem', variants: [{ key: 'theorem', canonical: 'tétel' }] }

const claim = (name) => ({ id: name, blockType: 'claim', name, slug: name, content: '' })
const narrative = { id: 'n', blockType: 'narrative', content: '' }

test('the label dropdown shows when the type has more than one variant, or the file names an unknown one', () => {
  assert.equal(entityLabelChoice(undefined, ONE, undefined).showPicker, false)
  assert.equal(entityLabelChoice(undefined, CLAIMS, undefined).showPicker, true)
  assert.equal(entityLabelChoice('lemma', ONE, undefined).showPicker, true)
  assert.equal(entityLabelChoice('lemma', ONE, undefined).isUnknown, true)
})

test('the claim noun dropdown shows on an entity with a claim block', () => {
  assert.equal(claimLabelChoice(undefined, CLAIMS, undefined, false).showPicker, false)
  assert.equal(claimLabelChoice(undefined, CLAIMS, undefined, true).showPicker, true)
  assert.equal(claimLabelChoice('ring-axiom', CLAIMS, undefined, true).isUnknown, false)
})

test('a declared claim noun shows without a claim block, so it can be removed', () => {
  assert.equal(claimLabelChoice('ring-axiom', CLAIMS, undefined, false).showPicker, true)
})

test('an unknown claim noun shows and is marked, even without variants for the locale', () => {
  for (const variants of [CLAIMS, undefined]) {
    const choice = claimLabelChoice('no-such-noun', variants, undefined, false)
    assert.equal(choice.showPicker, true)
    assert.equal(choice.isUnknown, true)
  }
})

test('without the registry neither dropdown shows', () => {
  assert.equal(entityLabelChoice('lemma', undefined, 'unreadable').showPicker, false)
  assert.equal(claimLabelChoice('ring-axiom', undefined, 'unreadable', true).showPicker, false)
})

test('a claim inside a subsection or a details block counts as a claim block', () => {
  assert.equal(hasClaimBlock([narrative]), false)
  assert.equal(hasClaimBlock([narrative, claim('a')]), true)
  assert.equal(hasClaimBlock([{ id: 's', blockType: 'subsection', title: '', blocks: [narrative] }]), false)
  assert.equal(hasClaimBlock([{ id: 's', blockType: 'subsection', title: '', blocks: [claim('a')] }]), true)
  assert.equal(hasClaimBlock([{ id: 'd', blockType: 'details', blocks: [claim('a')] }]), true)
})
