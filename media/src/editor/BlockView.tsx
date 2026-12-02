import { useRef, useEffect, useState } from 'react';
import { useSelectionContext } from './contexts/SelectionContext';
import { useBlockOpsContext } from './contexts/BlockOpsContext';
import { useTermPopupHost } from './contexts/TermPopupContext';
import { referencedTerm } from './termDeletionGuard';
import { termsIn } from './termDraft';
import { referencedTermLine, retargetAdvice } from '../shared/termWords';
import NarrativeBlock     from './blocks/NarrativeBlock';
import FormulaBlock       from './blocks/FormulaBlock';
import ClaimBlock         from './blocks/ClaimBlock';
import OrderedListBlock   from './blocks/OrderedListBlock';
import UnorderedListBlock from './blocks/UnorderedListBlock';
import TypewriterBlock    from './blocks/TypewriterBlock';
import QuoteBlock         from './blocks/QuoteBlock';
import FigureBlock        from './blocks/FigureBlock';
import SubsectionBlock    from './blocks/SubsectionBlock';
import DetailsBlock       from './blocks/DetailsBlock';
import EmbedBlock         from './blocks/EmbedBlock';
import type { ContentBlock, ContentClaimBlock, TermReferenceCount } from '../shared/types';

interface Props {
  block: ContentBlock;
  onBlockChange: (updated: ContentBlock) => void;
}

const HEADER_LABEL: Record<ContentBlock['blockType'], (b: ContentBlock) => string> = {
  narrative:        () => 'Narrative Block',
  formula:          () => 'Formula Block',
  figure:           () => 'Figure Block',
  embed:            () => 'Embed Block',
  claim:            (b) => `§ Claim Block - ${(b as ContentClaimBlock).name}`,
  'ordered-list':   () => 'Ordered List Block',
  'unordered-list': () => 'Unordered List Block',
  typewriter:       () => 'Typewriter Block',
  quote:            () => 'Quote Block',
  subsection:       () => 'Subsection Block',
  details:          () => 'Details Block',
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const BLOCK_COMPONENT: Record<ContentBlock['blockType'], React.ComponentType<{ block: any; onBlockChange: any }>> = {
  narrative:        NarrativeBlock,
  formula:          FormulaBlock,
  figure:           FigureBlock,
  embed:            EmbedBlock,
  claim:            ClaimBlock,
  'ordered-list':   OrderedListBlock,
  'unordered-list': UnorderedListBlock,
  typewriter:       TypewriterBlock,
  quote:            QuoteBlock,
  subsection:       SubsectionBlock,
  details:          DetailsBlock,
};

/** One line per term in the block that other files reference, empty when the block deletes freely. */
function referencedTermLines(block: ContentBlock, referencedElsewhere: (termId: string) => TermReferenceCount | undefined): string[] {
  return termsIn(block).flatMap((term) => {
    const counts = referencedElsewhere(term.id);
    return counts ? [referencedTermLine(referencedTerm(term, counts))] : [];
  });
}

export default function BlockView({ block, onBlockChange }: Props) {
  const { selectedId, onSelectBlock }                  = useSelectionContext();
  const { moveBlock, canMoveBlock, deleteBlock }       = useBlockOpsContext();
  const termHost = useTermPopupHost();
  const blockRef = useRef<HTMLDivElement>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deletionBlocked, setDeletionBlocked] = useState<string[] | null>(null);

  const blockingLines = () => (termHost ? referencedTermLines(block, (id) => termHost.referencedElsewhere(id)) : []);
  const askToDelete = () => {
    const lines = blockingLines();
    if (lines.length > 0) setDeletionBlocked(lines);
    else setConfirmingDelete(true);
  };
  const confirmDelete = () => {
    setConfirmingDelete(false);
    const lines = blockingLines();
    if (lines.length > 0) setDeletionBlocked(lines);
    else deleteBlock(block.id);
  };

  useEffect(() => {
    if (!deletionBlocked) return;
    const close = () => setDeletionBlocked(null);
    document.addEventListener('keydown', close, true);
    document.addEventListener('mousedown', close, true);
    return () => {
      document.removeEventListener('keydown', close, true);
      document.removeEventListener('mousedown', close, true);
    };
  }, [deletionBlocked]);

  useEffect(() => {
    if (selectedId === block.id) blockRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [selectedId, block.id]);

  const Body = BLOCK_COMPONENT[block.blockType];

  return (
    <div ref={blockRef} className="block" data-block-id={block.id}
      onFocus={e => { e.stopPropagation(); onSelectBlock(block.id, block.blockType); }}>
      <div className="block-header">
        <div className="block-header-label">{HEADER_LABEL[block.blockType](block)}</div>
        <div className="block-header-actions">
          {confirmingDelete ? (
            <>
              <span className="block-action-label">Delete?</span>
              <button className="block-action-btn block-action-btn--confirm"
                onClick={confirmDelete}>Yes</button>
              <button className="block-action-btn"
                onClick={() => setConfirmingDelete(false)}>No</button>
            </>
          ) : (
            <>
              {canMoveBlock(block.id, 'up') && (
                <button className="block-action-btn" title="Move up"
                  onClick={() => moveBlock(block.id, 'up')}>▲</button>
              )}
              {canMoveBlock(block.id, 'down') && (
                <button className="block-action-btn" title="Move down"
                  onClick={() => moveBlock(block.id, 'down')}>▼</button>
              )}
              <button className="block-action-btn" title="Delete"
                onClick={askToDelete}>✕</button>
            </>
          )}
        </div>
      </div>
      {deletionBlocked && (
        <div className="block-deletion-blocked" role="alert">
          <ul>{deletionBlocked.map((line) => <li key={line}><strong>{line}</strong></li>)}</ul>
          {retargetAdvice(deletionBlocked.length, 'the block')}
        </div>
      )}
      <div className="block-content">
        <Body block={block} onBlockChange={onBlockChange} />
      </div>
    </div>
  );
}
