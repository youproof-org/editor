import {
  EditorSelection, EditorState, StateField, Transaction, type ChangeSpec, type Extension, type SelectionRange,
} from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import type { ContentTerm } from '../shared/types';
import { displayParts, encodeTermToken, findTermTokens, newTermId, termPlainText } from './termToken';
import { termPopupField, termTokenClick } from './termPopupState';
import { termCanonical } from '../shared/termWords';
import { blockedDeletionField, termDeletionGuard, type TermDeletionGuardOptions } from './termDeletionGuard';

/** What a term token shows: its display with each bold-italic part in brackets, or why it shows something else. */
export interface TermTokenView {
  state: 'rendered' | 'empty' | 'error';
  parts: { text: string; marked: boolean }[];
  reason?: string;
}

export function termTokenView(term: ContentTerm | undefined): TermTokenView {
  if (!term) return { state: 'error', parts: [{ text: 'term', marked: true }], reason: 'This term is damaged and can\'t be read.' };
  if (!term.display) {
    return {
      state: 'empty', parts: [{ text: termCanonical(term) || term.name || 'term', marked: true }],
      reason: 'This term has no display yet. Click it to fill it in.',
    };
  }
  return { state: 'rendered', parts: displayParts(term.display) };
}

/** The view as plain text, each bold-italic part in brackets. */
export function termTokenText(view: TermTokenView): string {
  return view.parts.map((part) => (part.marked ? `[${part.text}]` : part.text)).join('');
}

interface TermWidgetMarks {
  /** The term popup edits this token. */
  active: boolean;
  /** A deletion of this token was just refused. */
  blocked: boolean;
}

class TermWidget extends WidgetType {
  private readonly key: string;
  constructor(readonly view: TermTokenView, readonly marks: TermWidgetMarks = { active: false, blocked: false }) {
    super();
    this.key = JSON.stringify([view, marks]);
  }
  eq(other: TermWidget): boolean { return other.key === this.key; }
  toDOM(editor: EditorView): HTMLElement {
    const span = document.createElement('span');
    span.className = `cm-yp-term cm-yp-term-${this.view.state}${this.marks.active ? ' cm-yp-term-active' : ''}${this.marks.blocked ? ' cm-yp-term-blocked' : ''}`;
    if (this.view.reason) span.dataset.tip = this.view.reason;
    span.addEventListener('mousedown', (event) => {
      const open = editor.state.facet(termTokenClick);
      if (!open || event.button !== 0) return;
      const from = editor.posAtDOM(span);
      const token = findTermTokens(editor.state.doc.toString()).find((t) => t.from === from);
      if (!token) return;
      event.preventDefault();
      open(editor, token.from, token.to);
    });
    for (const part of this.view.parts) {
      if (!part.marked) {
        span.append(part.text);
        continue;
      }
      const mark = document.createElement('span');
      mark.className = 'cm-yp-term-mark';
      mark.textContent = `[${part.text}]`;
      span.append(mark);
    }
    return span;
  }
}

function termDecorations(state: EditorState): DecorationSet {
  const session = state.field(termPopupField, false) ?? null;
  const blocked = state.field(blockedDeletionField, false)?.tokens ?? [];
  return Decoration.set(findTermTokens(state.doc.toString()).map((token) => {
    const marks = {
      active: session?.mode === 'edit' && session.from === token.from,
      blocked: blocked.some((b) => b.from === token.from),
    };
    return Decoration.replace({ widget: new TermWidget(termTokenView(token.term), marks) }).range(token.from, token.to);
  }), true);
}

const changes = <T>(tr: Transaction, field: StateField<T>): boolean => tr.startState.field(field, false) !== tr.state.field(field, false);

const termTokenField = StateField.define<DecorationSet>({
  create: termDecorations,
  update: (decorations, tr) => (tr.docChanged || changes(tr, termPopupField) || changes(tr, blockedDeletionField)
    ? termDecorations(tr.state)
    : decorations),
  provide: (field) => [
    EditorView.decorations.from(field),
    EditorView.atomicRanges.of((view) => view.state.field(field)),
  ],
});

type Span = { from: number; to: number };

const strictlyInside = (pos: number, token: Span): boolean => token.from < pos && pos < token.to;

function clampRange(range: SelectionRange, tokens: readonly Span[], previousHead: number): SelectionRange {
  const token = (pos: number) => tokens.find((t) => strictlyInside(pos, t));
  if (range.empty) {
    const inside = token(range.head);
    if (!inside) return range;
    return EditorSelection.cursor(previousHead <= inside.from ? inside.to : inside.from);
  }
  const fromToken = token(range.from);
  const toToken = token(range.to);
  if (!fromToken && !toToken) return range;
  const from = fromToken ? fromToken.from : range.from;
  const to = toToken ? toToken.to : range.to;
  return range.anchor <= range.head ? EditorSelection.range(from, to) : EditorSelection.range(to, from);
}

