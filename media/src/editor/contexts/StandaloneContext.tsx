import { createContext, useContext } from 'react';
import type { StandaloneKind } from '../../shared/types';

/** The standalone kind of the panel's file (see standaloneOf in draftFields.ts), or undefined. */
export const StandaloneContext = createContext<StandaloneKind | undefined>(undefined);

export function useStandalone(): StandaloneKind | undefined {
  return useContext(StandaloneContext);
}
