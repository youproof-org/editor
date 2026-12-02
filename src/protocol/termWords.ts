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

/** A term that other files reference: its default variant's word, the references to it there and how many files hold them. */
export interface ReferencedTerm {
  word: string;
  references: number;
  files: number;
}

const times = (n: number): string => `${n} ${n === 1 ? 'time' : 'times'}`;
const otherFiles = (n: number): string => `${n} other ${n === 1 ? 'file' : 'files'}`;

/** Why the term can't be deleted, as one sentence. */
export function referencedTermLine(term: ReferencedTerm): string {
  return `"${term.word}" is referenced ${times(term.references)} from ${otherFiles(term.files)}.`;
}

/** What the author does about it. */
export function retargetAdvice(count: number, what = count === 1 ? 'the term' : 'the terms'): string {
  return `Remove or retarget those references before you delete ${what}.`;
}

/** The whole message for terms a deletion or a save would remove although other files reference them. */
export function referencedTermsMessage(terms: readonly ReferencedTerm[]): string {
  return [...terms.map(referencedTermLine), retargetAdvice(terms.length)].join(' ');
}
