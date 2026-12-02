import { createContext, useContext } from 'react';
import type { EditorView } from '@codemirror/view';
import type { TermReferenceCount } from '../../shared/types';

/** Where the popup starts when it opens to add a form: the variant opened, with a new row for the case. */
export interface TermPopupFocus {
  variant: string;
  caseKey: string;
}

/** What a text field asks the panel's term popup to do: create a term at the caret, or edit a token. */
export interface TermPopupRequest {
  view: EditorView;
  mode: 'create' | 'edit';
  from: number;
  to: number;
  focus?: TermPopupFocus;
}

export interface TermPopupHost {
  /** Whether the panel's file defines terms: a definition, theorem, proof or remark. */
  holdsTerms: boolean;
  open(request: TermPopupRequest): void;
  /** Open the popup on the token of the term `termId`, in whichever of the panel's fields holds it. False when none does. */
  openTerm(termId: string, focus?: TermPopupFocus): boolean;
  /** A text field of the panel, until the returned function is called. */
  registerField(view: EditorView): () => void;
  /** The keys of the terms the file defines now. */
  fileTermNames(): string[];
  /** The ids of the terms the file had when the panel loaded it. */
  ownTermIds(): ReadonlySet<string>;
  /** The counts of a term of the file that references in other files name, as last saved, or undefined when none do. */
  referencedElsewhere(termId: string): TermReferenceCount | undefined;
}

export const TermPopupContext = createContext<TermPopupHost | null>(null);

/** The panel's term popup, or null outside a panel. */
export function useTermPopupHost(): TermPopupHost | null {
  return useContext(TermPopupContext);
}
