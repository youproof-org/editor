import { EditorState, Prec, StateEffect, StateField, Transaction, type Extension, type StateCommand, type TransactionSpec } from '@codemirror/state';
import { EditorView, ViewPlugin, keymap, showTooltip, type Tooltip, type ViewUpdate } from '@codemirror/view';
import { historyKeymap, redo, undo } from '@codemirror/commands';
import type { ContentTerm, TermReferenceCount } from '../shared/types';
import { referencedTermLine, retargetAdvice, termCanonical, type ReferencedTerm } from '../shared/termWords';
import { findTermTokens } from './termToken';

/** How a field finds out which of its terms other files reference, and what Show references does. */
export interface TermDeletionGuardOptions {
  /** The counts of a term that references in other files name, or undefined when none do. */
  referencedElsewhere: (termId: string) => TermReferenceCount | undefined;
  showReferences: (view: EditorView, from: number, to: number) => void;
}

/** A refused change: the tokens it would have removed, and what the author is told. */
export interface BlockedDeletion {
  tokens: { from: number; to: number }[];
  lines: string[];
  advice: string;
}

export const showBlockedDeletion = StateEffect.define<BlockedDeletion>();
export const clearBlockedDeletion = StateEffect.define<null>();

/** A term's word, references and files as the message names them. */
export function referencedTerm(term: ContentTerm, counts: TermReferenceCount): ReferencedTerm {
  return { word: termCanonical(term) || term.name, references: counts.otherFiles, files: counts.fromOtherFiles.length };
}

/**
 * The tokens of terms other files reference that the change from `before` to
 * `after` removes. A token counts as kept while the text still holds a token of
 * its term, so a move or an edit in the term popup keeps it.
 */
export function removedReferencedTerms(
  before: string, after: string, referencedElsewhere: TermDeletionGuardOptions['referencedElsewhere'],
): { from: number; to: number; term: ContentTerm; counts: TermReferenceCount }[] {
  const guarded = findTermTokens(before).flatMap((token) => {
    const counts = token.term ? referencedElsewhere(token.term.id) : undefined;
    return token.term && counts ? [{ from: token.from, to: token.to, term: token.term, counts }] : [];
  });
  if (guarded.length === 0) return [];
  const kept = new Set(findTermTokens(after).flatMap((token) => (token.term ? [token.term.id] : [])));
  return guarded.filter((token) => !kept.has(token.term.id));
}

export const blockedDeletionField = StateField.define<BlockedDeletion | null>({
  create: () => null,
  update(blocked, tr) {
    for (const effect of tr.effects) {
      if (effect.is(showBlockedDeletion)) return effect.value;
      if (effect.is(clearBlockedDeletion)) return null;
    }
    return blocked && (tr.docChanged || tr.selection) ? null : blocked;
  },
});

/** What a refused change becomes: no change, the tooltip and the flash. Null when the change removes no referenced term. */
function refusal(tr: Transaction, referencedElsewhere: TermDeletionGuardOptions['referencedElsewhere']): TransactionSpec | null {
  if (!tr.docChanged) return null;
  const removed = removedReferencedTerms(tr.startState.doc.toString(), tr.newDoc.toString(), referencedElsewhere);
  if (removed.length === 0) return null;
  return {
    effects: showBlockedDeletion.of({
      tokens: removed.map(({ from, to }) => ({ from, to })),
      lines: removed.map(({ term, counts }) => referencedTermLine(referencedTerm(term, counts))),
      advice: retargetAdvice(removed.length),
    }),
  };
}

/**
 * Refuse, whole, any change the author makes that would remove the token of a
 * term other files reference: Backspace or Delete next to it, deleting or typing
 * over a selection that holds it, and cut. A change the editor makes itself, with
 * no user event, such as the panel setting the field's text, is left alone.
 */
const refuseReferencedTermDeletion = (options: TermDeletionGuardOptions) => EditorState.transactionFilter.of((tr) => {
  if (tr.annotation(Transaction.userEvent) === undefined) return tr;
  return refusal(tr, options.referencedElsewhere) ?? tr;
});

