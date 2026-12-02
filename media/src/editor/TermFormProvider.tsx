import { ReactNode, useEffect, useMemo, useRef } from 'react';
import { useClient } from '../shared/clientContext';
import type { AddTermFormRequest, PanelReadyRequest, PanelReadyResponse, RequestTermFormRequest } from '../shared/types';
import { TermFormContext, type TermFormHost } from './contexts/TermFormContext';
import { useTermPopupHost } from './contexts/TermPopupContext';

interface Props {
  nodeId: string;
  children: ReactNode;
}

/**
 * Where the reference popup's "Add this form" goes. A term of the panel's own file
 * opens the term popup on its token, at the variant, with a new row for the case.
 * A term of another file goes through the host, which opens that file's panel and
 * hands the request over once the panel is ready; the panel then opens its term
 * popup the same way, and saves the form with its own save.
 *
 * The panel tells the host it is ready once its fields are on the page: this
 * provider wraps them, and a parent's effect runs after its children's.
 */
export default function TermFormProvider({ nodeId, children }: Props) {
  const client = useClient();
  const termPopup = useTermPopupHost();
  const termPopupRef = useRef(termPopup);
  termPopupRef.current = termPopup;

  const host = useMemo<TermFormHost>(() => {
    const openHere = (request: AddTermFormRequest) => {
      termPopupRef.current?.openTerm(request.termId, { variant: request.variant, caseKey: request.caseKey });
    };
    return {
      openHere,
      addTermForm(request) {
        if (request.ownerId === nodeId) {
          openHere(request);
          return;
        }
        client.request('requestTermForm', { ...request, openedFrom: nodeId } as RequestTermFormRequest).catch(console.error);
      },
    };
  }, [client, nodeId]);

  useEffect(() => {
    client.onNotification('termFormRequested', (params) => {
      const request = params as AddTermFormRequest;
      if (request.ownerId === nodeId) host.openHere(request);
    });
    client.request<PanelReadyResponse>('panelReady', { id: nodeId } as PanelReadyRequest)
      .then(({ termForm }) => { if (termForm) host.openHere(termForm); })
      .catch(console.error);
  }, [client, nodeId, host]);

  return <TermFormContext.Provider value={host}>{children}</TermFormContext.Provider>;
}
