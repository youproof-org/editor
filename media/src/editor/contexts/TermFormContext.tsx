import { createContext, useContext } from 'react';
import type { AddTermFormRequest } from '../referencePopupModel';

/**
 * Where the reference popup's "add this form" goes: the term popup, opened at the
 * request's variant and case. When the term belongs to another entity, the
 * reference popup has already opened that entity's panel, and the request names
 * it in `ownerId`, so the form is added and saved there.
 */
export interface TermFormHost {
  addTermForm(request: AddTermFormRequest): void;
}

export const TermFormContext = createContext<TermFormHost | null>(null);

/** The panel's term form host, or null while nothing provides one. */
export function useTermFormHost(): TermFormHost | null {
  return useContext(TermFormContext);
}