/**
 * A term token is never cut: a change that starts or ends inside one is widened to
 * take the whole token, text inserted inside one goes after it, and a selection
 * that would start or end inside one is moved to its edges.
 */
const keepTermsWhole = EditorState.transactionFilter.of((tr) => {
  if (tr.docChanged) {
    const tokens = findTermTokens(tr.startState.doc.toString());
    if (tokens.length === 0) return tr;
    const changes: ChangeSpec[] = [];
    let widened = false;
    tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
      const insertion = fromA === toA;
      const from = tokens.find((t) => strictlyInside(fromA, t))?.[insertion ? 'to' : 'from'] ?? fromA;
      const to = tokens.find((t) => strictlyInside(toA, t))?.to ?? toA;
      if (from !== fromA || to !== toA) widened = true;
      changes.push({ from, to, insert: inserted });
    });
    if (!widened) return tr;
    const changeSet = tr.startState.changes(changes);
    return {
      changes: changeSet,
      selection: tr.startState.selection.map(changeSet, 1),
      scrollIntoView: tr.scrollIntoView,
      userEvent: tr.annotation(Transaction.userEvent),
      annotations: Transaction.addToHistory.of(tr.annotation(Transaction.addToHistory) ?? true),
    };
  }
  if (!tr.selection) return tr;
  const tokens = findTermTokens(tr.newDoc.toString());
  if (tokens.length === 0) return tr;
  const previous = tr.startState.selection.main.head;
  const clamped = EditorSelection.create(tr.selection.ranges.map((range) => clampRange(range, tokens, previous)), tr.selection.mainIndex);
  if (clamped.eq(tr.selection)) return tr;
  return { selection: clamped, scrollIntoView: tr.scrollIntoView, userEvent: tr.annotation(Transaction.userEvent) };
});

export interface TermTokenOptions {
  /** Whether the field can hold a term: a text field of a definition, theorem, proof or remark. */
  holdsTerms?: boolean;
  /** The keys of the terms the file defines now, wherever they are. */
  fileTermNames?: () => Iterable<string>;
  /** The ids of the terms the file had when it was loaded, which a term pasted from elsewhere must not reuse. */
  ownTermIds?: () => ReadonlySet<string>;
  /** Keep the tokens of terms other files reference from being deleted. */
  guard?: TermDeletionGuardOptions;
}

/**
 * What a pasted text's term tokens become. A token keeps its term where the field
 * can hold one and the file doesn't define its key yet; it gets a new id when it
 * came from another file. Any other is its words, since a term is inserted once.
 */
export function pastedTermText(text: string, taken: Set<string>, holdsTerms: boolean, ownIds: ReadonlySet<string>): string {
  const tokens = findTermTokens(text);
  if (tokens.length === 0) return text;
  let out = '';
  let last = 0;
  for (const token of tokens) {
    let replacement: string;
    if (!token.term) replacement = '';
    else if (!holdsTerms || taken.has(token.term.name)) replacement = termPlainText(token.term);
    else {
      taken.add(token.term.name);
      replacement = ownIds.has(token.term.id) ? text.slice(token.from, token.to) : encodeTermToken({ ...token.term, id: newTermId() });
    }
    out += text.slice(last, token.from) + replacement;
    last = token.to;
  }
  return out + text.slice(last);
}

const pastedTerms = (options: TermTokenOptions) => EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !(tr.isUserEvent('input.paste') || tr.isUserEvent('input.drop'))) return tr;
  const taken = new Set<string>(options.fileTermNames?.() ?? []);
  for (const token of findTermTokens(tr.startState.doc.toString())) if (token.term) taken.add(token.term.name);
  const ownIds = options.ownTermIds?.() ?? new Set<string>();
  const changes: ChangeSpec[] = [];
  let changed = false;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    const text = inserted.toString();
    const kept = pastedTermText(text, taken, options.holdsTerms ?? false, ownIds);
    if (kept !== text) changed = true;
    changes.push({ from: fromA, to: toA, insert: kept });
  });
  if (!changed) return tr;
  const changeSet = tr.startState.changes(changes);
  return {
    changes: changeSet,
    selection: tr.startState.selection.map(changeSet, 1),
    scrollIntoView: tr.scrollIntoView,
    userEvent: tr.annotation(Transaction.userEvent),
  };
});

/**
 * Show each term token the text holds as one atomic unit, in gold, as its display
 * with each bold-italic part in brackets, so the caret steps over it and Backspace
 * or Delete removes it whole, unless other files reference its term. A pasted
 * token whose key the file already defines, or one pasted where no term can be,
 * becomes its words.
 */
export function termTokens(options: TermTokenOptions = {}): Extension {
  return [
    termPopupField, ...(options.guard ? [termDeletionGuard(options.guard)] : []), termTokenField, keepTermsWhole, pastedTerms(options),
  ];
}
