import { useMemo, useState } from 'react';
import { useClient } from '../shared/clientContext';
import { SelectionContext } from './contexts/SelectionContext';
import { useContentObjectDraft } from './hooks/useContentObjectDraft';
import { useSaveOnCtrlS } from './hooks/useSaveOnCtrlS';
import { useEntitySelection } from './hooks/useEntitySelection';
import BlockOpsProvider from './BlockOpsProvider';
import TargetSelectionProvider from './TargetSelectionProvider';
import LabelEditingProvider from './LabelEditingProvider';
import ReferencePopupProvider from './ReferencePopupProvider';
import TermPopupProvider from './TermPopupProvider';
import TermFormProvider from './TermFormProvider';
import EntityHeader from './EntityHeader';
import { hasClaimBlock } from './labelPickerState';
import EntityBody from './EntityBody';
import { ReferenceDisplayStore, ReferenceDisplaysContext } from './referenceDisplays';
import { StandaloneContext } from './contexts/StandaloneContext';
import { standaloneOf } from './draftFields';

interface Props { nodeId: string; }

export default function NodeView({ nodeId }: Props) {
  const client = useClient();
  const [referenceDisplays] = useState(() => {
    const store = new ReferenceDisplayStore(client, nodeId);
    client.onNotification('referenceDisplaysChanged', () => store.refresh());
    return store;
  });
  const { selectedId, setSelectedId, handleSelectBlock } = useEntitySelection(nodeId);
  const {
    draft, setDraft, draftRef,
    targetObjects, setTargetObjects,
    error, setError,
    isDirty, setIsDirty, isDirtyRef,
    markDirty, loadedTermIds,
  } = useContentObjectDraft({ nodeId, setSelectedId });

  const selectionCtx = useMemo(() => ({
    selectedId,
    onSelectBlock: handleSelectBlock,
  }), [selectedId, handleSelectBlock]);

  useSaveOnCtrlS({ nodeId, draft, isDirtyRef, setIsDirty, setError });

  if (error) return <p className="msg">{error}</p>;
  if (!draft) return <p className="msg">Loading…</p>;

  return (
    <SelectionContext.Provider value={selectionCtx}>
    <StandaloneContext.Provider value={standaloneOf(draft)}>
    <ReferenceDisplaysContext.Provider value={referenceDisplays}>
    <LabelEditingProvider setDraft={setDraft} markDirty={markDirty}>
    <TargetSelectionProvider nodeId={nodeId} setDraft={setDraft} setTargetObjects={setTargetObjects} markDirty={markDirty} targetObjects={targetObjects}>
    <BlockOpsProvider draft={draft} setDraft={setDraft} markDirty={markDirty}>
    <TermPopupProvider nodeId={nodeId} draftRef={draftRef} holdsTerms={'terms' in draft} loadedTermIds={loadedTermIds}>
    <TermFormProvider nodeId={nodeId}>
    <ReferencePopupProvider nodeId={nodeId}>
      <div className="node-view">
        <div className="node-view-content">
          <EntityHeader
            nodeId={nodeId} type={draft.type} title={draft.title ?? draft.name} isDirty={isDirty}
            entityLabel={draft.type !== 'definition' && draft.type !== 'theorem' && draft.type !== 'proof' && draft.type !== 'remark' ? undefined : {
              locale: draft.locale, type: draft.type, label: draft.label, hasLabelsBlock: draft.hasLabelsBlock ?? false,
              labelVariants: draft.labelVariants, labelRegistryError: draft.labelRegistryError,
            }}
            claimLabel={draft.type === 'definition' || draft.type === 'theorem' || draft.type === 'remark' ? {
              locale: draft.locale, type: draft.type, claimLabel: draft.claimLabel,
              claimLabelVariants: draft.claimLabelVariants, labelRegistryError: draft.labelRegistryError,
              hasClaims: hasClaimBlock(draft.body),
            } : undefined}
            hasReferencesDictionary={draft.hasReferencesDictionary ?? false}
          />
          <div className="blocks">
            <EntityBody draft={draft} setDraft={setDraft} markDirty={markDirty} />
          </div>
        </div>
      </div>
    </ReferencePopupProvider>
    </TermFormProvider>
    </TermPopupProvider>
    </BlockOpsProvider>
    </TargetSelectionProvider>
    </LabelEditingProvider>
    </ReferenceDisplaysContext.Provider>
    </StandaloneContext.Provider>
    </SelectionContext.Provider>
  );
}
