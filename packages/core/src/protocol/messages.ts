import type { Json, JsonObject } from './jsonrpc';
import type { SduxNode } from '../schema/node';
import type { PatchOp } from '../schema/patch';

/** Protocol version, `major.minor`. Peers must share the major version. */
export const PROTOCOL_VERSION = '1.0';

/** Namespace reserved for framework methods in both directions. */
export const SDUX_NAMESPACE = 'sdux';

/** Methods the host serves to extensions. */
export const HostMethod = {
  Handshake: 'sdux.handshake',
  Render: 'sdux.render',
  Update: 'sdux.update',
  /** Change parts of the tree on a surface, addressed by node id. */
  Patch: 'sdux.patch',
  Dispose: 'sdux.dispose',
  Navigate: 'sdux.navigate',
  Notify: 'sdux.notify',
  GetToken: 'sdux.getToken',
  /** Open a dialog or aside showing a partial. */
  Open: 'sdux.open',
  /** Ask the portal, or another extension, for something the user has to answer. Answered when they have. */
  Ask: 'sdux.ask',
  /** Close an overlay this extension opened, or one it is the content of. */
  Close: 'sdux.close',
  /** Ask about another extension: whether it is in the portal, whether it has registered a link. */
  Lookup: 'sdux.lookup',
  /** Notification: say when another extension is added, removed, replaced, or changes its links. */
  Watch: 'sdux.watch',
  /** Notification: this extension registered a link after it was asked for them. */
  LinksChanged: 'sdux.linksChanged',
  /** Notification: a message for whoever is listening to one of this extension's channels. */
  ChannelSend: 'sdux.channelSend',
  /** Notification: the extension is done with a channel. */
  ChannelClose: 'sdux.channelClose',
} as const;

/** `dialog` is modal: the page waits. `aside` sits beside the page, which stays usable. */
export type OverlayKind = 'dialog' | 'aside';
export type OverlaySize = 'sm' | 'md' | 'lg';

/** The token resource that stands for the asking extension's own backend. */
export const SELF_TOKEN = 'self';

/** Methods every extension serves to the host (implemented by the SDK). */
export const ExtensionMethod = {
  Ping: 'sdux.ping',
  /** Notification sent just before the host tears the extension down. */
  Shutdown: 'sdux.shutdown',
  /** Request: the portal is now at a URL inside this extension's mount. */
  Route: 'sdux.route',
  /** Notification: the portal moved to a URL another extension (or nobody) owns. */
  Leave: 'sdux.leave',
  /** Request: which of its routes this extension has named for others to link to. Asked only when somebody wants to know. */
  Links: 'sdux.links',
  /** Notification: an extension this one asked about was added, removed or replaced, or changed its links. */
  ExtensionChanged: 'sdux.extensionChanged',
  /** Request: another extension embedded one of this extension's partials. */
  Partial: 'sdux.partial',
  /** Notification: an embedded partial was removed; its surface is gone. */
  PartialDisposed: 'sdux.partialDisposed',
  /** Notification to the opener: an overlay it opened is gone. */
  Closed: 'sdux.closed',
  /** Notification: a portal component started listening to a channel. */
  ChannelOpen: 'sdux.channelOpen',
  /** Notification: nothing in the portal is listening to a channel any more. */
  ChannelClosed: 'sdux.channelClosed',
  /** Notification: a message from a portal component. Only sent on a `write` channel. */
  ChannelMessage: 'sdux.channelMessage',
} as const;

export type HandshakeParams = {
  protocolVersion: string;
  sdk?: string;
  /** Whether this extension takes bytes as channel data. Absent from SDKs that predate it. */
  binary?: boolean;
};
export type HandshakeResult = {
  protocolVersion: string;
  /** The id the host knows this extension by. Its methods live under `<extensionId>.*`. */
  extensionId: string;
  /** Component types the portal can render. Empty means "not advertised". */
  components: string[];
  /** The contract version of each advertised type the portal has a definition for. */
  componentVersions: Record<string, number>;
  /** `format` names the portal can check in form schemas. Others are ignored, not rejected. */
  formats: string[];
  /** Surfaces this extension may render into. */
  surfaces: string[];
  /** Portal-defined information about the environment, such as theme or locale. */
  metadata: Json;
  /** The kinds of overlay the portal can show. Empty means none. */
  overlays: OverlayKind[];
  /** The channel protocols the portal's components speak. Empty means none. */
  channels: string[];
  /** Whether the host takes `sdux.patch`. Absent from hosts that predate it. */
  patch?: boolean;
  /** Whether the host takes and relays bytes as channel data. Absent from hosts that predate it. */
  binary?: boolean;
  /**
   * What this extension could call when it connected, each with its contract
   * version (1 where there is no contract): the portal's own methods, and
   * methods of other extensions that its manifest requires and theirs permits.
   */
  methods: Record<string, number>;
  /** The token resources this extension may ask for with `sdux.getToken`. */
  tokens: {
    /** By resource name. `origins`, if given, is where that token is meant to be sent. */
    resources: Record<string, { origins?: string[] }>;
    /** The resource used when none is named. */
    default?: string;
  };
};

/** `resource` is `self`, a shared resource the extension's manifest requires, or omitted for the portal's default. */
export type TokenParams = { resource?: string; scopes?: string[]; forceRefresh?: boolean };
export type TokenResult = {
  token: string;
  /** How to present the token: `Authorization: <tokenType> <token>`. Normally `Bearer`. */
  tokenType: string;
  /** Milliseconds since the epoch. */
  expiresAt: number;
  scopes: string[];
};