/**
 * A history command whose step is refused the same way. Undo and redo skip the
 * transaction filters, so they are checked here: an undo can take out a term that
 * another file came to reference after it was inserted.
 */
export function guardHistoryCommand(command: StateCommand, referencedElsewhere: TermDeletionGuardOptions['referencedElsewhere']): StateCommand {
  return ({ state, dispatch }) => command({
    state,
    dispatch: (tr) => {
      const refused = refusal(tr, referencedElsewhere);
      dispatch(refused ? state.update(refused) : tr);
    },
  });
}

const guardedHistory = (options: TermDeletionGuardOptions): Extension => [
  Prec.highest(keymap.of(historyKeymap.map((binding) => (binding.run
    ? { ...binding, run: guardHistoryCommand(binding.run as StateCommand, options.referencedElsewhere) }
    : binding)))),
  Prec.highest(EditorView.domEventHandlers({
    beforeinput: (event, view) => {
      const command = event.inputType === 'historyUndo' ? undo : event.inputType === 'historyRedo' ? redo : null;
      if (!command) return false;
      event.preventDefault();
      return guardHistoryCommand(command, options.referencedElsewhere)(view);
    },
  })),
];

function blockedDeletionTooltip(options: TermDeletionGuardOptions) {
  return showTooltip.compute([blockedDeletionField], (state): Tooltip | null => {
    const blocked = state.field(blockedDeletionField);
    if (!blocked) return null;
    const [first] = blocked.tokens;
    return {
      pos: first.from,
      above: true,
      create: (view) => {
        const dom = document.createElement('div');
        dom.className = 'cm-yp-term-blocked-tip';
        dom.setAttribute('role', 'alert');
        for (const line of blocked.lines) {
          const strong = document.createElement('strong');
          strong.textContent = line;
          dom.append(strong, ' ');
        }
        dom.append(blocked.advice);
        const button = document.createElement('button');
        button.className = 'cm-yp-term-blocked-show';
        button.textContent = 'Show references';
        button.addEventListener('mousedown', (event) => event.preventDefault());
        button.addEventListener('click', () => {
          const token = findTermTokens(view.state.doc.toString()).find((t) => t.from === first.from);
          view.dispatch({ effects: clearBlockedDeletion.of(null) });
          if (token) options.showReferences(view, token.from, token.to);
        });
        dom.append(button);
        return { dom };
      },
    };
  });
}

/** Close the tooltip on the next key or click anywhere, other than on its own button. */
const closeOnNextInput = ViewPlugin.fromClass(class {
  private listening = false;
  constructor(private readonly view: EditorView) { this.sync(); }
  update(_update: ViewUpdate) { this.sync(); }
  destroy() { this.stop(); }
  private readonly onInput = (event: Event) => {
    if (event.type === 'mousedown' && (event.target as Element | null)?.closest?.('.cm-yp-term-blocked-tip')) return;
    this.stop();
    this.view.dispatch({ effects: clearBlockedDeletion.of(null) });
  };
  private sync() {
    const open = this.view.state.field(blockedDeletionField, false) != null;
    if (open && !this.listening) {
      this.listening = true;
      document.addEventListener('keydown', this.onInput, true);
      document.addEventListener('mousedown', this.onInput, true);
    } else if (!open) {
      this.stop();
    }
  }
  private stop() {
    if (!this.listening) return;
    this.listening = false;
    document.removeEventListener('keydown', this.onInput, true);
    document.removeEventListener('mousedown', this.onInput, true);
  }
});

/**
 * Keep the tokens of terms other files reference: a change that would remove one
 * is refused, the token flashes, and a tooltip at it says how many references
 * where, with a button that opens the term popup on it.
 */
export function termDeletionGuard(options: TermDeletionGuardOptions): Extension {
  return [blockedDeletionField, refuseReferencedTermDeletion(options), guardedHistory(options), blockedDeletionTooltip(options), closeOnNextInput];
}
