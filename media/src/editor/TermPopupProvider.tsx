import { ReactNode, useCallback, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useClient } from '../shared/clientContext';
import type { ContentObjectData, GetTermPopupDataRequest, GetTermPopupDataResponse } from '../shared/types';
import { TermPopupContext, type TermPopupHost, type TermPopupRequest } from './contexts/TermPopupContext';
import { cancelTermSpec } from './termPopupState';
import { draftTerms } from './termDraft';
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

  const host = useMemo<TermPopupHost>(() => ({
    holdsTerms,
    open(request) {
      const current = openRef.current?.request;
      if (current && current.view !== request.view && current.view.dom.isConnected) current.view.dispatch(cancelTermSpec());
      const key = nextKey.current++;
      setData(null);
      setDataError(null);
      client.request<GetTermPopupDataResponse>('getTermPopupData', { id: nodeId } as GetTermPopupDataRequest)
        .then((loaded) => { if (openRef.current?.key === key) setData(loaded); })
        .catch((err: Error) => { if (openRef.current?.key === key) setDataError(err.message); });
      setOpen({ key, request });
    },
    fileTermNames: () => draftTerms(draftRef.current).map((term) => term.name),
    ownTermIds: () => loadedRef.current,
  }), [client, nodeId, holdsTerms]);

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
