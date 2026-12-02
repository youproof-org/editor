import { createContext, useContext } from 'react';
import type { AddTermFormRequest } from '../../shared/types';

/**
 * Where the reference popup's "add this form" goes: the term popup of the panel
 * of `ownerId`, the entity that defines the term, opened at the request's variant
 * and case, so the form is added and saved there.
 */
export interface TermFormHost {
  addTermForm(request: AddTermFormRequest): void;
  /** Open this panel's term popup for the request. */
  openHere(request: AddTermFormRequest): void;
}

export const TermFormContext = createContext<TermFormHost | null>(null);

/** The panel's term form host, or null outside a panel. */
export function useTermFormHost(): TermFormHost | null {
  return useContext(TermFormContext);
}
