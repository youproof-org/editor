import { EditorSelection, Facet, StateEffect, StateField, Transaction, type EditorState, type TransactionSpec } from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';
import type { ContentTerm } from '../shared/types';
import { encodeTermToken, findTermTokens } from './termToken';

/** The part of a field a term popup is about: the caret it creates the term at, or the token it edits. */
export interface TermPopupRange {
  mode: 'create' | 'edit';
  from: number;
  to: number;
}

export const openTermPopup = StateEffect.define<TermPopupRange>();
export const closeTermPopup = StateEffect.define<null>();

const holdsOneTermToken = (state: EditorState, from: number, to: number): boolean => {
  const found = findTermTokens(state.sliceDoc(from, to));
  return found.length === 1 && found[0].from === 0 && found[0].to === to - from;
};

/**
 * The open term popup of a field, which follows its range through changes made
 * around it, and ends when the token it edits is gone.
 */
export const termPopupField = StateField.define<TermPopupRange | null>({
  create: () => null,
  update(session, tr) {
    if (session && tr.docChanged) {
      const from = tr.changes.mapPos(session.from, session.mode === 'edit' ? 1 : -1);
      const to = tr.changes.mapPos(session.to, session.mode === 'edit' ? -1 : 1);
      session = session.mode === 'edit' && (to <= from || !holdsOneTermToken(tr.state, from, to)) ? null : { ...session, from, to };
    }
    for (const effect of tr.effects) {
      if (effect.is(openTermPopup)) session = { ...effect.value };
      else if (effect.is(closeTermPopup)) session = null;
    }
    return session;
  },
});

/** Who opens the term popup when a token is clicked: the field that holds it. */
export const termTokenClick = Facet.define<(view: EditorView, from: number, to: number) => void, ((view: EditorView, from: number, to: number) => void) | null>({
  combine: (handlers) => handlers[0] ?? null,
});

/** The term token the caret touches, the one before it first, for opening it with F2. */
export function termTokenAtCaret(state: EditorState): { from: number; to: number } | null {
  const { main } = state.selection;
  if (!main.empty) return null;
  const tokens = findTermTokens(state.doc.toString());
  const token = tokens.find((t) => t.to === main.head) ?? tokens.find((t) => t.from === main.head);
  return token ? { from: token.from, to: token.to } : null;
}

/** The term token the selection is exactly, for opening it with Enter. */
export function selectedTermToken(state: EditorState): { from: number; to: number } | null {
  const { main } = state.selection;
  if (main.empty || !holdsOneTermToken(state, main.from, main.to)) return null;
  return { from: main.from, to: main.to };
}

/** The term the edit popup belongs to, or undefined when its token can't be read. */
export function termAtPopup(state: EditorState): ContentTerm | undefined {
  const session = state.field(termPopupField, false);
  if (!session || session.mode !== 'edit') return undefined;
  return findTermTokens(state.sliceDoc(session.from, session.to))[0]?.term;
}

function popupChange(state: EditorState, insert: string): TransactionSpec {
  const session = state.field(termPopupField, false);
  if (!session) return {};
  return {
    changes: { from: session.from, to: session.to, insert },
    selection: EditorSelection.cursor(session.from + insert.length),
    effects: closeTermPopup.of(null),
    annotations: [isolateHistory.of('full'), Transaction.userEvent.of('input.term')],
    scrollIntoView: true,
  };
}

/** Confirming the popup: the token for `term` in place of the range, as one step of the history, the caret after it. */
export function confirmTermSpec(state: EditorState, term: ContentTerm): TransactionSpec {
  return popupChange(state, encodeTermToken(term));
}

/** Deleting the term the edit popup belongs to, as one step of the history. */
export function removeTermSpec(state: EditorState): TransactionSpec {
  return state.field(termPopupField, false)?.mode === 'edit' ? popupChange(state, '') : {};
}

/** Closing the popup with nothing changed: no change, so nothing in the history. */
export function cancelTermSpec(): TransactionSpec {
  return { effects: closeTermPopup.of(null), annotations: Transaction.addToHistory.of(false) };
}
