import { maskFormulas } from '../shared/formula';
import type { ContentBlock, ContentObjectData, ContentTerm } from '../shared/types';
import { encodeTermToken, findTermTokens, newTermId, TERM_TOKEN_RE, termPlainText } from './termToken';

const TERM_MARKER_RE = /\[\[([a-zA-Z][a-zA-Z0-9-]*)\]\]/g;

/**
 * Each text field of `blocks` that holds terms, rewritten by `rewrite`, in the order
 * the loader reads them for the order of the `terms` map (`collectBlockText`), and
 * a details block's title, a text field of the panel too.
 */
function mapTermTexts(blocks: readonly ContentBlock[], rewrite: (text: string) => string): ContentBlock[] {
  const text = (value: string | undefined) => (value === undefined ? undefined : rewrite(value));
  return blocks.map((block): ContentBlock => {
    switch (block.blockType) {
      case 'narrative':
      case 'claim':
        return { ...block, content: rewrite(block.content) };
      case 'formula': {
        const leadIn = text(block.leadIn);
        const leadOut = text(block.leadOut);
        return { ...block, ...(leadIn !== undefined ? { leadIn } : {}), ...(leadOut !== undefined ? { leadOut } : {}) };
      }
      case 'ordered-list':
      case 'unordered-list': {
        const leadIn = text(block.leadIn);
        return { ...block, ...(leadIn !== undefined ? { leadIn } : {}), items: block.items.map(rewrite) };
      }
      case 'typewriter':
      case 'quote':
      case 'figure': {
        const leadIn = text(block.leadIn);
        return leadIn !== undefined ? { ...block, leadIn } : block;
      }
      case 'subsection':
        return { ...block, blocks: mapTermTexts(block.blocks, rewrite) };
      case 'details': {
        const title = text(block.title);
        return { ...block, ...(title !== undefined ? { title } : {}), blocks: mapTermTexts(block.blocks, rewrite) };
      }
      default:
        return block;
    }
  });
}

function mapAllStrings<T>(value: T, rewrite: (text: string) => string): T {
  if (typeof value === 'string') return rewrite(value) as unknown as T;
  if (Array.isArray(value)) return value.map((item) => mapAllStrings(item, rewrite)) as unknown as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapAllStrings(item, rewrite)])) as T;
  }
  return value;
}

const emptyTerm = (name: string): ContentTerm => ({ id: newTermId(), name, slug: '', display: '', default: '', variants: {} });

/**
 * The draft as the editor holds it: each `[[term-key]]` the text holds outside
 * `$...$` replaced by the token that holds its term, and `terms` left with the
 * terms the text doesn't insert, which a save writes back as they are. A marker
 * whose key has no term gets an empty one. Only the first marker of a key becomes
 * a token; a second one stays as written.
 */
export function holdTerms(draft: ContentObjectData): ContentObjectData {
  if (!('terms' in draft)) return draft;
  const byName = new Map(draft.terms.map((term) => [term.name, term]));
  const held = new Set<string>();
  const body = mapTermTexts(draft.body, (text) => {
    const masked = maskFormulas(text);
    let out = '';
    let last = 0;
    for (const match of masked.matchAll(TERM_MARKER_RE)) {
      const name = match[1];
      if (held.has(name)) continue;
      held.add(name);
      out += text.slice(last, match.index) + encodeTermToken(byName.get(name) ?? emptyTerm(name));
      last = match.index! + match[0].length;
    }
    return last === 0 ? text : out + text.slice(last);
  });
  return { ...draft, body, terms: draft.terms.filter((term) => !held.has(term.name)) };
}

/** A term the save can't write. */
export class TermTokenError extends Error {}

/**
 * The draft as the host saves it: each token written back as `[[term-key]]`, and
 * `terms` the terms of the tokens in reading order, then the terms no token holds.
 * Where the draft can't define terms, a token is written as its words. Throws when
 * two tokens have the same key or a token is damaged.
 */
export function releaseTerms(draft: ContentObjectData): ContentObjectData {
  if (!('terms' in draft)) {
    const plain = (text: string) => text.replace(new RegExp(TERM_TOKEN_RE.source, 'g'), (token) => {
      const term = findTermTokens(token)[0]?.term;
      return term ? termPlainText(term) : '';
    });
    return draft.type === 'chapter'
      ? { ...draft, abstract: mapAllStrings(draft.abstract, plain), prerequisiteWarning: mapAllStrings(draft.prerequisiteWarning, plain),
          prologue: mapAllStrings(draft.prologue, plain), epilogue: mapAllStrings(draft.epilogue, plain) }
      : { ...draft, body: mapAllStrings(draft.body, plain) };
  }
  const terms: ContentTerm[] = [];
  const release = (text: string) => {
    let out = '';
    let last = 0;
    for (const token of findTermTokens(text)) {
      if (!token.term) throw new TermTokenError('A term in the text is damaged and can\'t be read. Delete it, then save again.');
      if (terms.some((term) => term.name === token.term!.name)) {
        throw new TermTokenError(`The term "${token.term.name}" is inserted twice. A term is inserted once; delete one of them, then save again.`);
      }
      terms.push(token.term);
      out += `${text.slice(last, token.from)}[[${token.term.name}]]`;
      last = token.to;
    }
    return last === 0 ? text : out + text.slice(last);
  };
  const inTexts = mapTermTexts(draft.body, release);
  const body = mapAllStrings(inTexts, release);
  const held = new Set(terms.map((term) => term.name));
  return { ...draft, body, terms: [...terms, ...draft.terms.filter((term) => !held.has(term.name))] };
}

/** The terms the draft defines: those its tokens hold, then those no token holds. */
export function draftTerms(draft: ContentObjectData | null): ContentTerm[] {
  if (!draft || !('terms' in draft)) return [];
  const held: ContentTerm[] = [];
  mapAllStrings(draft.body, (text) => {
    for (const token of findTermTokens(text)) if (token.term) held.push(token.term);
    return text;
  });
  const names = new Set(held.map((term) => term.name));
  return [...held, ...draft.terms.filter((term) => !names.has(term.name))];
}

/** The terms the tokens anywhere in `value` hold, such as a block and the blocks inside it. */
export function termsIn(value: unknown): ContentTerm[] {
  const held: ContentTerm[] = [];
  mapAllStrings(value, (text) => {
    for (const token of findTermTokens(text)) if (token.term) held.push(token.term);
    return text;
  });
  return held;
}
