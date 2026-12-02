import type { ContentTerm, TermVariant } from '../shared/types';

/**
 * How a term is held in the text while it is edited. The file writes `[[term-key]]`
 * and keeps the term in its `terms` map; the editor's text instead holds the term
 * itself, encoded in the token as `[[TERM<hex of the term's JSON>]]`. So the token
 * is the term: deleting, moving, copying, pasting, undoing and redoing text carry
 * the term with it, and a save writes the map from the tokens the text then holds.
 *
 * The payload is upper-case hex, so the token holds none of the characters the
 * inline grammar reads and still reads as a term marker, as `[[term-key]]` did.
 * No term key is upper case, so no `[[term-key]]` of a file reads as a token.
 */

export const TERM_TOKEN_RE = /\[\[TERM([0-9A-F]+)\]\]/g;

function toHex(bytes: Uint8Array): string {
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return hex.toUpperCase();
}

function fromHex(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) throw new Error('odd hex');
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  return bytes;
}

/** The token that holds `term`. */
export function encodeTermToken(term: ContentTerm): string {
  const { id, name, slug, display, default: defaultKey, variants } = term;
  return `[[TERM${toHex(new TextEncoder().encode(JSON.stringify({ id, name, slug, display, default: defaultKey, variants })))}]]`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function isVariant(value: unknown): value is TermVariant {
  return isRecord(value) && typeof value['canonical'] === 'string' &&
    (value['synonym'] === undefined || typeof value['synonym'] === 'boolean') &&
    (value['cases'] === undefined || (isRecord(value['cases']) && Object.values(value['cases']).every((form) =>
      isRecord(form) && typeof form['base'] === 'string' && (form['suffix'] === undefined || typeof form['suffix'] === 'string'))));
}

/** The term a token's payload holds, or undefined when it isn't one `encodeTermToken` wrote. */
export function decodeTermPayload(payload: string): ContentTerm | undefined {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(fromHex(payload)));
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  const { id, name, slug, display, default: defaultKey, variants } = value;
  if (typeof id !== 'string' || typeof name !== 'string' || typeof slug !== 'string' || typeof display !== 'string' ||
      typeof defaultKey !== 'string' || !isRecord(variants) || !Object.values(variants).every(isVariant)) {
    return undefined;
  }
  return { id, name, slug, display, default: defaultKey, variants: variants as Record<string, TermVariant> };
}

export interface TermTokenMatch {
  from: number;
  to: number;
  /** The term, or undefined when the payload can't be decoded. */
  term: ContentTerm | undefined;
}

/** Every term token in `text`, in order. */
export function findTermTokens(text: string): TermTokenMatch[] {
  return [...text.matchAll(TERM_TOKEN_RE)].map((match) => ({
    from: match.index!, to: match.index! + match[0].length, term: decodeTermPayload(match[1]),
  }));
}

/**
 * The term's display split into its parts, each bracketed part marked, as the site sets
 * it in bold italic. A display with no bracketed part is marked whole, as on the site.
 */
export function displayParts(display: string): { text: string; marked: boolean }[] {
  const brackets = [...display.matchAll(/\[([^\]]+)\]/g)];
  if (brackets.length === 0) return display ? [{ text: display, marked: true }] : [];
  const parts: { text: string; marked: boolean }[] = [];
  let last = 0;
  for (const match of brackets) {
    if (match.index! > last) parts.push({ text: display.slice(last, match.index), marked: false });
    parts.push({ text: match[1], marked: true });
    last = match.index! + match[0].length;
  }
  if (last < display.length) parts.push({ text: display.slice(last), marked: false });
  return parts;
}

/** What a term reads as in running text: its display without the brackets, else its canonical form, else its key. */
export function termPlainText(term: ContentTerm): string {
  if (term.display) return displayParts(term.display).map((part) => part.text).join('');
  const canonical = Object.prototype.hasOwnProperty.call(term.variants, term.default) ? term.variants[term.default].canonical : '';
  return canonical || term.name;
}

/** A new term id. `crypto.randomUUID` exists only in a secure context, which a webview is and a test page may not be. */
export function newTermId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
