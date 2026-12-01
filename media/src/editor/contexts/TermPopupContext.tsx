import { createContext, useContext } from 'react';
import type { EditorView } from '@codemirror/view';

/** What a text field asks the panel's term popup to do: create a term at the caret, or edit a token. */
export interface TermPopupRequest {
  view: EditorView;
  mode: 'create' | 'edit';
  from: number;
  to: number;
}

export interface TermPopupHost {
  /** Whether the panel's file defines terms: a definition, theorem, proof or remark. */
  holdsTerms: boolean;
  open(request: TermPopupRequest): void;
  /** The keys of the terms the file defines now. */
  fileTermNames(): string[];
  /** The ids of the terms the file had when the panel loaded it. */
  ownTermIds(): ReadonlySet<string>;
}

export const TermPopupContext = createContext<TermPopupHost | null>(null);

/** The panel's term popup, or null outside a panel. */
export function useTermPopupHost(): TermPopupHost | null {
  return useContext(TermPopupContext);
}
