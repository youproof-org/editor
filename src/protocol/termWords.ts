import type { TermVariant } from '@youproof.org/content-model';

export interface TermWords {
  default: string;
  variants: Record<string, TermVariant>;
}

/** The term's canonical form: its default variant's word, or '' while it has none. */
export function termCanonical(term: TermWords): string {
  return Object.prototype.hasOwnProperty.call(term.variants, term.default) ? term.variants[term.default].canonical : '';
}

/** The names the glossary lists beside the canonical form: the words of the variants marked as synonyms, in file order. */
export function termSynonyms(term: TermWords): string[] {
  return Object.values(term.variants).filter((variant) => variant.synonym === true).map((variant) => variant.canonical);
}
