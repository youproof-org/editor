import { Dispatch, SetStateAction, useCallback } from 'react';
import type { ContentObjectData } from '../../shared/types';

interface Params {
  setDraft:  Dispatch<SetStateAction<ContentObjectData | null>>;
  markDirty: () => void;
}

export function useLabelEditing({ setDraft, markDirty }: Params) {
  const handleLabelChange = useCallback((label: string | undefined) => {
    setDraft(prev => {
      if (!prev || (prev.type !== 'definition' && prev.type !== 'theorem' && prev.type !== 'proof' && prev.type !== 'remark')) return prev;
      const { label: _previous, ...rest } = prev;
      return label === undefined ? rest : { ...rest, label };
    });
    markDirty();
  }, [markDirty]);

  const handleClaimLabelChange = useCallback((claimLabel: string | undefined) => {
    setDraft(prev => {
      if (!prev || (prev.type !== 'definition' && prev.type !== 'theorem' && prev.type !== 'remark')) return prev;
      const { claimLabel: _previous, ...rest } = prev;
      return claimLabel === undefined ? rest : { ...rest, claimLabel };
    });
    markDirty();
  }, [markDirty]);

  return { handleLabelChange, handleClaimLabelChange };
}
