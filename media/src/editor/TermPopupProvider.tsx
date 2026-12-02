import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { useClient } from '../shared/clientContext';
import type { ContentObjectData, GetTermPopupDataRequest, GetTermPopupDataResponse, TermReferenceCount } from '../shared/types';
import { TermPopupContext, type TermPopupHost, type TermPopupRequest } from './contexts/TermPopupContext';
import { cancelTermSpec, openTermPopup } from './termPopupState';
import { draftTerms } from './termDraft';
import { findTermTokens } from './termToken';
import TermPopup from './TermPopup';

interface Props {
  nodeId: string;
  draftRef: React.MutableRefObject<ContentObjectData | null>;
  holdsTerms: boolean;
  /** The ids of the terms the file had when the panel loaded it. */
  loadedTermIds: ReadonlySet<string>;
  children: ReactNode;
}

/**
 * The panel's one term popup. A field opens it with the second `[`, on a click on a
 * token, with F2 or Enter, or when the sidebar selects a term; opening it for
 * another field closes the one that is open, with nothing changed. The locale's
 * case keys and the reference counts are asked for each time it opens.
 *
 * The panel also keeps the reference counts of its terms between openings, which
 * the fields check a deletion against. The host counts the files as loaded or last
 * saved, so the panel asks again whenever a file is saved or the content reloads.
 */
export default function TermPopupProvider({ nodeId, draftRef, holdsTerms, loadedTermIds, children }: Props) {
  const client = useClient();
  const [open, setOpen] = useState<{ key: number; request: TermPopupRequest } | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const [data, setData] = useState<GetTermPopupDataResponse | null>(null);
  const [dataError, setDataError] = useState<string | null>(null);
  const nextKey = useRef(0);
  const loadedRef = useRef(loadedTermIds);
  loadedRef.current = loadedTermIds;
  const fields = useRef(new Set<EditorView>());
  const savedCounts = useRef<Record<string, TermReferenceCount>>({});

  const [refreshCounts] = useState(() => {
    let latest = 0;
    const refresh = () => {
      if (!holdsTerms) return;
      const asked = ++latest;
      client.request<GetTermPopupDataResponse>('getTermPopupData', { id: nodeId } as GetTermPopupDataRequest)
        .then((loaded) => { if (asked === latest) savedCounts.current = loaded.references; })
        .catch(() => {});
    };
    client.onNotification('contentObjectUpdated', refresh);
    client.onNotification('referenceDisplaysChanged', refresh);
    return refresh;
  });
  useEffect(() => { refreshCounts(); }, [refreshCounts]);

  const host = useMemo<TermPopupHost>(() => {
    const openPopup = (request: TermPopupRequest) => {
      const current = openRef.current?.request;
      if (current && current.view !== request.view && current.view.dom.isConnected) current.view.dispatch(cancelTermSpec());
      const key = nextKey.current++;
      setData(null);
      setDataError(null);
      client.request<GetTermPopupDataResponse>('getTermPopupData', { id: nodeId } as GetTermPopupDataRequest)
        .then((loaded) => {
          savedCounts.current = loaded.references;
          if (openRef.current?.key === key) setData(loaded);
        })
        .catch((err: Error) => { if (openRef.current?.key === key) setDataError(err.message); });
      setOpen({ key, request });
    };
    return {
      holdsTerms,
      open: openPopup,
      openTerm(termId, focus) {
        for (const view of fields.current) {
          const token = findTermTokens(view.state.doc.toString()).find((t) => t.term?.id === termId);
          if (!token) continue;
          view.focus();
          view.dispatch({
            selection: EditorSelection.range(token.from, token.to),
            effects: [EditorView.scrollIntoView(token.from, { y: 'center' }), openTermPopup.of({ mode: 'edit', from: token.from, to: token.to })],
          });
          openPopup({ view, mode: 'edit', from: token.from, to: token.to, ...(focus ? { focus } : {}) });
          return true;
        }
        return false;
      },
      registerField(view) {
        fields.current.add(view);
        return () => { fields.current.delete(view); };
      },
      fileTermNames: () => draftTerms(draftRef.current).map((term) => term.name),
      ownTermIds: () => loadedRef.current,
      referencedElsewhere(termId) {
        const counts = savedCounts.current[termId];
        return counts && counts.otherFiles > 0 ? counts : undefined;
      },
    };
  }, [client, nodeId, holdsTerms]);

  const closeOpen = useCallback((key: number) => setOpen((current) => (current?.key === key ? null : current)), []);

  return (
    <TermPopupContext.Provider value={host}>
      {children}
      {open && createPortal(
        <TermPopup key={open.key} request={open.request} data={data} dataError={dataError}
          fileTermNames={host.fileTermNames} onClose={() => closeOpen(open.key)} />,
        document.body,
      )}
    </TermPopupContext.Provider>
  );
}
