import { createContext, useContext } from 'react';

export interface LabelEditingContextValue {
  onLabelChange:      (label: string | undefined) => void;
  onClaimLabelChange: (claimLabel: string | undefined) => void;
}

export const LabelEditingContext = createContext<LabelEditingContextValue | null>(null);

export function useLabelEditingContext(): LabelEditingContextValue {
  const ctx = useContext(LabelEditingContext);
  if (!ctx) throw new Error('useLabelEditingContext used outside provider');
  return ctx;
}
