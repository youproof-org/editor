import { readTermMap, type TermMapReadResult } from '@youproof.org/content-model';

/**
 * Read a `terms` map with the site build's reader. `cases` are the case keys the
 * locale declares in the label registry; without them the case keys aren't
 * checked, and every key a variant uses is taken as declared.
 */
export function readTerms(raw: unknown, locale: string, cases?: readonly string[]): TermMapReadResult {
  return readTermMap(raw, { locale, cases: cases ?? caseKeysUsed(raw) });
}

function caseKeysUsed(raw: unknown): string[] {
  const entries = (value: unknown): [string, unknown][] =>
    value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : [];
  return entries(raw).flatMap(([, term]) =>
    entries((term as Record<string, unknown> | null)?.['variants']).flatMap(([, variant]) =>
      entries((variant as Record<string, unknown> | null)?.['cases']).map(([key]) => key)));
}
