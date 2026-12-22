import { Dispatch, SetStateAction, useCallback, useLayoutEffect, useRef } from 'react';
import {
  moveBlock as moveBlockInArray,
  canMoveBlock as canMoveBlockInArray,
  deleteBlock as deleteBlockInArray,
} from '../blocks/blockMove';
import { captureBlockRects, runFlipFromRects } from '../flipAnimation';
import { blockFieldsOf, blocksOf } from '../draftFields';
import type { ContentObjectData } from '../../shared/types';

interface Params {
  draft:     ContentObjectData | null;
  setDraft:  Dispatch<SetStateAction<ContentObjectData | null>>;
  markDirty: () => void;
}

export function useBlockOps({ draft, setDraft, markDirty }: Params) {
  const flipPendingRef = useRef<Map<string, DOMRect> | null>(null);

  useLayoutEffect(() => {
    const oldRects = flipPendingRef.current;
    if (!oldRects) return;
    flipPendingRef.current = null;
    runFlipFromRects(oldRects);
  });

  const handleMoveBlock = useCallback((blockId: string, direction: 'up' | 'down') => {
    flipPendingRef.current = captureBlockRects();
    setDraft(prev => {
      if (!prev) return prev;
      for (const f of blockFieldsOf(prev)) {
        const next = moveBlockInArray(blocksOf(prev, f), blockId, direction);
        if (next) return { ...prev, [f]: next };
      }
      return prev;
    });
    markDirty();
  }, [markDirty]);

  const prepareLayoutAnimation = useCallback(() => {
    flipPendingRef.current = captureBlockRects();
  }, []);

  const handleDeleteBlock = useCallback((blockId: string) => {
    flipPendingRef.current = captureBlockRects();
    setDraft(prev => {
      if (!prev) return prev;
      for (const f of blockFieldsOf(prev)) {
        const next = deleteBlockInArray(blocksOf(prev, f), blockId);
        if (next) return { ...prev, [f]: next };
      }
      return prev;
    });
    markDirty();
  }, [markDirty]);

  const canMoveBlockHere = useCallback((blockId: string, direction: 'up' | 'down') => {
    if (!draft) return false;
    return blockFieldsOf(draft).some((f) => canMoveBlockInArray(blocksOf(draft, f), blockId, direction));
  }, [draft]);

  return { handleMoveBlock, handleDeleteBlock, canMoveBlockHere, prepareLayoutAnimation };
}