export type RenderParams = { surface: string; tree: SduxNode };
/** At least one of `props` (shallow-merged) and `context` (replaced) must be given. */
export type UpdateParams = { surface: string; id: string; props?: JsonObject; context?: JsonObject };
/** `ops` are applied in order, all or none. The result is checked as a render of the whole tree would be. */
export type PatchParams = { surface: string; ops: PatchOp[] };
export type DisposeParams = { surface: string };
/**
 * `to` is relative to the extension's mount (`invoices/7`), an absolute
 * portal path (`/customers/42`) or an external URL. `state` comes back with
 * the route, and only if the destination is the requesting extension.
 */
export type NavigateParams = { to: string; state?: Json; replace?: boolean };
/** Sent with `sdux.route`. `path` is the part of the URL below the extension's mount. */
export type RouteRequest = { path: string; query: Record<string, string>; state: Json };
/**
 * Sent with `sdux.partial`. `surface` is a private surface created for this
 * one embedding; the extension renders and updates the partial through it.
 */
export type PartialRequest = {
  surface: string;
  /**
   * The partial the host authorised, exactly as the extension registered it.
   * Only that handler may answer. Absent when the extension asked for one of
   * its own partials, which needs no grant.
   */
  pattern?: string;
  path: string;
  query: Record<string, string>;
  /** The extension that embedded the partial or opened the overlay. */
  embedder: string;
  /** Set when the partial is the content of an overlay rather than a slot in a page. */
  overlay?: OverlayKind;
  /** Set when the content is to answer another extension's ask. Then `path` means nothing. */
  ask?: { name: string; params?: Json };
};
/**
 * `route` names a partial of `extension`, or of the caller when omitted. The
 * result's `overlay` identifies it from then on, and is also the surface the
 * content is rendered through.
 */
export type OpenParams = { kind: OverlayKind; route: string; extension?: string; title?: string; size?: OverlaySize };
export type OpenResult = { overlay: string };
export type CloseParams = { overlay: string; value?: Json };
/** Sent with `sdux.closed`. `dismissed` means the user or the portal closed it, not the extensions involved. */
export type ClosedParams = { overlay: string; dismissed: boolean; value?: Json };
/** What a channel message carries: text, or bytes where both ends said at handshake that they take them. */
export type ChannelData = string | Uint8Array;

/**
 * Sent with every channel method. Bytes are the one thing in the protocol
 * that is not JSON: they cross as a `Uint8Array`, which `postMessage` copies
 * as it is.
 */
export type ChannelParams = { channel: string; data?: ChannelData };

/** True for a `Uint8Array`, whichever realm made it. */
export function isBytes(value: unknown): value is Uint8Array {
  return ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === '[object Uint8Array]';
}
/** Why a page or partial has nothing to show. The portal draws each in its own way. */
export type OutcomeStatus = 'notFound' | 'forbidden' | 'error';
/**
 * What a route or partial handler says when it cannot show what was asked
 * for. `message` is for the user: plain text, shown by the portal next to
 * its own wording. `{ notFound: true }` is short for `{ status: 'notFound' }`.
 */
export type Outcome = { notFound?: boolean; status?: OutcomeStatus; message?: string };
export type PartialResult = Outcome;
/** What a route handler may tell the portal. */
/** One step of the trail to a page, outermost first. `href` is a link as `sdux.link` takes one; the last usually has none. */
export type Breadcrumb = { label: string; href?: string };
export type RouteResult = Outcome & {
  title?: string;
  /** Where this page sits within the extension, for the portal to show after its own trail to the extension. */
  breadcrumbs?: Breadcrumb[];
};
export type NotifyLevel = 'info' | 'success' | 'warning' | 'error';
export type NotifyParams = { message: string; level?: NotifyLevel; title?: string };

/** What an extension receives when the host invokes one of its actions. */
export type ActionInvocation = {
  /** The `params` the extension put on the action descriptor. */
  params: Json;
  /** Payload supplied by the portal component, e.g. `{ tab: 'usage' }`. */
  event: Json;
  /** Merged `context` of the node that fired the action and its ancestors. Empty if none was set. */
  context: JsonObject;
};

/**
 * Bootstrap messages exchanged on `window` before the dedicated port exists.
 * They carry nothing sensitive: the extension announces it is listening and
 * the host answers with a transferred MessagePort.
 */
export type BootstrapReady = { sdux: 'ready'; v: 1 };
export type BootstrapConnect = { sdux: 'connect'; v: 1 };
/** Sent by the portal's own bootstrap page when it could not start an extension's script. */
export type BootstrapFailed = { sdux: 'failed'; v: 1; reason?: string };

function isBootstrap(value: unknown, kind: string): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { sdux?: unknown }).sdux === kind &&
    (value as { v?: unknown }).v === 1
  );
}
export const isBootstrapReady = (value: unknown): value is BootstrapReady => isBootstrap(value, 'ready');
export const isBootstrapFailed = (value: unknown): value is BootstrapFailed => isBootstrap(value, 'failed');
export const isBootstrapConnect = (value: unknown): value is BootstrapConnect => isBootstrap(value, 'connect');

export function isCompatibleVersion(theirs: string, ours: string = PROTOCOL_VERSION): boolean {
  const major = (v: string) => /^(\d+)\.\d+$/.exec(v)?.[1];
  const a = major(theirs);
  return a !== undefined && a === major(ours);
}
