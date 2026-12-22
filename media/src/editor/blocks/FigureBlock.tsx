import { useMemo } from 'react';
import CodeMirrorField from '../CodeMirrorField';
import Field from './Field';
import SuggestionInput from '../SuggestionInput';
import { useSelfReferenceDisplay } from '../hooks/useSelfReferenceDisplay';
import { useClient } from '../../shared/clientContext';
import type { ContentFigureBlock, GetSelfReferenceDisplaySuggestionsResponse, StandaloneKind } from '../../shared/types';
import { useStandalone } from '../contexts/StandaloneContext';
import type { SelfReferenceDisplay } from '../referenceTokens';

interface Props {
  block: ContentFigureBlock;
  onBlockChange: (updated: ContentFigureBlock) => void;
}

export default function FigureBlock(props: Props) {
  const standalone = useStandalone();
  return standalone ? <StandaloneFigureBlock {...props} standalone={standalone} /> : <ChapterFigureBlock {...props} />;
}

/**
 * A figure of a standalone item or of one of its sections. The site numbers no
 * figure there, so there is no self-reference to set and a `[*]` renders as an error.
 */
function StandaloneFigureBlock({ block, onBlockChange, standalone }: Props & { standalone: StandaloneKind }) {
  const selfReference = useMemo<SelfReferenceDisplay>(() => ({
    error: `The site numbers no figure on ${/^[aeiou]/.test(standalone) ? 'an' : 'a'} ${standalone}'s page, so it doesn't show [*] here. Write the words instead.`,
  }), [standalone]);
  return (
    <>
      <Field label="Lead-in">
        <CodeMirrorField readsReferences value={block.leadIn ?? ''} bracketAutocomplete selfReference={selfReference}
          onChange={v => onBlockChange({ ...block, leadIn: v })} />
      </Field>
      <FigureFields block={block} onBlockChange={onBlockChange} />
    </>
  );
}

function ChapterFigureBlock({ block, onBlockChange }: Props) {
  const client = useClient();
  const selfReference = useSelfReferenceDisplay(block.id, block.selfReference?.display ?? '');
  return (
    <>
      <Field label="Self-reference">
        <SuggestionInput
          className="field-input"
          value={block.selfReference?.display ?? ''}
          onChange={v => onBlockChange({
            ...block,
            selfReference: v ? { display: v } : undefined,
          })}
          fetchSuggestions={() => client.request<GetSelfReferenceDisplaySuggestionsResponse>(
            'getSelfReferenceDisplaySuggestions', {}
          ).then(d => d.suggestions)}
        />
      </Field>
      <Field label="Lead-in">
        <CodeMirrorField readsReferences value={block.leadIn ?? ''} bracketAutocomplete allowSelfReference selfReference={selfReference}
          onChange={v => onBlockChange({ ...block, leadIn: v })} />
      </Field>
      <FigureFields block={block} onBlockChange={onBlockChange} />
    </>
  );
}

function FigureFields({ block, onBlockChange }: Props) {
  return (
    <>
      <Field label="Alt">
        <input className="field-input" value={block.alt ?? ''}
          onChange={e => onBlockChange({ ...block, alt: e.target.value })} />
      </Field>
      <Field label="Caption">
        <CodeMirrorField readsReferences value={block.caption ?? ''}
          onChange={v => onBlockChange({ ...block, caption: v })} />
      </Field>
      <Field label="Source">
        <input className="field-input" value={block.src}
          onChange={e => onBlockChange({ ...block, src: e.target.value })} />
      </Field>
      <Field label="Size">
        <select className="field-input" value={block.size ?? ''}
          onChange={e => onBlockChange({ ...block, size: e.target.value || undefined })}>
          <option value="">(default)</option>
          <option value="small">small</option>
          <option value="medium">medium</option>
          <option value="large">large</option>
        </select>
      </Field>
    </>
  );
}
