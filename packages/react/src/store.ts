import type { OutcomeStatus, ResourceRef } from '@sduxio/core';
import type { ExtensionManifest, ExtensionStatus, OverlayState, RouteCrumb, SduxHost } from '@sduxio/core/host';

/** Where the portal is, as the host last reported it. */
export interface SduxRouteState {
  /** The portal URL, or undefined before the first navigation. */
  url?: string;
  /** The extension that owns the URL. Undefined when nothing is mounted there. */
  extensionId?: string;
  /** The owner has not answered for this URL yet. */
  pending: boolean;
  /** The owner said it has nothing at this URL. */
  notFound: boolean;
  /** The title the owner gave the page. */
  title?: string;
  /** The owner's trail to the page, outermost first, each step with the portal URL it links to if any. */
  breadcrumbs?: RouteCrumb[];
  /**
   * Set when there is no page to show: `notFound`, `forbidden` (the owner
   * says the user may not see it) or `error` (the owner failed, or said it
   * could not load it). Draw your own page for each.
   */
  status?: OutcomeStatus;
  /** What the owner said about that, for the user. Plain text. */
  message?: string;
  /** The resource the URL named, when it is a resource address nobody could be found for. */
  resource?: ResourceRef;
  /** What went wrong when the owner failed, for a developer. Not for showing to users. */
  error?: string;
}

export interface SduxExtensionInfo {
  manifest: ExtensionManifest;
  status: ExtensionStatus;
}

/**
 * Turns a host's events into snapshots React can subscribe to. The host hands
 * out fresh arrays from `list()` and `overlays()`, which `useSyncExternalStore`
 * cannot use directly; this keeps one value per kind until it really changes.
 */
export class HostStore {
  private readonly listeners = new Set<() => void>();
  private readonly overlayMap = new Map<string, OverlayState>();
  private overlayList: OverlayState[] = [];
  private extensionList: SduxExtensionInfo[] = [];
  private routeState: SduxRouteState;

  constructor(readonly host: SduxHost) {
    for (const overlay of host.overlays()) this.overlayMap.set(overlay.id, overlay);
    this.overlayList = [...this.overlayMap.values()];
    const location = host.location;
    this.routeState = { pending: false, notFound: false, ...(location ? { url: location.url } : {}) };
    if (location?.extensionId !== undefined) this.routeState.extensionId = location.extensionId;

    const emit = () => this.emit();
    host.on('render', emit);
    host.on('dispose', emit);
    host.on('status', emit);
    host.on('unregistered', emit);
    host.on('route', ({ url, extensionId, resource }) => {
      this.routeState = {
        url,
        pending: extensionId !== undefined,
        notFound: false,
        ...(extensionId === undefined ? {} : { extensionId }),
        ...(resource === undefined ? {} : { resource }),
      };
      emit();
    });
    host.on('routed', ({ url, title, notFound, status, message, error, breadcrumbs }) => {
      if (url !== this.routeState.url) return;
      const { title: _title, error: _error, breadcrumbs: _breadcrumbs, status: _status, message: _message, ...rest } = this.routeState;
      this.routeState = {
        ...rest,
        pending: false,
        notFound,
        ...(title === undefined ? {} : { title }),
        ...(status === undefined ? {} : { status }),
        ...(message === undefined ? {} : { message }),
        ...(error === undefined ? {} : { error }),
        ...(breadcrumbs === undefined ? {} : { breadcrumbs }),
      };
      emit();
    });
    host.on('overlay', (overlay) => {
      this.overlayMap.set(overlay.id, overlay);
      this.overlayList = [...this.overlayMap.values()];
      emit();
    });
    host.on('overlayClosed', ({ id }) => {
      if (!this.overlayMap.delete(id)) return;
      this.overlayList = [...this.overlayMap.values()];
      emit();
    });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  route = (): SduxRouteState => this.routeState;
  overlays = (): OverlayState[] => this.overlayList;

  extensions = (): SduxExtensionInfo[] => {
    const next = this.host.list();
    const same =
      next.length === this.extensionList.length &&
      next.every((entry, index) => entry.manifest === this.extensionList[index]!.manifest && entry.status === this.extensionList[index]!.status);
    if (!same) this.extensionList = next;
    return this.extensionList;
  };

  private emit(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

const stores = new WeakMap<SduxHost, HostStore>();

/** One store per host, created the first time React asks about it. */
export function storeFor(host: SduxHost): HostStore {
  let store = stores.get(host);
  if (!store) stores.set(host, (store = new HostStore(host)));
  return store;
}
