import { Dispatch, ReactNode, SetStateAction, useMemo } from 'react';
import { LabelEditingContext } from './contexts/LabelEditingContext';
import { useLabelEditing } from './hooks/useLabelEditing';
import type { ContentObjectData } from '../shared/types';

interface Props {
  setDraft:  Dispatch<SetStateAction<ContentObjectData | null>>;
  markDirty: () => void;
  children:  ReactNode;
}

export default function LabelEditingProvider({ setDraft, markDirty, children }: Props) {
  const { handleLabelChange, handleClaimLabelChange } = useLabelEditing({ setDraft, markDirty });

  const value = useMemo(() => ({
    onLabelChange: handleLabelChange,
    onClaimLabelChange: handleClaimLabelChange,
  }), [handleLabelChange, handleClaimLabelChange]);

  return <LabelEditingContext.Provider value={value}>{children}</LabelEditingContext.Provider>;
}
