import { useCallback, useEffect } from 'react';
import { useClient } from '../../shared/clientContext';
import { releaseTerms } from '../termDraft';
import type {
  ContentObjectData,
  SaveContentObjectRequest,
  SaveChapterObjectRequest,
  SaveStandaloneObjectRequest,
} from '../../shared/types';

interface Params {
  nodeId:      string;
  draft:       ContentObjectData | null;
  isDirtyRef:  React.MutableRefObject<boolean>;
  setIsDirty:  (v: boolean) => void;
  setError:    (msg: string) => void;
}

export function useSaveOnCtrlS({ nodeId, draft, isDirtyRef, setIsDirty, setError }: Params) {
  const client = useClient();

  const save = useCallback((held: ContentObjectData) => {
    let d: ContentObjectData;
    try {
      d = releaseTerms(held);
    } catch (err) {
      setError((err as Error).message);
      return;
    }
    const termsToSave = 'terms' in d ? d.terms : undefined;

    let params: SaveContentObjectRequest;
    if (d.type === 'chapter') {
      params = { id: nodeId, entityType: 'chapter',
        abstract: d.abstract, prerequisiteWarning: d.prerequisiteWarning,
        prologue: d.prologue, epilogue: d.epilogue } as SaveChapterObjectRequest;
    } else if (!('body' in d)) {
      // A standalone item: the only type with neither a body nor a prerequisite warning.
      params = { id: nodeId, entityType: d.type,
        abstract: d.abstract, prologue: d.prologue, epilogue: d.epilogue } as SaveStandaloneObjectRequest;
    } else {
      const labelToSave = d.type === 'section' ? undefined : d.label;
      const claimLabelToSave = d.type === 'definition' || d.type === 'theorem' || d.type === 'remark' ? d.claimLabel : undefined;
      params = {
        id: nodeId, entityType: d.type, body: d.body,
        ...(termsToSave ? { terms: termsToSave } : {}),
        ...(labelToSave ? { label: labelToSave } : {}),
        ...(claimLabelToSave ? { claimLabel: claimLabelToSave } : {}),
      } as SaveContentObjectRequest;
    }

    client.request('saveContentObject', params)
      .then(() => {
        isDirtyRef.current = false;
        setIsDirty(false);
      })
      .catch((err: Error) => setError(err.message));
  }, [nodeId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        if (isDirtyRef.current && draft) save(draft);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [draft, save]);
}
