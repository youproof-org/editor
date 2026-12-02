import type { AddTermFormRequest } from '../protocol/contentTypes';

/**
 * The "add this form" requests on their way to the panel of the entity that
 * defines the term. Webviews can't reach each other, so the asking panel sends the
 * request to the host, which hands it to the owner's panel once that panel says it
 * is ready (`panelReady`), and at once when it already has. A panel holds one
 * request at a time, the latest, since each opens the term popup over the last.
 * A held request is dropped when its panel closes before it is ready.
 */
export class TermFormRequests {
  private readonly _ready = new Set<string>();
  private readonly _held = new Map<string, AddTermFormRequest>();

  constructor(private readonly _deliver: (ownerId: string, request: AddTermFormRequest) => void) {}

  request(request: AddTermFormRequest): void {
    if (this._ready.has(request.ownerId)) this._deliver(request.ownerId, request);
    else this._held.set(request.ownerId, request);
  }

  /** The panel is ready: what was held for it, which it now takes. */
  panelReady(ownerId: string): AddTermFormRequest | null {
    this._ready.add(ownerId);
    const held = this._held.get(ownerId) ?? null;
    this._held.delete(ownerId);
    return held;
  }

  panelClosed(ownerId: string): void {
    this._ready.delete(ownerId);
    this._held.delete(ownerId);
  }
}
