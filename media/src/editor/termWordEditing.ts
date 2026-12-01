import type { ContentTerm, TermVariant } from '../shared/types';
import { deriveSlugFromCanonical } from '../shared/slug';
import { termSynonyms } from '../shared/termWords';

function uniqueKey(variants: Record<string, TermVariant>, word: string, own?: string): string {
  const base = deriveSlugFromCanonical(word);
  let key = base;
  for (let n = 2; key !== own && Object.prototype.hasOwnProperty.call(variants, key); n++) key = `${base}-${n}`;
  return key;
}

/**
 * The term with `word` as its canonical form, the default variant's word. The
 * variant's key follows the word while it is still the key the word derives, as
 * the slug does, and a term with no default variant gets one.
 */
export function withCanonical(term: ContentTerm, word: string): ContentTerm {
  const current = Object.prototype.hasOwnProperty.call(term.variants, term.default) ? term.variants[term.default] : undefined;
  if (!current) {
    const key = uniqueKey(term.variants, word);
    return { ...term, default: key, variants: { [key]: { canonical: word }, ...term.variants } };
  }
  const follows = term.default === deriveSlugFromCanonical(current.canonical);
  const key = follows ? uniqueKey(term.variants, word, term.default) : term.default;
  const variants = Object.fromEntries(Object.entries(term.variants).map(([name, variant]) =>
    name === term.default ? [key, { ...variant, canonical: word }] : [name, variant]));
  return { ...term, default: key, variants };
}

/**
 * The term with `words` as its synonyms, in that order. A word the term already
 * lists keeps its variant and cases, a new word becomes a new variant, and a
 * synonym left out is removed. The synonyms keep their place among the variants,
 * after the default variant when the term had none.
 */
export function withSynonyms(term: ContentTerm, words: readonly string[]): ContentTerm {
  if (words.join('\n') === termSynonyms(term).join('\n')) return term;
  const unused = Object.entries(term.variants).filter(([, variant]) => variant.synonym === true);
  const taken: Record<string, TermVariant> = { ...term.variants };
  const synonyms: [string, TermVariant][] = words.map((word) => {
    const at = unused.findIndex(([, variant]) => variant.canonical === word);
    if (at !== -1) return unused.splice(at, 1)[0];
    const key = uniqueKey(taken, word);
    taken[key] = { canonical: word, synonym: true };
    return [key, taken[key]];
  });

  const ordered: [string, TermVariant][] = [];
  let placed = false;
  const place = () => { if (!placed) ordered.push(...synonyms); placed = true; };
  for (const [name, variant] of Object.entries(term.variants)) {
    if (variant.synonym === true) { place(); continue; }
    ordered.push([name, variant]);
    if (name === term.default && !Object.values(term.variants).some((v) => v.synonym === true)) place();
  }
  place();
  return { ...term, variants: Object.fromEntries(ordered) };
}
