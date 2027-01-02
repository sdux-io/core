import { ErrorCode, RpcError } from '../protocol/errors';
import { splitMethod, type Json, type JsonObject } from '../protocol/jsonrpc';
import {
  ExtensionMethod,
  HostMethod,
  PROTOCOL_VERSION,
  SDUX_NAMESPACE,
  isBytes,
  isCompatibleVersion,
  type ActionInvocation,
  type ChannelData,
  type ChannelParams,
  type ClosedParams,
  type HandshakeResult,
  type OutcomeStatus,
  type OverlayKind,
  type OverlaySize,
  type NotifyLevel,
  type PartialRequest,
  type RouteRequest,
} from '../protocol/messages';
import { RpcPeer } from '../rpc/peer';
import type { Transport } from '../transport/types';
import type { PartialStatus } from '../schema/components';
import { ComponentCatalog, type AnyComponentDefinition } from '../schema/definition';
import { BUILTIN_FORMATS } from '../schema/json-schema';
import { compileAsk, type AnyAskDefinition, type AskParamsOf, type AskValueOf } from '../schema/ask';
import { compileMethod, type AnyMethodDefinition, type Contract, type MethodContract, type ParamsArgs, type ParamsOf, type ResultOf } from '../schema/method';
import { applyPatch } from '../schema/patch';
import { findNode, isAction, isChannel, resolveContext, type ChannelMode, type SduxAction, type SduxChannel, type SduxNode } from '../schema/node';
import { DEFAULT_TREE_LIMITS, validateContext, validateProps, validateTree, type TreeLimits } from '../schema/validate';
import { createIframeConnector, type Connection, type Connector } from './connector';
import { Emitter } from './emitter';
import { decideAsk, decideCall, decideEmbed, findUnmetRequirements, requiresEmbed, type UnmetRequirement } from './grants';
import { validateManifest, type ExtensionManifest } from './manifest';
import { RateLimiter } from './rate-limit';
import { readAnswers, type AnswerInfo, type AskResult } from '../protocol/ask';
import { extensionLink, isExtensionLink, parseExtensionLink, readLinks, type ExtensionLink, type LinkParams, type LookupResult } from '../protocol/link';
import { compilePattern } from '../protocol/pattern';
import { classifyLink, linkPath, parsePortalUrl, pathWithin, type LinkTarget } from './routing';
import { TokenBroker, type TokenOptions } from './tokens';

export type ExtensionStatus = 'registered' | 'loading' | 'active' | 'failed' | 'unloaded';

export type HostEvents = {
  /**
   * A surface has a new tree. `updatedId` is set when it came from
   * `sdux.update`, and `patchedIds` when it came from `sdux.patch`: the nodes
   * that changed, or under which something did. Either way `tree` is whole.
   */
  render: { extensionId: string; surface: string; tree: SduxNode; updatedId?: string; patchedIds?: string[] };
  /** A surface was cleared, by the extension or because it was unloaded. */
  dispose: { extensionId: string; surface: string };
  /**
   * An extension asked to go somewhere. Nothing has happened yet: the portal
   * decides, updates its address bar and calls `host.navigate(target.url)`.
   * `state` is present only when the extension is navigating within itself.
   */
  navigate: { extensionId: string; to: string; target: LinkTarget; replace: boolean; state?: Json };
  /** The portal is now at `url`. `extensionId` is its owner; absent means no extension is mounted there. */
  route: { url: string; extensionId?: string; path?: string; link?: ExtensionLink };
  /** The owner has handled the route (or failed to). Not emitted for navigations that were superseded. */
  routed: RouteOutcome;
  /** An extension was taken out of the registry. (One being added is a `status` event: `registered`.) */
  unregistered: { extensionId: string };
  /**
   * It is now known which links an extension has, or they changed. Whatever
   * shows `extension:` links is worth drawing again.
   */
  links: { extensionId: string };
  notify: { extensionId: string; message: string; level: NotifyLevel; title?: string };
  status: { extensionId: string; status: ExtensionStatus; reason?: string };
  /**
   * An overlay was opened or its content changed. Draw it (again) from this
   * state: the frame, title and attribution are the portal's to draw, the
   * tree is the content. Everything in the tree belongs to `extensionId`.
   */
  overlay: OverlayState;
  /** An overlay is gone. Remove it. */
  overlayClosed: { id: string; kind: OverlayKind; extensionId: string; openedBy: string; dismissed: boolean };
  /** An extension asked the portal or another extension for something, and the answer is being waited for. */
  ask: AskState;
  /** That is over: answered, or dismissed. What was answered is not said. */
  askClosed: AskState & { dismissed: boolean };
  /** An extension sent something the host rejected. Useful for diagnostics. */
  violation: { extensionId: string; method: string; error: RpcError };
  /**
   * A message crossed the boundary: `in` from the extension, `out` to it.
   * For diagnostics only. `message` is what was on the wire, unchecked when
   * it came from the extension, and may hold tokens the portal issued: do
   * not log it anywhere that outlives the session.
   */
  message: { extensionId: string; direction: 'in' | 'out'; message: unknown };
};

/** What a portal offers: see `host.describe()`. */
export interface HostDescription {
  protocolVersion: string;
  surfaces: string[];
  components: string[];
  componentVersions: Record<string, number>;
  /** Portal methods registered with `host.expose`. */
  methods: string[];
  /** What the portal answers with `host.answer`. */
  asks: string[];
  overlays: OverlayKind[];
  channels: string[];
  /** Shared token resources the portal defines. */
  tokens: string[];
}

export type HostMethodHandler = (
  params: Json | undefined,
  context: { extensionId: string },
) => Json | undefined | void | Promise<Json | undefined | void>;

/** An ask nobody has answered yet. */
export interface AskState {
  id: string;
  /** What is asked for: the definition's name. */
  name: string;
  /** The extension that asked. */
  askedBy: string;
  /** The extension that was asked, whose answer is given in an overlay. Absent when it is the portal. */
  answeredBy?: string;
}

export interface AskContext {
  /** The extension that asked. Show its name from your own manifest data, so the user knows who will get the answer. */
  askedBy: string;
  /**
   * Aborts when the answer is no longer wanted: the user went to another
   * page, or the extension stopped or left the screen. Close what you opened.
   */
  signal: AbortSignal;
}

/** Shows whatever the user answers with. Resolves to their answer, or to undefined if they gave none. */
export type AskHandler<D extends AnyAskDefinition = AnyAskDefinition> = (
  params: AskParamsOf<D>,
  context: AskContext,
) => AskValueOf<D> | undefined | Promise<AskValueOf<D> | undefined>;

/** How many asks may be open at once across the portal. One extension may have one. */
const MAX_OPEN_ASKS = 3;

interface OpenAsk extends AskState {
  seq: number;
  release: (() => void) | undefined;
  /** Stop waiting: close what was shown for it, and tell the extension it was dismissed. */
  cancel: () => void;
}

/** Something an extension said it answers, made ready to use. */
interface ExtensionAnswer {
  contract: Contract;
  version: number;
  title?: string;
  frame: OverlayKind;
  size?: OverlaySize;
}

/** What others can use of an extension by name, as it last said. */
interface Registered {
  links: Map<string, string>;
  answers: Map<string, ExtensionAnswer>;
  /** The answers as they arrived, to tell whether they changed. */
  said: string;
}

/** A dialog or aside as the portal should currently show it. */
export interface OverlayState {
  id: string;
  kind: OverlayKind;
  /** The extension whose partial is the content. Actions in `tree` go to it. */
  extensionId: string;
  /** The extension that asked for the overlay. Often the same one. */
  openedBy: string;
  /** Plain text supplied by the opener. Show it as text, alongside who it is from. */
  title?: string;
  size?: OverlaySize;
  status: PartialStatus;
  /** What the content's owner said about a `notFound`, `forbidden` or `error` status, for the user. Plain text. */
  message?: string;
  /** What went wrong, for a developer. Not for showing to users. */
  error?: string;
  /** Present once `status` is `ready`. */
  tree?: SduxNode;
}

/**
 * The portal's end of a channel an extension put in a tree. A component gets
 * one from `host.channel` and listens for as long as it is on screen.
 */
export interface HostChannel {
  readonly id: string;
  readonly extensionId: string;
  readonly protocol: string;
  readonly mode: ChannelMode;
  /** True once the extension closed the channel or stopped running. Nothing more will arrive. */
  readonly closed: boolean;
  /**
   * Listen for the extension's messages. The extension is told the channel is
   * open each time a listener arrives where there was none, and closed a
   * moment after the last one leaves. Returns a function that stops listening.
   */
  /**
   * Whether bytes can be sent as they are: the extension said at handshake
   * that it takes them. False while it is not running.
   */
  readonly binary: boolean;
  /**
   * Listen for the extension's messages. The extension is told the channel is
   * open each time a listener arrives where there was none, and closed a
   * moment after the last one leaves. Returns a function that stops listening.
   * Bytes arrive as one `Uint8Array` shared by every listener: do not change it.
   */
  subscribe(listener: (data: ChannelData) => void): () => void;
  /**
   * Send to the extension. Throws on a `read` channel, and for bytes where
   * `binary` is false; dropped once the channel is closed.
   */
  send(data: ChannelData): void;
  /** Run when the channel closes for good. Returns a function that removes the listener. */
  onClose(listener: () => void): () => void;
}

export interface ChannelOptions {
  /** Protocols to advertise beyond those the component definitions name. */
  protocols?: string[];
  /** The longest message accepted from an extension: characters of text, or bytes. Default 1 000 000. */
  maxMessageLength?: number;
  /** How long after the last listener leaves a channel the extension is told. Default 250 ms. */
  lingerMs?: number;
}

interface ChannelEntry {
  handle: HostChannel;
  listeners: Set<(data: ChannelData) => void>;
  closeListeners: Set<() => void>;
  /** Whether the extension has been told someone is listening. */
  open: boolean;
  closed: boolean;
  linger?: ReturnType<typeof setTimeout>;
}

export interface OverlayLimit {
  /** How many may be open at once. Default 3 for dialogs, 1 for asides. */
  max?: number;
}

export interface HeartbeatOptions {
  /** Time between pings. Default 15 000 ms. */
  intervalMs?: number;
  /** Time to wait for each pong. Default 5 000 ms. */
  timeoutMs?: number;
  /** Consecutive missed pongs before the extension is unloaded. Default 2. */
  maxMissed?: number;
}

export interface IdleOptions {
  /** How long an extension may go unused before it is unloaded. A manifest's `idleAfterMs` overrides it. */
  afterMs?: number;
  /**
   * What the host cannot see for itself. Return true while the portal is
   * showing something of the extension outside the current route, an
   * overlay, a partial or a channel: a surface in a side panel, say.
   */
  keep?: (extensionId: string) => boolean;
}

export interface HostOptions {
  /** Surfaces extensions may render into, e.g. `['main', 'panel']`. */
  surfaces: readonly string[];
  /**
   * The component types this portal can draw, advertised to extensions. Give
   * definitions (`standardDefinitions`, plus your own from `defineComponent`)
   * and the host checks every node of those types against its contract
   * before the portal sees it. A type given only by name is advertised and
   * passed through unchecked.
   */
  components?: readonly (string | AnyComponentDefinition)[];
  /**
   * What to do with a node that breaks its component's contract: `refuse`
   * the render (the default; the extension gets an error saying what is
   * wrong), or `warn` with a `violation` event and draw it anyway.
   */
  invalidComponents?: 'refuse' | 'warn';
  /** Names of custom schema `format`s the portal's forms support, advertised alongside the built-in ones. */
  formats?: readonly string[];
  /** Information about the portal handed to each extension at handshake (theme, locale...). */
  metadata?: Json | ((manifest: ExtensionManifest) => Json);
  /** How extensions are started. Default: hidden sandboxed iframes. */
  connector?: Connector;
  /** Time allowed for an extension to load and handshake. Default 10 000 ms. */
  loadTimeoutMs?: number;
  /** Time allowed for an extension to answer a request. Default 10 000 ms. */
  requestTimeoutMs?: number;
  /**
   * How long an unloaded extension's frame is kept so it can react to
   * `sdux.shutdown`. Its channel is closed immediately either way, and a
   * failed extension is removed at once. Default 250 ms.
   */
  shutdownGraceMs?: number;
  /**
   * Unload extensions nobody is using, to give their memory back. Off unless
   * `afterMs` is set here or `idleAfterMs` in a manifest. An unloaded
   * extension starts again the moment something needs it.
   */
  idle?: IdleOptions;
  /** Liveness checks; `false` disables them. */
  heartbeat?: HeartbeatOptions | false;
  /** Inbound message budget per extension. Default 100/s with a burst of 200; `false` disables it. */
  rateLimit?: { perSecond: number; burst: number } | false;
  treeLimits?: Partial<TreeLimits>;
  /**
   * Accept extensions that bring a page of their own (`entry`). By default a
   * portal runs only extensions given as a `script`, which it starts in a
   * worker itself: those cannot stall the portal in any browser, and reach
   * only the network the manifest allows. An entry page has neither limit,
   * so allow them only for extensions you trust and that need a DOM.
   */
  allowEntryPages?: boolean;
  /** How deeply partials may embed further partials. Default 4. */
  maxPartialDepth?: number;
  /**
   * The kinds of overlay this portal draws. An extension can open only these;
   * leave a kind out (or the option) and requests for it are refused.
   */
  overlays?: { dialog?: boolean | OverlayLimit; aside?: boolean | OverlayLimit };
  /** Limits for channels, and protocols to advertise. */
  channels?: ChannelOptions;
  /** Lets extensions ask the portal for access tokens. Without it, none are issued. */
  tokens?: TokenOptions;
}

/**
 * One step of the trail an extension gave for its page. `url` is the portal
 * URL its link points to, already resolved; absent for a step that is not a
 * link, or whose link does not stay inside the portal.
 */
export interface RouteCrumb {
  label: string;
  url?: string;
}

/** How one navigation ended. */
export interface RouteOutcome {
  url: string;
  extensionId?: string;
  title?: string;
  /** The owner's trail to this page, outermost first. Absent when it gave none. */
  breadcrumbs?: RouteCrumb[];
  notFound: boolean;
  /**
   * Set when there is no page to show: nobody owns the URL or the owner said
   * it does not exist (`notFound`), the owner said the user may not see it
   * (`forbidden`), or the owner failed or said it could not load it (`error`).
   */
  status?: OutcomeStatus;
  /** What the owner said about that, for the user. Plain text; show it as text. */
  message?: string;
  /** What went wrong when the owner failed, for a developer. Not for showing to users. */
  error?: string;
  /** What was asked for, when an `extension:` link led to no page. */
  link?: ExtensionLink;
  /** A later navigation started before this one finished. */
  superseded?: boolean;
}

/** One `sdux.partial` node on screen: a slot in `embedder`'s tree that `owner` fills. */
interface PartialMount {
  /** Private surface the owner renders the partial through. */
  surface: string;
  owner: string;
  embedder: string;
  embedderSurface: string;
  route: string;
  /** The provider's partial pattern the grant was given for. Absent for an extension's own partial. */
  pattern?: string;
  depth: number;
  status: PartialStatus;
  message?: string;
  error?: string;
  disposed: boolean;
  /** Nobody was asked to fill it: its owner is not registered, or a manifest that came later does not permit it. */
  unserved?: boolean;
  /** Set when this partial is the content of an overlay; then there is no embedding surface. */
  overlay?: {
    kind: OverlayKind;
    title?: string;
    size?: OverlaySize;
    release?: () => void;
    /** Set when the content is to answer an ask. Only its owner can, and only with what the contract allows. */
    ask?: { name: string; params?: Json; contract?: Contract; ended: (result: AskResult) => void };
  };
}

const OUTCOMES: readonly unknown[] = ['notFound', 'forbidden', 'error'];

/** What a route or partial reply says about having nothing to show, cut to size. */
function readOutcome(reply: Json | undefined): { status?: OutcomeStatus; message?: string } {
  if (typeof reply !== 'object' || reply === null || Array.isArray(reply)) return {};
  const status = OUTCOMES.includes(reply.status) ? (reply.status as OutcomeStatus) : reply.notFound === true ? 'notFound' : undefined;
  if (status === undefined) return {};
  return { status, ...(typeof reply.message === 'string' && reply.message.trim() !== '' ? { message: reply.message.slice(0, 500) } : {}) };
}

const OVERLAY_KINDS: readonly OverlayKind[] = ['dialog', 'aside'];
const OVERLAY_DEFAULT_MAX: Record<OverlayKind, number> = { dialog: 3, aside: 1 };

const PARTIAL = 'sdux.partial';

const OVERLAY_SIZES: readonly unknown[] = ['sm', 'md', 'lg'];

const stateOf = ({ id, name, askedBy, answeredBy }: AskState): AskState => ({ id, name, askedBy, ...(answeredBy === undefined ? {} : { answeredBy }) });

/** Visit the partial nodes of a tree in a stable order, with the key that identifies each across re-renders. */
function eachPartial(tree: SduxNode, visit: (node: SduxNode, key: string) => void): void {
  let anonymous = 0;
  const walk = (node: SduxNode) => {
    if (node.type === PARTIAL) return visit(node, node.id ?? `@${anonymous++}`);
    node.children?.forEach(walk);
  };
  walk(tree);
}

interface ExtensionRecord {
  manifest: ExtensionManifest;
  mount: string;
  /** Partials this extension serves, by their private surface. */
  partials: Map<string, PartialMount>;
  /** Partials embedded in this extension's surfaces: surface, then node key. */
  embeds: Map<string, Map<string, PartialMount>>;
  /** Channels of this extension the portal has asked for, by id. */
  channels: Map<string, ChannelEntry>;
  status: ExtensionStatus;
  /** What the portal renders from: actions carry their resolved context. */
  trees: Map<string, SduxNode>;
  /** What the extension sent, kept so updates can be applied and context re-resolved. */
  sources: Map<string, SduxNode>;
  loading?: Promise<void>;
  connection?: Connection;
  peer?: RpcPeer;
  limiter?: RateLimiter;
  handshook: boolean;
  /** Whether it said at handshake that it takes bytes as channel data. */
  binary: boolean;
  /** Settles the pending load: no argument on handshake, an error if torn down first. */
  onHandshake?: (error?: Error) => void;
  heartbeat?: ReturnType<typeof setInterval>;
  missed: number;
  idleWatch?: ReturnType<typeof setInterval>;
  /** When it was last seen in use. */
  lastUsed: number;
  /** Requests from the portal or other extensions it has yet to answer. */
  busy: number;
  /** The links it has registered, by name, each with its route. Absent until somebody asked. Kept when it stops. */
  links?: Map<string, string>;
  /** What it answers other extensions. Known, kept and asked for together with the links. */
  answers?: Map<string, ExtensionAnswer>;
  answersSaid?: string;
  /** Set while it is being asked for them. */
  askingLinks?: Promise<void>;
  /** Why and when it could not be asked, when that is how the last attempt ended. */
  linksFailed?: { reason: string; at: number };
  /** The extensions it has asked about since it started. */
  watches: Set<string>;
}

function asObject(params: Json | undefined, method: string): JsonObject {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    throw new RpcError(ErrorCode.InvalidParams, `"${method}" expects an object`);
  }
  return params;
}

function requireString(object: JsonObject, key: string, method: string): string {
  const value = object[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new RpcError(ErrorCode.InvalidParams, `"${method}" requires a string "${key}"`);
  }
  return value;
}

/**
 * The portal side of SDUX: owns the extension registry, starts extensions in
 * isolation, validates everything they send and turns it into events the
 * portal renders from.
 *
 * An extension's identity is always the channel its message arrived on. The
 * namespace in a method name only routes; it never authenticates.
 */
export class SduxHost {
  private readonly extensions = new Map<string, ExtensionRecord>();
  private readonly exposed = new Map<string, { handler: HostMethodHandler; contract?: MethodContract }>();
  /** Contracts for extensions' methods, from their manifests, by full method name. */
  private readonly contracts = new Map<string, MethodContract>();
  private readonly emitter = new Emitter<HostEvents>();
  private readonly connector: Connector;
  private destroyed = false;
  private current: { url: string; extensionId?: string; path?: string; link?: ExtensionLink } | undefined;
  /** State handed over with the current route, kept so the route can be delivered again after a reload. */
  private currentState: Json = null;
  /** The extension a navigation in flight is about to hand its route to. */
  private routing: string | undefined;
  private navigation = 0;
  private partialSeq = 0;
  /** Extensions that changed and whose watchers have yet to be told. */
  private readonly changedExtensions = new Set<string>();
  /** Links whose values did not fit, already reported to the console. */
  private readonly reportedLinks = new Set<string>();
  /** What the portal answers, by name. */
  private readonly answers = new Map<string, { definition: AnyAskDefinition; handler: AskHandler; contract: Contract }>();
  /** Asks waiting for an answer, oldest first. */
  private readonly openAsks = new Set<OpenAsk>();
  private askSeq = 0;
  /** Open overlays, oldest first, by id. */
  private readonly openOverlays = new Map<string, PartialMount>();

  private readonly tokens: TokenBroker;
  /** The component definitions this host was given. Renderers pass it to `FormController`. */
  readonly components: ComponentCatalog;

  constructor(private readonly options: HostOptions) {
    this.connector = options.connector ?? createIframeConnector();
    this.components = new ComponentCatalog(options.components);
    this.tokens = new TokenBroker(options.tokens);
  }

  // ---- registry ---------------------------------------------------------

  register(manifest: ExtensionManifest): void {
    const portalNamespaces = [...this.exposed.keys()].map((method) => splitMethod(method)!.namespace);
    validateManifest(manifest, portalNamespaces);
    if (this.extensions.has(manifest.id)) throw new Error(`Extension "${manifest.id}" is already registered`);
    if (!this.options.allowEntryPages && manifest.script === undefined) {
      throw new Error(`Extension "${manifest.id}" has an entry page; this portal runs extensions from a script, in a worker. Give it a "script", or create the host with allowEntryPages`);
    }
    const mount = manifest.mount ?? `/${manifest.id}`;
    for (const other of this.extensions.values()) {
      if (other.mount === mount) throw new Error(`Mount "${mount}" is already used by "${other.manifest.id}"`);
    }
    for (const definition of manifest.methods ?? []) this.contracts.set(definition.name, compileMethod(definition));
    this.extensions.set(manifest.id, {
      manifest: { ...structuredClone(manifest), mount },
      mount,
      status: 'registered',
      trees: new Map(),
      sources: new Map(),
      partials: new Map(),
      embeds: new Map(),
      channels: new Map(),
      handshook: false,
      missed: 0,
      binary: false,
      lastUsed: 0,
      busy: 0,
      watches: new Set(),
    });
    this.emitter.emit('status', { extensionId: manifest.id, status: 'registered' });
    this.tellWatchers(manifest.id);
    // The portal may already be at a URL this extension owns: registered a moment after the page opened on it, say.
    if (this.current && this.resolve(this.current.url)?.extensionId === manifest.id) void this.deliverRoute(this.current.url, { state: null });
    // Or showing that a page of this extension's is missing: once it has said what it has, ask the portal to go there.
    const waiting = this.current?.link;
    if (waiting?.extension === manifest.id) {
      const at = this.navigation;
      void this.findLink(waiting).then((target) => {
        if (target.kind !== 'internal' || at !== this.navigation) return;
        this.emitter.emit('navigate', { extensionId: manifest.id, to: extensionLink(waiting), target, replace: true });
      });
    }
    this.revisitPartials(manifest.id);
  }

  unregister(extensionId: string): void {
    if (!this.extensions.has(extensionId)) return;
    this.unload(extensionId, 'unregistered');
    for (const ask of [...this.openAsks]) if (ask.answeredBy === extensionId) ask.cancel();
    for (const definition of this.extensions.get(extensionId)!.manifest.methods ?? []) this.contracts.delete(definition.name);
    this.extensions.delete(extensionId);
    this.emitter.emit('unregistered', { extensionId });
    this.tellWatchers(extensionId);
    this.revisitPartials(extensionId);
    // The page it owned is nobody's now, or another extension's whose mount lies above it.
    if (this.current?.extensionId === extensionId) void this.deliverRoute(this.current.url, { state: null });
  }

  list(): { manifest: ExtensionManifest; status: ExtensionStatus }[] {
    return [...this.extensions.values()].map(({ manifest, status }) => ({ manifest, status }));
  }

  /**
   * `requires` entries that nothing satisfies: the provider is not
   * registered, does not offer the item, or does not permit this consumer; or
   * the portal defines no token resource of that name. Call it once
   * everything is registered to catch misconfiguration.
   */
  unmetRequirements(): UnmetRequirement[] {
    return findUnmetRequirements([...this.extensions.values()].map((record) => record.manifest), this.tokens.resourceNames);
  }

  /** What this portal offers, as extensions are told at handshake. For diagnostics and tools. */
  describe(): HostDescription {
    return {
      protocolVersion: PROTOCOL_VERSION,
      surfaces: [...this.options.surfaces],
      components: this.components.types(),
      componentVersions: this.components.versions(),
      methods: [...this.exposed.keys()],
      asks: [...this.answers.keys()],
      overlays: OVERLAY_KINDS.filter((kind) => this.overlayLimit(kind) > 0),
      channels: [...new Set([...this.components.protocols(), ...(this.options.channels?.protocols ?? [])])],
      tokens: this.tokens.resourceNames.slice(),
    };
  }

  /** The portal surfaces an extension has a tree on right now: the ones `getTree` answers for. */
  surfacesOf(extensionId: string): string[] {
    return [...(this.extensions.get(extensionId)?.trees.keys() ?? [])];
  }

  status(extensionId: string): ExtensionStatus | undefined {
    return this.extensions.get(extensionId)?.status;
  }

  /** The tree an extension currently has on a surface, if any. */
  getTree(extensionId: string, surface: string): SduxNode | undefined {
    return this.extensions.get(extensionId)?.trees.get(surface);
  }

  on<K extends keyof HostEvents>(event: K, listener: (payload: HostEvents[K]) => void): () => void {
    return this.emitter.on(event, listener);
  }

  // ---- portal API for extensions ---------------------------------------

  /**
   * Offer a portal-specific method to extensions, e.g. `portal.getUser`.
   * The namespace must not be `sdux` or a registered extension id.
   *
   * Give a definition from `defineMethod` rather than a name and the host
   * checks each call's params before the handler runs, and the handler's
   * result before it is sent.
   */
  expose<D extends AnyMethodDefinition>(
    definition: D,
    handler: (params: ParamsOf<D>, context: { extensionId: string }) => ResultOf<D> | Promise<ResultOf<D>>,
  ): void;
  expose(method: string, handler: HostMethodHandler): void;
  expose(method: string | AnyMethodDefinition, handler: HostMethodHandler): void {
    const contract = typeof method === 'string' ? undefined : compileMethod(method);
    const name = typeof method === 'string' ? method : method.name;
    const parts = splitMethod(name);
    if (!parts) throw new Error(`"${name}" must look like "<namespace>.<method>"`);
    if (parts.namespace === SDUX_NAMESPACE || this.extensions.has(parts.namespace)) {
      throw new Error(`Namespace "${parts.namespace}" is not available for portal methods`);
    }
    this.exposed.set(name, contract ? { handler, contract } : { handler });
  }

  /**
   * Answer something extensions ask for with `ext.portal.ask`, by showing the
   * user an interface of the portal's own. Every extension on screen may ask;
   * throw from the handler to refuse one.
   *
   *     host.answer(lookupIdentities, (params, { askedBy, signal }) => openIdentityPicker({ ...params, askedBy, signal }));
   *
   * The params are checked before the handler runs, and the answer before it
   * is sent. Answering the same name again replaces the handler.
   */
  answer<D extends AnyAskDefinition>(definition: D, handler: AskHandler<D>): void {
    this.answers.set(definition.name, { definition, handler: handler as AskHandler, contract: compileAsk(definition) });
  }

  /** The asks waiting for an answer, oldest first. */
  asks(): AskState[] {
    return [...this.openAsks].map(stateOf);
  }

  // ---- routing ----------------------------------------------------------

  /** Which extension owns a portal URL, and the path below its mount. Longest mount wins. */
  resolve(url: string): { url: string; extensionId: string; path: string; query: Record<string, string> } | undefined {
    const parsed = parsePortalUrl(url);
    if (!parsed) return undefined;
    let best: { record: ExtensionRecord; path: string } | undefined;
    for (const record of this.extensions.values()) {
      const path = pathWithin(record.mount, parsed.path);
      if (path !== undefined && (!best || record.mount.length > best.record.mount.length)) best = { record, path };
    }
    return best && { url: parsed.url, extensionId: best.record.manifest.id, path: best.path, query: parsed.query };
  }

  /**
   * Where an `extension:` link leads, going by what is known now. An
   * extension names its links in its own code, so until it has run and been
   * asked the answer is `pending`; `findLink` asks.
   */
  resolveExtensionLink(to: string | { extension: string; type: string; params?: LinkParams }): LinkTarget {
    const link = parseExtensionLink(typeof to === 'string' ? to : extensionLink(to));
    if (!link) return { kind: 'invalid', url: String(to) };
    const url = extensionLink(link);
    const owner = this.extensions.get(link.extension);
    if (!owner) return { kind: 'missing', url, link, reason: 'extension' };
    if (!owner.links) return owner.linksFailed === undefined ? { kind: 'pending', url, link } : { kind: 'missing', url, link, reason: 'failed' };
    const pattern = owner.links.get(link.type);
    if (pattern === undefined) return { kind: 'missing', url, link, reason: 'type' };
    const made = linkPath(pattern, link.params);
    if ('fault' in made) {
      const report = `${link.extension}/${link.type}:${made.fault}`;
      if (!this.reportedLinks.has(report) && this.reportedLinks.size < 100) {
        this.reportedLinks.add(report);
        console.warn(`[sdux] A link to "${link.type}" of "${link.extension}" has no usable value for "${made.fault}" (${pattern}), so it leads nowhere`);
      }
      return { kind: 'missing', url, link, reason: 'params' };
    }
    return { kind: 'internal', url: (owner.mount === '/' ? '' : owner.mount) + (made.path === '/' && owner.mount !== '/' ? '' : made.path) + made.query, extensionId: link.extension, path: made.path };
  }

  /**
   * Where an `extension:` link leads, asking the extension it names if
   * nobody has yet, which starts it. The answer is remembered until the
   * extension is taken out of the registry. Never `pending`.
   *
   *     const target = await host.findLink({ extension: 'ticketing', type: 'ticket', params: { id: 'TICK-42' } });
   *     if (target.kind === 'internal') router.navigate(target.url);
   */
  async findLink(to: string | { extension: string; type: string; params?: LinkParams }): Promise<LinkTarget> {
    const link = parseExtensionLink(typeof to === 'string' ? to : extensionLink(to));
    if (!link) return { kind: 'invalid', url: String(to) };
    for (;;) {
      const owner = this.extensions.get(link.extension);
      if (owner && !owner.links) await this.askLinks(owner);
      const target = this.resolveExtensionLink(link);
      // Replaced by another version while it was being asked: ask that one.
      if (target.kind !== 'pending' || this.destroyed) return target;
    }
  }

  /** The names an extension's pages can be linked to by. Undefined while nobody has asked it; `findLink` does. */
  linksOf(extensionId: string): string[] | undefined {
    const links = this.extensions.get(extensionId)?.links;
    return links && [...links.keys()];
  }

  /** Have an extension say which links it has registered, starting it if need be. Settles either way. */
  private askLinks(record: ExtensionRecord): Promise<void> {
    const id = record.manifest.id;
    record.askingLinks ??= (async () => {
      let registered: Registered | undefined;
      let failure = '';
      try {
        await this.load(id);
        try {
          registered = this.usable(id, await this.send(id, ExtensionMethod.Links, undefined));
        } catch (error) {
          // Built with an SDK from before links had names, so it has none.
          if (!(error instanceof RpcError) || error.code !== ErrorCode.MethodNotFound) throw error;
          registered = this.usable(id, undefined);
        }
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error);
      }
      record.askingLinks = undefined;
      this.setRegistered(record, registered, failure);
    })();
    return record.askingLinks;
  }

  private usable(id: string, reply: Json | undefined): Registered {
    const answers = new Map<string, ExtensionAnswer>();
    for (const [name, info] of readAnswers(reply)) {
      try {
        const { version = 1, params, result } = info as Partial<AnswerInfo>;
        // The contract is the extension's, so a pattern in it is not run: a bad one could stall the portal.
        const contract = compileAsk({ name, version, result: result!, ...(params === undefined ? {} : { params }) }, { patterns: false });
        answers.set(name, {
          contract,
          version,
          frame: info.frame === 'aside' ? 'aside' : 'dialog',
          ...(typeof info.title === 'string' ? { title: info.title.slice(0, 200) } : {}),
          ...(OVERLAY_SIZES.includes(info.size) ? { size: info.size as OverlaySize } : {}),
        });
      } catch (error) {
        console.error(`[sdux] "${id}" cannot answer "${name}": ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const links = new Map(
      readLinks(reply).filter(([, pattern]) => {
        try {
          return compilePattern(pattern).every((segment) => segment.kind !== 'rest');
        } catch {
          return false;
        }
      }),
    );
    return { links, answers, said: JSON.stringify(readAnswers(reply)) };
  }

  private setRegistered(record: ExtensionRecord, registered: Registered | undefined, failure = ''): void {
    const links = registered?.links;
    const id = record.manifest.id;
    if (this.extensions.get(id) !== record) return; // taken out of the registry meanwhile
    const before = record.links;
    const first = before === undefined && record.linksFailed === undefined;
    // What it said last time stands if it could not be asked again.
    const sameAnswers = !registered || record.answersSaid === registered.said;
    if (registered) {
      record.links = registered.links;
      record.answers = registered.answers;
      record.answersSaid = registered.said;
    }
    record.linksFailed = links || before ? undefined : { reason: failure, at: Date.now() };
    const same = before !== undefined && sameAnswers && (!links || (links.size === before.size && [...links].every(([type, pattern]) => before.get(type) === pattern)));
    if (same) return;
    this.emitter.emit('links', { extensionId: id });
    // The first answer is news to nobody who asked. A different one is, and so is any after a failure.
    if (!first && links) this.tellWatchers(id);
  }

  /** Tell the extensions that asked about this one to ask again: once, however much changes at the same time. */
  private tellWatchers(extensionId: string): void {
    if (this.changedExtensions.size === 0) {
      queueMicrotask(() => {
        const changed = [...this.changedExtensions];
        this.changedExtensions.clear();
        for (const record of this.extensions.values()) {
          for (const extension of changed) {
            if (record.handshook && record.watches.has(extension)) record.peer?.notify(ExtensionMethod.ExtensionChanged, { extension });
          }
        }
      });
    }
    this.changedExtensions.add(extensionId);
  }

  /**
   * Work out where a link written by an extension points: relative links are
   * relative to its mount, and an `extension:` link goes to a page another
   * extension named. Use it to give `sdux.link` a real `href`, and draw the
   * link as plain text where there is none: `pending`, `missing`, `invalid`.
   */
  resolveLink(extensionId: string, to: string): LinkTarget {
    const record = this.extensions.get(extensionId);
    if (!record) return { kind: 'invalid', url: to };
    if (isExtensionLink(to)) return this.resolveExtensionLink(to);
    const target = classifyLink(to, record.mount);
    if (target.kind !== 'internal') return target;
    const owner = this.resolve(target.url);
    return owner ? { ...target, extensionId: owner.extensionId, path: owner.path } : target;
  }

  /** The URL the host was last told the portal is at. */
  get location(): { url: string; extensionId?: string; path?: string; link?: ExtensionLink } | undefined {
    return this.current;
  }

  /**
   * Tell the host the portal is at `url`. It loads the owning extension if
   * needed and hands it the route. This does not touch browser history; the
   * portal's router (or `bindHistory`) owns the address bar. A URL nobody
   * owns ends `notFound`, and the host stays at it. `url` may also be an
   * `extension:` link: it goes to the page it names, or ends with no page to
   * show and `link` saying what was asked for.
   */
  navigate(url: string, options: { state?: Json } = {}): Promise<RouteOutcome> {
    // Overlays belong to the page they were opened over, as on the web at large.
    for (const mount of [...this.openOverlays.values()]) this.endOverlay(mount, { dismissed: true });
    for (const ask of [...this.openAsks]) ask.cancel();
    return this.deliverRoute(url, options);
  }

  private async deliverRoute(given: string, options: { state?: Json }): Promise<RouteOutcome> {
    const token = ++this.navigation;
    // An `extension:` link stands for a page of its owner's, which may have to start to say where that is.
    let found = isExtensionLink(given) ? this.resolveExtensionLink(given) : undefined;
    const owner = found && 'link' in found ? this.extensions.get(found.link.extension) : undefined;
    // One that would not start a moment ago, when a router asked about this very link, is not tried again at once.
    if (owner && !owner.links && !(owner.linksFailed && Date.now() - owner.linksFailed.at < 1_000)) {
      found = await this.findLink(given);
      if (token !== this.navigation) return { url: given, notFound: false, superseded: true };
    }
    const missing = found?.kind === 'missing' ? found : undefined;
    const link = missing?.link;
    const url = found?.url ?? given;
    const target = missing ? undefined : this.resolve(url);
    const previous = this.current;
    const parsed = parsePortalUrl(url);
    const normalised = target?.url ?? parsed?.url ?? url;
    this.current = target ? { url: normalised, extensionId: target.extensionId, path: target.path } : { url: normalised, ...(link ? { link } : {}) };
    this.currentState = options.state ?? null;
    this.routing = target?.extensionId;

    if (previous?.extensionId !== undefined && previous.extensionId !== target?.extensionId) {
      const left = this.extensions.get(previous.extensionId);
      if (left?.peer && left.status === 'active') left.peer.notify(ExtensionMethod.Leave);
    }
    this.emitter.emit('route', { ...this.current });

    let outcome: RouteOutcome;
    let trail: Json | undefined;
    if (missing?.reason === 'failed') {
      const error = this.extensions.get(missing.link.extension)?.linksFailed?.reason;
      outcome = { url: normalised, notFound: false, status: 'error', link: missing.link, ...(error ? { error } : {}) };
    } else if (!target) outcome = { url: normalised, notFound: true, status: 'notFound', ...(link ? { link } : {}) };
    else {
      const base = { url: normalised, extensionId: target.extensionId };
      try {
        await this.load(target.extensionId);
        const request: RouteRequest = { path: target.path, query: target.query, state: options.state ?? null };
        const result = await this.extensions.get(target.extensionId)!.peer!.request(ExtensionMethod.Route, request);
        const reply = typeof result === 'object' && result !== null && !Array.isArray(result) ? result : {};
        const said = readOutcome(reply);
        trail = reply.breadcrumbs;
        outcome = {
          ...base,
          notFound: said.status === 'notFound',
          ...said,
          ...(typeof reply.title === 'string' ? { title: reply.title.slice(0, 200) } : {}),
          ...this.crumbs(target.extensionId, reply.breadcrumbs),
        };
      } catch (error) {
        outcome = { ...base, notFound: false, status: 'error', error: error instanceof Error ? error.message : String(error) };
      }
    }
    if (token !== this.navigation) return { ...outcome, superseded: true };
    this.routing = undefined;
    this.emitter.emit('routed', outcome);
    if (target && trail !== undefined) void this.completeTrail(target.extensionId, trail, outcome, token);
    return outcome;
  }

  /** A trail may link to extensions that have yet to say what links they have. Ask, and report the page again once they all have. */
  private async completeTrail(extensionId: string, trail: Json, outcome: RouteOutcome, token: number): Promise<void> {
    if (!Array.isArray(trail)) return;
    const pending = trail.slice(0, 12).flatMap((item) => {
      const href = typeof item === 'object' && item !== null && !Array.isArray(item) ? item.href : undefined;
      const target = typeof href === 'string' ? this.resolveLink(extensionId, href.slice(0, 2_000)) : undefined;
      return target?.kind === 'pending' ? [target] : [];
    });
    if (pending.length === 0) return;
    const found = await Promise.all(pending.map(({ url }) => this.findLink(url)));
    if (token === this.navigation && found.some(({ kind }) => kind === 'internal')) this.emitter.emit('routed', { ...outcome, ...this.crumbs(extensionId, trail) });
  }

  /** An extension's trail, cut to size, with each link resolved to the portal URL it means. */
  private crumbs(extensionId: string, given: Json | undefined): { breadcrumbs?: RouteCrumb[] } {
    if (!Array.isArray(given)) return {};
    const breadcrumbs: RouteCrumb[] = [];
    for (const item of given.slice(0, 12)) {
      if (typeof item !== 'object' || item === null || Array.isArray(item) || typeof item.label !== 'string' || item.label === '') continue;
      const target = typeof item.href === 'string' ? this.resolveLink(extensionId, item.href.slice(0, 2_000)) : undefined;
      breadcrumbs.push({ label: item.label.slice(0, 200), ...(target?.kind === 'internal' ? { url: target.url } : {}) });
    }
    return breadcrumbs.length > 0 ? { breadcrumbs } : {};
  }

  // ---- lifecycle --------------------------------------------------------

  /**
   * Start an extension if it is not already running. Resolves once it has
   * completed the handshake. An extension that is started again picks up
   * where the portal is: if it owns the current route it is handed that route
   * again, and partials of its that are embedded elsewhere are requested again.
   */
  load(extensionId: string): Promise<void> {
    const record = this.extensions.get(extensionId);
    if (!record) return Promise.reject(new Error(`Unknown extension "${extensionId}"`));
    if (this.destroyed) return Promise.reject(new Error('Host is destroyed'));
    if (record.status === 'active') return Promise.resolve();
    if (record.loading) return record.loading;

    this.setStatus(record, 'loading');
    record.loading = this.start(record).then(
      () => {
        record.loading = undefined;
        this.setStatus(record, 'active');
        this.startHeartbeat(record);
        this.startIdleWatch(record);
        this.resume(record);
        // It may be another build than the one that was asked, or have failed when it was.
        if (record.links || record.linksFailed) void this.askLinks(record);
      },
      (error: unknown) => {
        record.loading = undefined;
        if (record.status === 'loading') {
          this.teardown(record, 'failed', error instanceof Error ? error.message : String(error));
        }
        throw error;
      },
    );
    return record.loading;
  }

  /** Give a freshly started extension back what the portal is still showing of it. */
  private resume(record: ExtensionRecord): void {
    const id = record.manifest.id;
    // A navigation that is waiting on this load delivers the route itself.
    if (this.current?.extensionId === id && this.routing !== id) {
      // Not a navigation: the page is the same, so overlays over it stay.
      void this.deliverRoute(this.current.url, { state: this.currentState });
    }
    // Its partials failed where they were embedded when it stopped; ask for them again.
    for (const mount of this.openOverlays.values()) {
      if (mount.owner !== id || mount.status !== 'error') continue;
      mount.status = 'loading';
      mount.error = undefined;
      record.partials.set(mount.surface, mount);
      this.emitOverlay(mount);
      void this.fillPartial(mount);
    }
    for (const embedder of this.extensions.values()) {
      for (const [surface, mounts] of [...embedder.embeds]) {
        if ([...mounts.values()].some((mount) => mount.owner === id && mount.status === 'error')) {
          this.reconcilePartials(embedder, surface);
          this.refresh(embedder, surface);
        }
      }
    }
  }

  /**
   * Say that an extension is being used right now, which restarts its idle
   * clock. For use the host cannot see; `idle.keep` suits anything lasting.
   */
  touch(extensionId: string): void {
    const record = this.extensions.get(extensionId);
    if (record) record.lastUsed = Date.now();
  }

  /** Whether something visibly depends on the extension running. */
  private inUse(record: ExtensionRecord): boolean {
    const id = record.manifest.id;
    if (record.busy > 0 || record.partials.size > 0) return true;
    if (this.current?.extensionId === id || this.routing === id) return true;
    for (const mount of this.openOverlays.values()) if (mount.embedder === id) return true;
    for (const ask of this.openAsks) if (ask.askedBy === id) return true;
    for (const entry of record.channels.values()) if (entry.open || entry.listeners.size > 0) return true;
    try {
      return this.options.idle?.keep?.(id) === true;
    } catch (error) {
      console.error('[sdux] idle.keep', error);
      return true;
    }
  }

  private startIdleWatch(record: ExtensionRecord): void {
    const afterMs = record.manifest.idleAfterMs ?? this.options.idle?.afterMs;
    if (afterMs === undefined || afterMs === false || !(afterMs > 0)) return;
    record.lastUsed = Date.now();
    record.idleWatch = setInterval(() => {
      if (record.status !== 'active') return;
      const now = Date.now();
      if (this.inUse(record)) record.lastUsed = now;
      else if (now - record.lastUsed >= afterMs) this.teardown(record, 'unloaded', 'idle');
    }, Math.min(Math.max(afterMs / 4, 10), 5_000));
  }

  /** Stop an extension and clear everything it rendered. It can be loaded again later. */
  unload(extensionId: string, reason?: string): void {
    const record = this.extensions.get(extensionId);
    if (!record || (record.status !== 'active' && record.status !== 'loading')) return;
    this.teardown(record, 'unloaded', reason);
  }

  destroy(): void {
    if (this.destroyed) return;
    for (const id of [...this.extensions.keys()]) this.unload(id, 'host destroyed');
    this.destroyed = true;
    this.extensions.clear();
    this.exposed.clear();
    this.emitter.clear();
  }

  // ---- calling into extensions -----------------------------------------

  /**
   * Fire an action from a rendered tree. Portal components call this from
   * their real event handlers, passing the event payload the component
   * contract defines. This never starts an extension: an action belongs to
   * a tree, and the trees of one that is not running are gone.
   */
  invoke(extensionId: string, action: SduxAction, event: Json = null): Promise<Json> {
    if (!isAction(action)) {
      return Promise.reject(new RpcError(ErrorCode.InvalidParams, 'Not an action descriptor'));
    }
    if (splitMethod(action.$action)?.namespace !== extensionId) {
      return Promise.reject(
        new RpcError(ErrorCode.Forbidden, `Action "${action.$action}" does not belong to "${extensionId}"`),
      );
    }
    const invocation: ActionInvocation = { params: action.params ?? null, event, context: action.context ?? {} };
    return this.send(extensionId, action.$action, invocation);
  }

  /**
   * Call a method an extension exposed: by its definition, or by extension
   * id and short name. The extension is started first if it is not running,
   * as it is for a call from another extension. Where the extension's manifest has a contract for the
   * method, the params and the result are checked against it.
   */
  call<D extends AnyMethodDefinition>(definition: D, ...params: ParamsArgs<ParamsOf<D>>): Promise<ResultOf<D>>;
  call(extensionId: string, method: string, params?: Json): Promise<Json>;
  async call(target: string | AnyMethodDefinition, ...rest: unknown[]): Promise<Json> {
    const method = typeof target === 'string' ? `${target}.${String(rest[0])}` : target.name;
    const params = (typeof target === 'string' ? rest[1] : rest[0]) as Json | undefined;
    const extensionId = splitMethod(method)?.namespace ?? '';
    const contract = this.contracts.get(method);
    contract?.checkParams(params);
    if (this.extensions.has(extensionId)) {
      await this.load(extensionId).catch(() => {
        throw new RpcError(ErrorCode.Unavailable, `Extension "${extensionId}" is not available`);
      });
    }
    const result = await this.send(extensionId, method, params);
    return contract ? this.checkResult(extensionId, contract, result) : result;
  }

  /**
   * The portal's end of a channel found in a tree. Pass the id of the
   * extension that owns the node: inside a partial, that is the partial's
   * owner. Asking again for the same channel returns the same object, so
   * every component showing it shares one.
   */
  channel(extensionId: string, ref: SduxChannel): HostChannel {
    if (!isChannel(ref)) throw new RpcError(ErrorCode.InvalidParams, 'Not a channel reference');
    if (splitMethod(ref.$channel)?.namespace !== extensionId) {
      throw new RpcError(ErrorCode.Forbidden, `Channel "${ref.$channel}" does not belong to "${extensionId}"`);
    }
    const record = this.extensions.get(extensionId);
    const existing = record?.channels.get(ref.$channel);
    if (existing) {
      if (existing.handle.protocol !== ref.protocol || existing.handle.mode !== ref.mode) {
        throw new RpcError(ErrorCode.InvalidParams, `Channel "${ref.$channel}" is already in use as a ${existing.handle.mode} "${existing.handle.protocol}" channel`);
      }
      return existing.handle;
    }

    const id = ref.$channel;
    const lingerMs = this.options.channels?.lingerMs ?? 250;
    const active = () => (record?.status === 'active' ? record.peer : undefined);
    const entry: ChannelEntry = {
      listeners: new Set(),
      closeListeners: new Set(),
      open: false,
      // A channel of an extension that is not running can never carry anything.
      closed: !active(),
      handle: {
        id,
        extensionId,
        protocol: ref.protocol,
        mode: ref.mode,
        get closed() {
          return entry.closed;
        },
        get binary() {
          return !entry.closed && record?.status === 'active' && record.binary;
        },
        subscribe: (listener) => {
          // A fresh function each time, so the same listener given twice is two subscriptions.
          const wrapped = (data: ChannelData) => listener(data);
          if (entry.closed) return () => {};
          entry.listeners.add(wrapped);
          clearTimeout(entry.linger);
          entry.linger = undefined;
          // Told every time a listener arrives where there was none, even if the extension was never told
          // the last one left: whatever was sent in between reached nobody, and the newcomer needs it.
          if (entry.listeners.size === 1) {
            entry.open = true;
            active()?.notify(ExtensionMethod.ChannelOpen, { channel: id } satisfies ChannelParams);
          }
          return () => {
            if (!entry.listeners.delete(wrapped) || entry.listeners.size > 0 || entry.closed) return;
            // Components come and go as a page redraws; only tell the extension once it has stayed quiet.
            entry.linger = setTimeout(() => {
              entry.linger = undefined;
              entry.open = false;
              active()?.notify(ExtensionMethod.ChannelClosed, { channel: id } satisfies ChannelParams);
            }, lingerMs);
          };
        },
        send: (data) => {
          if (ref.mode === 'read') throw new Error(`Channel "${id}" is read-only: only the extension sends on it`);
          if (typeof data !== 'string') {
            if (!isBytes(data)) throw new TypeError('Channel messages are strings or Uint8Arrays');
            if (!entry.closed && !entry.handle.binary) throw new TypeError(`Extension "${extensionId}" does not take binary channel messages`);
          }
          if (!entry.closed) active()?.notify(ExtensionMethod.ChannelMessage, { channel: id, data } satisfies ChannelParams as unknown as Json);
        },
        onClose: (listener) => {
          if (entry.closed) return () => {};
          entry.closeListeners.add(listener);
          return () => void entry.closeListeners.delete(listener);
        },
      },
    };
    if (!entry.closed) record!.channels.set(id, entry);
    return entry.handle;
  }

  /** End a channel for good: the extension closed it or is gone. */
  private closeChannel(record: ExtensionRecord, entry: ChannelEntry): void {
    if (entry.closed) return;
    entry.closed = true;
    entry.open = false;
    clearTimeout(entry.linger);
    record.channels.delete(entry.handle.id);
    entry.listeners.clear();
    const listeners = [...entry.closeListeners];
    entry.closeListeners.clear();
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        console.error('[sdux] channel close listener', error);
      }
    }
  }

  /** The channel a message from an extension names, having checked it is the extension's own. */
  private ownChannel(record: ExtensionRecord, body: JsonObject, method: string): ChannelEntry | undefined {
    const id = requireString(body, 'channel', method);
    if (splitMethod(id)?.namespace !== record.manifest.id) throw new RpcError(ErrorCode.Forbidden, `Channel "${id}" is not yours`);
    return record.channels.get(id);
  }

  /** A provider that breaks its own contract is the one at fault, whoever called. */
  private checkResult(providerId: string, contract: MethodContract, result: unknown): Json {
    try {
      return contract.checkResult(result);
    } catch (error) {
      if (error instanceof RpcError) {
        console.error(`[sdux] ${error.message}: ${String(error.cause)}`);
        this.emitter.emit('violation', { extensionId: providerId, method: contract.definition.name, error });
      }
      throw error;
    }
  }

  /** What an extension can call right now, with contract versions: see `HandshakeResult.methods`. */
  private methodsFor(manifest: ExtensionManifest): Record<string, number> {
    const methods: Record<string, number> = {};
    for (const [name, { contract }] of this.exposed) methods[name] = contract?.definition.version ?? 1;
    for (const entry of manifest.requires?.call ?? []) {
      const dot = entry.indexOf('.');
      const provider = this.extensions.get(entry.slice(0, dot))?.manifest;
      if (!provider || provider.id === manifest.id) continue;
      const wanted = entry.slice(dot + 1);
      for (const name of wanted === '*' ? Object.keys(provider.permits?.call ?? {}) : [wanted]) {
        if (!decideCall(manifest, provider, name).allowed) continue;
        const method = `${provider.id}.${name}`;
        methods[method] = this.contracts.get(method)?.definition.version ?? 1;
      }
    }
    return methods;
  }

  private send(extensionId: string, method: string, params: Json | undefined): Promise<Json> {
    const record = this.extensions.get(extensionId);
    if (!record?.peer || record.status !== 'active') {
      return Promise.reject(new RpcError(ErrorCode.Unavailable, `Extension "${extensionId}" is not active`));
    }
    return this.asking(record, record.peer.request(method, params));
  }

  /** Keeps an extension from being counted idle while it has a request to answer. */
  private asking<T>(record: ExtensionRecord, request: Promise<T>): Promise<T> {
    const peer = record.peer;
    record.busy++;
    return request.finally(() => {
      if (record.peer !== peer) return; // torn down meanwhile: the count was reset
      record.busy--;
      record.lastUsed = Date.now();
    });
  }

  // ---- internals --------------------------------------------------------

  private async start(record: ExtensionRecord): Promise<void> {
    const timeoutMs = this.options.loadTimeoutMs ?? 10_000;
    const started = Date.now();
    const connection = await this.connector(record.manifest, { timeoutMs });
    if (record.status !== 'loading') {
      connection.dispose(); // unloaded while the frame was still starting
      throw new Error(`Extension "${record.manifest.id}" was unloaded while loading`);
    }

    const limit = this.options.rateLimit;
    record.connection = connection;
    record.limiter = limit === false ? undefined : new RateLimiter(limit?.perSecond ?? 100, limit?.burst ?? 200);
    record.handshook = false;
    record.missed = 0;
    const { transport } = connection;
    const extensionId = record.manifest.id;
    // The same pipe, with everything that passes reported to whoever is watching.
    const watched: Transport = {
      send: (message) => {
        this.emitter.emit('message', { extensionId, direction: 'out', message });
        transport.send(message);
      },
      onMessage: (listener) =>
        transport.onMessage((message) => {
          this.emitter.emit('message', { extensionId, direction: 'in', message });
          listener(message);
        }),
      close: () => transport.close(),
    };
    record.peer = new RpcPeer(watched, {
      timeoutMs: this.options.requestTimeoutMs ?? 10_000,
      handler: (method, params) => this.dispatch(record, method, params),
      onError: (error) => console.error(`[sdux] ${record.manifest.id}:`, error),
    });

    await new Promise<void>((resolve, reject) => {
      const remaining = Math.max(0, timeoutMs - (Date.now() - started));
      const timer = setTimeout(
        () => reject(new Error(`Extension "${record.manifest.id}" did not complete the handshake`)),
        remaining,
      );
      record.onHandshake = (error) => {
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
    });
  }

  private startHeartbeat(record: ExtensionRecord): void {
    const heartbeat = this.options.heartbeat;
    if (heartbeat === false) return;
    const intervalMs = heartbeat?.intervalMs ?? 15_000;
    const timeoutMs = heartbeat?.timeoutMs ?? 5_000;
    const maxMissed = heartbeat?.maxMissed ?? 2;
    const peer = record.peer!;
    let inFlight = false;

    record.heartbeat = setInterval(() => {
      if (inFlight) return;
      inFlight = true;
      peer.request(ExtensionMethod.Ping, undefined, { timeoutMs }).then(
        () => {
          inFlight = false;
          record.missed = 0;
        },
        () => {
          inFlight = false;
          if (record.peer !== peer || peer.isClosed) return;
          if (++record.missed >= maxMissed) this.teardown(record, 'failed', 'unresponsive');
        },
      );
    }, intervalMs);
  }

  private teardown(record: ExtensionRecord, status: ExtensionStatus, reason?: string): void {
    if (record.heartbeat !== undefined) clearInterval(record.heartbeat);
    record.heartbeat = undefined;
    if (record.idleWatch !== undefined) clearInterval(record.idleWatch);
    record.idleWatch = undefined;
    record.busy = 0;
    record.onHandshake?.(new Error(`Extension "${record.manifest.id}" was unloaded while loading`));
    record.onHandshake = undefined;

    if (record.peer && !record.peer.isClosed) {
      try {
        record.peer.notify(ExtensionMethod.Shutdown, reason === undefined ? {} : { reason });
      } catch {
        // best effort
      }
      record.peer.close(`Extension "${record.manifest.id}" was unloaded`);
    }
    const connection = record.connection;
    const graceMs = status === 'unloaded' ? (this.options.shutdownGraceMs ?? 250) : 0;
    if (connection && graceMs > 0) setTimeout(() => connection.dispose(), graceMs);
    else connection?.dispose();
    record.peer = undefined;
    record.connection = undefined;
    record.limiter = undefined;
    record.handshook = false;
    record.binary = false;
    record.watches.clear();

    for (const entry of [...record.channels.values()]) this.closeChannel(record, entry);

    for (const ask of [...this.openAsks]) if (ask.askedBy === record.manifest.id) ask.cancel();
    // Overlays it opened close with it.
    for (const mount of [...this.openOverlays.values()]) {
      if (mount.embedder === record.manifest.id) this.endOverlay(mount, { dismissed: true });
    }
    // Partials it embedded go away; partials it served show as failed where they were embedded.
    for (const embedded of [...record.embeds.values()]) for (const mount of [...embedded.values()]) this.disposePartial(mount);
    record.embeds.clear();
    const orphaned = [...record.partials.values()];
    record.partials.clear();
    for (const mount of orphaned) {
      mount.status = 'error';
      mount.error = `Extension "${record.manifest.id}" is not running`;
    }

    const surfaces = [...record.trees.keys()];
    record.trees.clear();
    record.sources.clear();
    for (const surface of surfaces) this.emitter.emit('dispose', { extensionId: record.manifest.id, surface });
    for (const mount of orphaned) {
      if (mount.embedder !== record.manifest.id) this.changed(mount);
    }
    if (record.status !== status) this.setStatus(record, status, reason);
  }

  private setStatus(record: ExtensionRecord, status: ExtensionStatus, reason?: string): void {
    record.status = status;
    this.emitter.emit('status', {
      extensionId: record.manifest.id,
      status,
      ...(reason === undefined ? {} : { reason }),
    });
  }

  private surfacesFor(manifest: ExtensionManifest): string[] {
    return this.options.surfaces.filter((surface) => !manifest.surfaces || manifest.surfaces.includes(surface));
  }

  private async dispatch(record: ExtensionRecord, method: string, params: Json | undefined): Promise<Json | undefined | void> {
    try {
      return await this.route(record, method, params);
    } catch (error) {
      // A token the portal could not get is the portal's trouble, not the extension misbehaving.
      // Nor is a result that broke its contract the caller's doing: that was reported against the provider.
      if (error instanceof RpcError && error.code !== ErrorCode.TokenUnavailable && error.code !== ErrorCode.InvalidResult) {
        this.emitter.emit('violation', { extensionId: record.manifest.id, method, error });
      }
      throw error;
    }
  }

  private async route(record: ExtensionRecord, method: string, params: Json | undefined): Promise<Json | undefined | void> {
    const id = record.manifest.id;
    if (record.limiter && !record.limiter.take()) {
      throw new RpcError(ErrorCode.RateLimited, 'Too many messages');
    }
    const parts = splitMethod(method);
    if (!parts) throw new RpcError(ErrorCode.MethodNotFound, `Unknown method "${method}"`);

    if (method === HostMethod.Handshake) return this.handshake(record, asObject(params, method));
    if (!record.handshook) throw new RpcError(ErrorCode.Forbidden, 'Handshake required');

    if (parts.namespace === SDUX_NAMESPACE) {
      const body = asObject(params, method);
      switch (method) {
        case HostMethod.Render: {
          const surface = this.requireSurface(record, body, method);
          validateTree(body.tree, { extensionId: id, limits: this.options.treeLimits });
          this.checkContract(id, method, () => this.components.check(body.tree as SduxNode));
          this.checkPartials(record, surface, body.tree);
          record.sources.set(surface, body.tree);
          this.reconcilePartials(record, surface);
          this.refresh(record, surface);
          return null;
        }
        case HostMethod.Update: {
          const surface = this.requireSurface(record, body, method);
          const nodeId = requireString(body, 'id', method);
          if (body.props === undefined && body.context === undefined) {
            throw new RpcError(ErrorCode.InvalidParams, `"${method}" requires "props" or "context"`);
          }
          const limits = { extensionId: id, limits: this.options.treeLimits };
          if (body.props !== undefined) validateProps(body.props, limits);
          if (body.context !== undefined) validateContext(body.context, limits);
          const current = record.sources.get(surface);
          const target = current && findNode(current, nodeId);
          if (!current || !target) {
            throw new RpcError(ErrorCode.InvalidParams, `No node "${nodeId}" on surface "${surface}"`);
          }
          // Copy-on-write so a portal holding the previous tree is never mutated under it.
          const source = structuredClone(current);
          const node = findNode(source, nodeId)!;
          if (body.props !== undefined) {
            node.props = { ...node.props, ...body.props };
            this.checkContract(id, method, () => this.components.checkProps(node));
          }
          if (body.context !== undefined) node.context = body.context;
          this.checkPartials(record, surface, source);
          record.sources.set(surface, source);
          this.reconcilePartials(record, surface);
          this.refresh(record, surface, nodeId);
          return null;
        }
        case HostMethod.Patch: {
          const surface = this.requireSurface(record, body, method);
          const current = record.sources.get(surface);
          if (!current) throw new RpcError(ErrorCode.InvalidParams, `Nothing is rendered on surface "${surface}"`);
          const limits = { ...DEFAULT_TREE_LIMITS, ...this.options.treeLimits };
          // The patched tree is as untrusted as a rendered one, kept subtrees included: check all of it.
          const source = applyPatch(current, body.ops, limits.maxDepth);
          validateTree(source, { extensionId: id, limits: this.options.treeLimits });
          this.checkContract(id, method, () => this.components.check(source));
          this.checkPartials(record, surface, source);
          record.sources.set(surface, source);
          this.reconcilePartials(record, surface);
          this.refresh(record, surface, undefined, (body.ops as { id: string }[]).map((op) => op.id));
          return null;
        }
        case HostMethod.Dispose: {
          const surface = this.requireSurface(record, body, method);
          record.sources.delete(surface);
          this.reconcilePartials(record, surface);
          if (record.partials.has(surface)) this.refresh(record, surface);
          else if (record.trees.delete(surface)) this.emitter.emit('dispose', { extensionId: id, surface });
          return null;
        }
        case HostMethod.Ask:
          return body.extension === undefined ? this.ask(record, body) : this.askExtension(record, requireString(body, 'extension', method), body);
        case HostMethod.Lookup: {
          if (body.kind === 'ask' && body.extension === undefined) {
            const offered = this.answers.get(requireString(body, 'name', method))?.definition.version ?? 1;
            const wanted = typeof body.version === 'number' ? body.version : 1;
            return { found: this.answers.has(body.name as string) && offered >= wanted } satisfies LookupResult;
          }
          const extension = requireString(body, 'extension', method);
          this.watch(record, extension);
          return { found: await this.lookUp(record, extension, body) } satisfies LookupResult;
        }
        case HostMethod.Watch:
          this.watch(record, requireString(body, 'extension', method));
          return null;
        case HostMethod.LinksChanged:
          if (record.links) this.setRegistered(record, this.usable(id, body));
          return null;
        case HostMethod.Navigate: {
          const to = requireString(body, 'to', method);
          const at = this.navigation;
          let target = this.resolveLink(id, to);
          if (target.kind === 'pending' || (target.kind === 'missing' && target.reason === 'failed')) {
            target = await this.findLink(target.url);
            // The user went somewhere else while the other extension was starting: that stands.
            if (at !== this.navigation) return null;
          }
          if (target.kind === 'invalid') throw new RpcError(ErrorCode.InvalidParams, `Cannot navigate to "${to}"`);
          // State is private to an extension: it is never carried into another one.
          const own = target.kind === 'internal' && target.extensionId === id;
          this.emitter.emit('navigate', {
            extensionId: id,
            to,
            target,
            replace: body.replace === true,
            ...(own && body.state !== undefined ? { state: body.state } : {}),
          });
          return null;
        }
        case HostMethod.Notify: {
          const message = requireString(body, 'message', method);
          const levels: readonly string[] = ['info', 'success', 'warning', 'error'];
          const level = (levels.includes(body.level as string) ? body.level : 'info') as NotifyLevel;
          this.emitter.emit('notify', {
            extensionId: id,
            message,
            level,
            ...(typeof body.title === 'string' ? { title: body.title } : {}),
          });
          return null;
        }
        case HostMethod.Open:
          return this.openOverlay(record, body);
        case HostMethod.Close: {
          const mount = this.openOverlays.get(requireString(body, 'overlay', method));
          if (!mount) return null; // already gone, perhaps dismissed a moment ago
          if (mount.embedder !== id && mount.owner !== id) throw new RpcError(ErrorCode.Forbidden, 'Not your overlay');
          if (body.value !== undefined) validateContext({ value: body.value }, { extensionId: id, limits: this.options.treeLimits });
          const { ask } = mount.overlay!;
          if (ask) {
            if (mount.owner !== id) throw new RpcError(ErrorCode.Forbidden, 'Only the extension that was asked can answer');
            // A bad answer is its to put right: it is told what is wrong, and the asker goes on waiting.
            if (body.value !== undefined) this.checkAnswer(ask.name, ask.contract!, body.value);
            this.endOverlay(mount, body.value === undefined ? { dismissed: true } : { dismissed: false, value: body.value });
            return null;
          }
          this.endOverlay(mount, { dismissed: false, ...(body.value === undefined ? {} : { value: body.value }) });
          return null;
        }
        case HostMethod.ChannelSend: {
          const entry = this.ownChannel(record, body, method);
          const max = this.options.channels?.maxMessageLength ?? 1_000_000;
          const data = (body as { data?: unknown }).data;
          if (typeof data !== 'string' && !isBytes(data)) throw new RpcError(ErrorCode.InvalidParams, `"${method}" requires "data": a string or a Uint8Array`);
          if (data.length > max) throw new RpcError(ErrorCode.InvalidParams, `Channel message is too long (${data.length} ${typeof data === 'string' ? 'characters' : 'bytes'}; the limit is ${max})`);
          // Nobody listening: drop it. A protocol that needs the message sends it again when told the channel is open.
          if (!entry?.open) return null;
          for (const listener of [...entry.listeners]) {
            try {
              listener(data);
            } catch (error) {
              console.error(`[sdux] channel listener for "${entry.handle.id}"`, error);
            }
          }
          return null;
        }
        case HostMethod.ChannelClose: {
          const entry = this.ownChannel(record, body, method);
          if (entry) this.closeChannel(record, entry);
          return null;
        }
        case HostMethod.GetToken:
          return this.tokens.get(record.manifest, body);
        default:
          throw new RpcError(ErrorCode.MethodNotFound, `Unknown method "${method}"`);
      }
    }

    const exposed = this.exposed.get(method);
    if (exposed) {
      exposed.contract?.checkParams(params);
      const result = await exposed.handler(params, { extensionId: id });
      return exposed.contract ? this.checkPortalResult(exposed.contract, result) : result;
    }

    // Extension-to-extension, brokered and permission-checked by the host.
    const target = this.extensions.get(parts.namespace);
    if (target && target !== record) {
      const decision = decideCall(record.manifest, target.manifest, parts.name);
      if (!decision.allowed) throw new RpcError(ErrorCode.Forbidden, decision.reason);
      const contract = this.contracts.get(method);
      contract?.checkParams(params);
      try {
        await this.load(target.manifest.id);
      } catch {
        throw new RpcError(ErrorCode.Unavailable, `Extension "${target.manifest.id}" is not available`);
      }
      const result = await this.asking(target, target.peer!.request(method, params));
      return contract ? this.checkResult(target.manifest.id, contract, result) : result;
    }

    throw new RpcError(ErrorCode.MethodNotFound, `Unknown method "${method}"`);
  }

  /** Answer one extension's question about another. What the manifests settle is answered without starting anything. */
  private async lookUp(record: ExtensionRecord, extension: string, body: JsonObject): Promise<boolean> {
    const other = this.extensions.get(extension);
    switch (body.kind) {
      case 'exists':
        return other !== undefined;
      case 'link': {
        const name = requireString(body, 'name', HostMethod.Lookup);
        if (other && !other.links) await this.askLinks(other);
        return this.extensions.get(extension)?.links?.has(name) === true;
      }
      case 'method': {
        const name = requireString(body, 'name', HostMethod.Lookup);
        const version = typeof body.version === 'number' ? body.version : 1;
        if (!other || other === record || !decideCall(record.manifest, other.manifest, name).allowed) return false;
        return version <= (this.contracts.get(`${extension}.${name}`)?.definition.version ?? 1);
      }
      case 'ask': {
        const name = requireString(body, 'name', HostMethod.Lookup);
        const version = typeof body.version === 'number' ? body.version : 1;
        if (!other || other === record || !decideAsk(record.manifest, other.manifest, name).allowed) return false;
        if (this.overlayLimit('dialog') + this.overlayLimit('aside') === 0) return false; // nothing to show it in
        if (!other.answers) await this.askLinks(other);
        return version <= (this.extensions.get(extension)?.answers?.get(name)?.version ?? 0);
      }
      case 'partial': {
        const route = requireString(body, 'route', HostMethod.Lookup);
        const parsed = route.startsWith('/') ? parsePortalUrl(route) : undefined;
        if (!parsed) throw new RpcError(ErrorCode.InvalidParams, 'The route of a partial starts with "/"');
        return other !== undefined && other !== record && decideEmbed(record.manifest, other.manifest, parsed.path).allowed;
      }
      default:
        throw new RpcError(ErrorCode.InvalidParams, `"${HostMethod.Lookup}" cannot answer "${String(body.kind)}"`);
    }
  }

  /** Remember that an extension asked about another, so it can be told when the answer may have changed. */
  private watch(record: ExtensionRecord, extension: string): void {
    if (record.watches.size < 1_000) record.watches.add(extension);
  }

  private handshake(record: ExtensionRecord, params: JsonObject): Json {
    if (record.handshook) throw new RpcError(ErrorCode.InvalidRequest, 'Handshake already completed');
    const theirs = params.protocolVersion;
    if (typeof theirs !== 'string' || !isCompatibleVersion(theirs)) {
      throw new RpcError(
        ErrorCode.IncompatibleVersion,
        `Protocol ${String(theirs)} is not compatible with host protocol ${PROTOCOL_VERSION}`,
      );
    }
    const { metadata } = this.options;
    const result: HandshakeResult = {
      protocolVersion: PROTOCOL_VERSION,
      extensionId: record.manifest.id,
      components: this.components.types(),
      componentVersions: this.components.versions(),
      formats: [...new Set([...Object.keys(BUILTIN_FORMATS), ...(this.options.formats ?? [])])],
      surfaces: this.surfacesFor(record.manifest),
      metadata: (typeof metadata === 'function' ? metadata(record.manifest) : metadata) ?? null,
      overlays: OVERLAY_KINDS.filter((kind) => this.overlayLimit(kind) > 0),
      channels: [...new Set([...this.components.protocols(), ...(this.options.channels?.protocols ?? [])])],
      patch: true,
      binary: true,
      methods: this.methodsFor(record.manifest),
      tokens: this.tokens.describe(record.manifest),
    };
    record.binary = params.binary === true;
    record.handshook = true;
    record.onHandshake?.();
    record.onHandshake = undefined;
    return result;
  }

  // ---- overlays ---------------------------------------------------------

  /** The overlays currently open, oldest first. */
  overlays(): OverlayState[] {
    return [...this.openOverlays.values()].map((mount) => this.describeOverlay(mount));
  }

  /**
   * Close an overlay because the user dismissed it (Escape, the close button,
   * a click outside). The portal can always do this; extensions cannot refuse.
   */
  closeOverlay(id: string): void {
    const mount = this.openOverlays.get(id);
    if (mount) this.endOverlay(mount, { dismissed: true });
  }

  /** Run a component contract check, refusing or only reporting a failure as the portal chose. */
  private checkContract(extensionId: string, method: string, check: () => void): void {
    try {
      check();
    } catch (error) {
      if (this.options.invalidComponents !== 'warn' || !(error instanceof RpcError)) throw error;
      this.emitter.emit('violation', { extensionId, method, error });
    }
  }

  private overlayLimit(kind: OverlayKind): number {
    const setting = this.options.overlays?.[kind];
    if (!setting) return 0;
    return setting === true ? OVERLAY_DEFAULT_MAX[kind] : Math.max(0, setting.max ?? OVERLAY_DEFAULT_MAX[kind]);
  }

  /**
   * Whether the user can currently see something of this extension: it owns
   * the page, or is shown inside something that is visible. Without routing
   * the host cannot tell, and says yes.
   */
  private isOnScreen(record: ExtensionRecord, depth = 0): boolean {
    if (!this.current || this.current.extensionId === record.manifest.id) return true;
    if (depth > 8) return false;
    return [...record.partials.values()].some((mount) => {
      const embedder = this.extensions.get(mount.embedder);
      return !mount.disposed && embedder !== undefined && embedder !== record && this.isOnScreen(embedder, depth + 1);
    });
  }

  /** An extension asks the portal. Settles when the user has answered, or the answer stopped mattering. */
  private async ask(record: ExtensionRecord, body: JsonObject): Promise<Json> {
    const askedBy = record.manifest.id;
    const name = requireString(body, 'name', HostMethod.Ask);
    const answer = this.answers.get(name);
    if (!answer) throw new RpcError(ErrorCode.MethodNotFound, `This portal does not answer "${name}"`);
    this.checkMayAsk(record);
    answer.contract.checkParams(body.params);

    const wanted = new AbortController();
    let cancelled!: (result: AskResult) => void;
    const cancellation = new Promise<AskResult>((resolve) => (cancelled = resolve));
    const open: OpenAsk = {
      ...this.newAsk(record, name),
      cancel: () => {
        if (!this.finishAsk(open, true)) return;
        cancelled({ dismissed: true });
        wanted.abort();
      },
    };
    this.openAsks.add(open);
    this.emitter.emit('ask', stateOf(open));
    const answering = async (): Promise<AskResult> => {
      const value = await answer.handler(body.params, { askedBy, signal: wanted.signal });
      if (value === undefined) return { dismissed: true };
      return { dismissed: false, value: this.checkPortalResult(answer.contract, value) };
    };
    try {
      const result = await Promise.race([cancellation, answering()]);
      this.finishAsk(open, result.dismissed);
      return result as Json;
    } catch (error) {
      this.finishAsk(open, true);
      throw error;
    }
  }

  private checkMayAsk(record: ExtensionRecord): void {
    const id = record.manifest.id;
    if (!this.isOnScreen(record)) throw new RpcError(ErrorCode.Forbidden, 'Only an extension on screen can ask');
    if ([...this.openAsks].some((ask) => ask.askedBy === id)) throw new RpcError(ErrorCode.Forbidden, `"${id}" already has an ask open`);
    if (this.openAsks.size >= MAX_OPEN_ASKS) throw new RpcError(ErrorCode.Forbidden, `Too many open: at most ${MAX_OPEN_ASKS} asks`);
  }

  private newAsk(record: ExtensionRecord, name: string): Omit<OpenAsk, 'cancel'> {
    const seq = ++this.askSeq;
    return {
      seq,
      id: `ask:${seq}`,
      name,
      askedBy: record.manifest.id,
      // As for an overlay: what the extension is in the middle of is now waiting on the user.
      release: record.peer?.hold((method) => method !== ExtensionMethod.Ping),
    };
  }

  /**
   * An extension asks another. The one asked draws the content, in a frame of
   * the portal's, and is started if need be. Otherwise as `ask`.
   */
  private async askExtension(record: ExtensionRecord, ownerId: string, body: JsonObject): Promise<Json> {
    const name = requireString(body, 'name', HostMethod.Ask);
    const owner = this.extensions.get(ownerId);
    if (owner === record) throw new RpcError(ErrorCode.InvalidParams, 'An extension cannot ask itself');
    if (!owner) throw new RpcError(ErrorCode.Unavailable, `Extension "${ownerId.slice(0, 64)}" is not available`);
    const decision = decideAsk(record.manifest, owner.manifest, name);
    if (!decision.allowed) throw new RpcError(ErrorCode.Forbidden, decision.reason);
    this.checkMayAsk(record);

    let mount: PartialMount | undefined;
    let settle!: (result: AskResult) => void;
    const settled = new Promise<AskResult>((resolve) => (settle = resolve));
    const open: OpenAsk = {
      ...this.newAsk(record, name),
      answeredBy: ownerId,
      cancel: () => (mount ? this.endOverlay(mount, { dismissed: true }) : ended({ dismissed: true })),
    };
    const ended = (result: AskResult) => {
      if (!this.finishAsk(open, result.dismissed)) return;
      settle(result);
      // What was asked from this frame goes with it: a picker over a form that has closed has nobody to answer to.
      for (const ask of [...this.openAsks]) if (ask.askedBy === ownerId && ask.seq > open.seq) ask.cancel();
    };
    /** Put up the frame, or bring the one that is up in line with what is now known. */
    const show = (answer?: ExtensionAnswer) => {
      const kind = this.frameFor(answer?.frame ?? 'dialog', mount?.overlay!.kind);
      if (mount && mount.overlay!.kind !== kind) {
        this.openOverlays.delete(mount.surface);
        mount.disposed = true;
        this.emitter.emit('overlayClosed', { id: mount.surface, kind: mount.overlay!.kind, extensionId: ownerId, openedBy: open.askedBy, dismissed: false });
        mount = undefined;
      }
      mount ??= {
        surface: `answer:${++this.partialSeq}`,
        owner: ownerId,
        embedder: open.askedBy,
        embedderSurface: '',
        route: '/',
        depth: 1,
        status: 'loading',
        disposed: false,
      };
      mount.overlay = {
        kind,
        ...(answer?.title === undefined ? {} : { title: answer.title }),
        ...(answer?.size === undefined ? {} : { size: answer.size }),
        ask: { name, ended, ...(body.params === undefined ? {} : { params: body.params }), ...(answer ? { contract: answer.contract } : {}) },
      };
      this.openOverlays.set(mount.surface, mount);
      this.emitOverlay(mount);
      return mount;
    };

    this.openAsks.add(open);
    this.emitter.emit('ask', stateOf(open));
    try {
      if (!owner.answers) {
        // Nobody has needed to know what it answers yet, so it may have to start. The user sees that something is coming.
        show();
        await Promise.race([settled, this.askLinks(owner)]);
        if (!this.openAsks.has(open)) return (await settled) as Json;
        if (!owner.answers) throw new RpcError(ErrorCode.Unavailable, `Extension "${ownerId}" is not available`);
      }
      const answer = owner.answers.get(name);
      if (!answer) throw new RpcError(ErrorCode.MethodNotFound, `"${ownerId}" does not answer "${name}"`);
      answer.contract.checkParams(body.params);
      const shown = show(answer);
      owner.partials.set(shown.surface, shown);
      void this.fillPartial(shown);
    } catch (error) {
      open.cancel();
      throw error;
    }
    return (await settled) as Json;
  }

  /** The kind of overlay to answer in: the one asked for, or the other where the portal has none or no room. `held` is already up. */
  private frameFor(wanted: OverlayKind, held?: OverlayKind): OverlayKind {
    const room = (kind: OverlayKind) => {
      const open = [...this.openOverlays.values()].filter((mount) => mount.overlay!.kind === kind).length;
      return open - (held === kind ? 1 : 0) < this.overlayLimit(kind);
    };
    if (room(wanted)) return wanted;
    // An aside under a dialog could not be used, so a dialog becomes one only where there are no dialogs at all.
    if (wanted === 'aside' ? room('dialog') : this.overlayLimit('dialog') === 0 && room('aside')) return wanted === 'aside' ? 'dialog' : 'aside';
    throw new RpcError(ErrorCode.Forbidden, this.overlayLimit('dialog') + this.overlayLimit('aside') === 0 ? 'This portal shows no dialogs or asides' : 'Too many dialogs or asides are open');
  }

  /** What an extension answers another with, checked against the contract it registered itself. */
  private checkAnswer(name: string, contract: Contract, value: Json): void {
    try {
      contract.checkResult(value);
    } catch (error) {
      throw new RpcError(ErrorCode.InvalidResult, `That is not an answer to "${name}": ${String((error as Error).cause)}`);
    }
  }

  /** False if it was over already. */
  private finishAsk(ask: OpenAsk, dismissed: boolean): boolean {
    if (!this.openAsks.delete(ask)) return false;
    ask.release?.();
    this.emitter.emit('askClosed', { ...stateOf(ask), dismissed });
    return true;
  }

  /** What the portal's own handler returned. Breaking its contract is a bug to fix, not something to tell an extension about. */
  private checkPortalResult(contract: Contract, result: unknown): Json {
    try {
      return contract.checkResult(result);
    } catch (error) {
      console.error(`[sdux] ${(error as Error).message}: ${String((error as Error).cause)}`);
      throw error;
    }
  }

  private openOverlay(record: ExtensionRecord, body: JsonObject): Json {
    const id = record.manifest.id;
    const kind = body.kind as OverlayKind;
    if (!OVERLAY_KINDS.includes(kind)) throw new RpcError(ErrorCode.InvalidParams, '"kind" must be "dialog" or "aside"');
    const limit = this.overlayLimit(kind);
    if (limit === 0) throw new RpcError(ErrorCode.Forbidden, `This portal does not show a ${kind}`);
    if (!this.isOnScreen(record)) throw new RpcError(ErrorCode.Forbidden, `Only an extension on screen can open a ${kind}`);
    const open = [...this.openOverlays.values()].filter((mount) => mount.overlay!.kind === kind).length;
    if (open >= limit) throw new RpcError(ErrorCode.Forbidden, `Too many open: at most ${limit} ${kind}${limit === 1 ? '' : 's'}`);

    const route = requireString(body, 'route', HostMethod.Open);
    const parsed = route.startsWith('/') ? parsePortalUrl(route) : undefined;
    if (!parsed) throw new RpcError(ErrorCode.InvalidParams, '"route" must start with "/"');
    const ownerId = body.extension === undefined ? id : body.extension;
    const owner = typeof ownerId === 'string' ? this.extensions.get(ownerId) : undefined;
    if (!owner) throw new RpcError(ErrorCode.Forbidden, `Extension "${String(ownerId).slice(0, 64)}" is not available`);
    // An extension's own partial needs no grant; another's needs the same one as embedding it in a page.
    let pattern: string | undefined;
    if (owner !== record) {
      const decision = decideEmbed(record.manifest, owner.manifest, parsed.path);
      if (!decision.allowed) throw new RpcError(ErrorCode.Forbidden, decision.reason);
      pattern = decision.pattern;
    }
    const mount: PartialMount = {
      surface: `overlay:${++this.partialSeq}`,
      owner: owner.manifest.id,
      embedder: id,
      embedderSurface: '',
      route,
      ...(pattern === undefined ? {} : { pattern }),
      depth: 1,
      status: 'loading',
      disposed: false,
      overlay: {
        kind,
        ...(typeof body.title === 'string' ? { title: body.title.slice(0, 200) } : {}),
        ...(OVERLAY_SIZES.includes(body.size) ? { size: body.size as OverlaySize } : {}),
      },
    };
    // Whatever the opener was in the middle of may now be waiting on the user: an action handler
    // awaiting the answer to a dialog, typically. Those requests, and only those, stop being timed
    // until the overlay closes. The liveness check carries on.
    mount.overlay!.release = record.peer?.hold((method) => method !== ExtensionMethod.Ping);
    this.openOverlays.set(mount.surface, mount);
    owner.partials.set(mount.surface, mount);
    this.emitOverlay(mount);
    void this.fillPartial(mount);
    return { overlay: mount.surface };
  }

  private describeOverlay(mount: PartialMount): OverlayState {
    const owner = this.extensions.get(mount.owner);
    const source = mount.status === 'ready' ? owner?.sources.get(mount.surface) : undefined;
    return {
      id: mount.surface,
      kind: mount.overlay!.kind,
      extensionId: mount.owner,
      openedBy: mount.embedder,
      ...(mount.overlay!.title === undefined ? {} : { title: mount.overlay!.title }),
      ...(mount.overlay!.size === undefined ? {} : { size: mount.overlay!.size }),
      status: mount.status,
      ...(mount.message === undefined ? {} : { message: mount.message }),
      ...(mount.error === undefined ? {} : { error: mount.error }),
      ...(source && owner ? { tree: this.compose(owner, mount.surface, source) } : {}),
    };
  }

  private emitOverlay(mount: PartialMount): void {
    this.emitter.emit('overlay', this.describeOverlay(mount));
  }

  private endOverlay(mount: PartialMount, outcome: { dismissed: boolean; value?: Json }): void {
    if (!this.openOverlays.delete(mount.surface)) return;
    mount.overlay!.release?.();
    // Settled before its content goes, so that an answer is not taken for a dismissal.
    mount.overlay!.ask?.ended(outcome.dismissed ? { dismissed: true } : { dismissed: false, value: outcome.value ?? null });
    this.disposePartial(mount);
    const opener = this.extensions.get(mount.embedder);
    if (!mount.overlay!.ask && opener?.peer && opener.status === 'active') {
      const closed: ClosedParams = { overlay: mount.surface, ...outcome };
      opener.peer.notify(ExtensionMethod.Closed, closed);
    }
    this.emitter.emit('overlayClosed', {
      id: mount.surface,
      kind: mount.overlay!.kind,
      extensionId: mount.owner,
      openedBy: mount.embedder,
      dismissed: outcome.dismissed,
    });
  }

  // ---- partials ---------------------------------------------------------

  /** Refuse a tree whose partials this extension may not embed. Runs before anything is stored. */
  private checkPartials(record: ExtensionRecord, surface: string, tree: SduxNode): void {
    const id = record.manifest.id;
    let found = false;
    eachPartial(tree, (node) => {
      found = true;
      const target = node.props?.extension;
      const route = node.props?.route;
      if (typeof target !== 'string' || typeof route !== 'string' || !route.startsWith('/') || !parsePortalUrl(route)) {
        throw new RpcError(ErrorCode.InvalidTree, 'A partial needs an "extension" and a "route" starting with "/"');
      }
      if (target === id) throw new RpcError(ErrorCode.InvalidTree, 'An extension cannot embed its own partial');
      const provider = this.extensions.get(target);
      const { path } = parsePortalUrl(route)!;
      if (!provider) {
        // Extensions come and go, so a missing one costs its slot and not the page. Asking without the grant is still refused.
        if (requiresEmbed(record.manifest, target, path)) return;
        throw new RpcError(ErrorCode.Forbidden, `"${id}" does not require "${target}:${path}"`);
      }
      const decision = decideEmbed(record.manifest, provider.manifest, path);
      if (!decision.allowed) throw new RpcError(ErrorCode.Forbidden, decision.reason);
    });
    const depth = (record.partials.get(surface)?.depth ?? 0) + 1;
    if (found && depth > (this.options.maxPartialDepth ?? 4)) {
      throw new RpcError(ErrorCode.InvalidTree, 'Partials are nested too deeply');
    }
  }

  /** Bring the partials embedded in one surface in line with its current tree. */
  private reconcilePartials(record: ExtensionRecord, surface: string): void {
    const before = record.embeds.get(surface) ?? new Map<string, PartialMount>();
    const after = new Map<string, PartialMount>();
    const source = record.sources.get(surface);
    if (source) {
      eachPartial(source, (node, key) => {
        const owner = node.props!.extension as string;
        const route = node.props!.route as string;
        const existing = before.get(key);
        // Same slot asking for the same thing: leave it alone. A failed one gets another try.
        if (existing && existing.owner === owner && existing.route === route && existing.status !== 'error' && !existing.unserved) {
          before.delete(key);
          after.set(key, existing);
          return;
        }
        const provider = this.extensions.get(owner);
        const decision = provider && decideEmbed(record.manifest, provider.manifest, parsePortalUrl(route)!.path);
        const mount: PartialMount = {
          surface: `partial:${++this.partialSeq}`,
          owner,
          embedder: record.manifest.id,
          embedderSurface: surface,
          route,
          ...(decision?.allowed && decision.pattern !== undefined ? { pattern: decision.pattern } : {}),
          depth: (record.partials.get(surface)?.depth ?? 0) + 1,
          status: 'loading',
          disposed: false,
        };
        after.set(key, mount);
        if (!provider || !decision?.allowed) {
          // Checked again when an extension of this id is registered: see `revisitPartials`.
          mount.status = provider ? 'forbidden' : 'notFound';
          mount.error = decision && !decision.allowed ? decision.reason : `Extension "${owner}" is not in this portal`;
          mount.unserved = true;
          return;
        }
        provider.partials.set(mount.surface, mount);
        void this.fillPartial(mount);
      });
    }
    for (const stale of before.values()) this.disposePartial(stale);
    if (after.size > 0) record.embeds.set(surface, after);
    else record.embeds.delete(surface);
  }

  /** An extension came or went: look again at the slots it should fill, on whatever page they are. */
  private revisitPartials(owner: string): void {
    for (const embedder of [...this.extensions.values()]) {
      for (const [surface, mounts] of [...embedder.embeds]) {
        if (![...mounts.values()].some((mount) => mount.owner === owner && (mount.unserved || mount.status === 'error'))) continue;
        this.reconcilePartials(embedder, surface);
        this.refresh(embedder, surface);
      }
    }
  }

  private async fillPartial(mount: PartialMount): Promise<void> {
    try {
      await this.load(mount.owner);
      if (mount.disposed) return;
      const { path, query } = parsePortalUrl(mount.route)!;
      const request: PartialRequest = {
        surface: mount.surface,
        ...(mount.pattern === undefined ? {} : { pattern: mount.pattern }),
        path,
        query,
        embedder: mount.embedder,
        ...(mount.overlay ? { overlay: mount.overlay.kind } : {}),
      };
      const ask = mount.overlay?.ask;
      if (ask) request.ask = { name: ask.name, ...(ask.params === undefined ? {} : { params: ask.params }) };
      const result = await this.extensions.get(mount.owner)!.peer!.request(ExtensionMethod.Partial, request);
      const said = readOutcome(result);
      mount.status = said.status ?? 'ready';
      if (said.message !== undefined) mount.message = said.message;
    } catch (error) {
      mount.status = 'error';
      mount.error = error instanceof Error ? error.message : String(error);
    }
    this.changed(mount);
  }

  /** A partial's status changed: redraw whatever shows it. */
  private changed(mount: PartialMount): void {
    if (mount.disposed) return;
    if (mount.overlay) return this.emitOverlay(mount);
    const embedder = this.extensions.get(mount.embedder);
    if (embedder) this.refresh(embedder, mount.embedderSurface);
  }

  private disposePartial(mount: PartialMount): void {
    if (mount.disposed) return;
    mount.disposed = true;
    const owner = this.extensions.get(mount.owner);
    if (!owner) return;
    for (const nested of [...(owner.embeds.get(mount.surface)?.values() ?? [])]) this.disposePartial(nested);
    owner.embeds.delete(mount.surface);
    owner.sources.delete(mount.surface);
    if (owner.partials.delete(mount.surface) && owner.peer && owner.status === 'active') {
      owner.peer.notify(ExtensionMethod.PartialDisposed, { surface: mount.surface });
    }
    // What was asked from a part of the page that has gone goes with it.
    for (const ask of [...this.openAsks]) {
      const asker = this.extensions.get(ask.askedBy);
      if (asker && !this.isOnScreen(asker)) ask.cancel();
    }
  }

  /**
   * The tree a portal renders for a surface: context resolved, and each
   * partial node filled with its owner's tree. A partial's tree starts from
   * empty context, so nothing of the embedder's reaches the other extension.
   */
  private compose(record: ExtensionRecord, surface: string, source: SduxNode): SduxNode {
    const embeds = record.embeds.get(surface);
    let anonymous = 0;
    const fill = (node: SduxNode): SduxNode => {
      if (node.type !== PARTIAL) return node.children ? { ...node, children: node.children.map(fill) } : node;
      const mount = embeds?.get(node.id ?? `@${anonymous++}`);
      const owner = mount && this.extensions.get(mount.owner);
      const inner = mount?.status === 'ready' ? owner?.sources.get(mount.surface) : undefined;
      return {
        type: PARTIAL,
        ...(node.id === undefined ? {} : { id: node.id }),
        props: {
          extension: node.props?.extension,
          route: node.props?.route,
          status: mount?.status ?? 'error',
          ...(mount?.message === undefined ? {} : { message: mount.message }),
          ...(mount?.error === undefined ? {} : { error: mount.error }),
        },
        children: inner ? [this.compose(owner!, mount!.surface, inner)] : [],
      };
    };
    return fill(resolveContext(source));
  }

  /** Recompose and emit the page a surface belongs to. For a partial's surface that is its embedder's. */
  private refresh(record: ExtensionRecord, surface: string, updatedId?: string, patchedIds?: string[]): void {
    const mount = record.partials.get(surface);
    if (mount) return this.changed(mount);
    const source = record.sources.get(surface);
    if (!source) return;
    const tree = this.compose(record, surface, source);
    record.trees.set(surface, tree);
    this.emitter.emit('render', {
      extensionId: record.manifest.id,
      surface,
      tree,
      ...(updatedId === undefined ? {} : { updatedId }),
      ...(patchedIds === undefined ? {} : { patchedIds }),
    });
  }

  private requireSurface(record: ExtensionRecord, body: JsonObject, method: string): string {
    const surface = requireString(body, 'surface', method);
    if (record.partials.has(surface)) return surface; // a partial this extension is serving
    if (!this.surfacesFor(record.manifest).includes(surface)) {
      throw new RpcError(ErrorCode.UnknownSurface, `Surface "${surface}" is not available`);
    }
    return surface;
  }
}

export function createHost(options: HostOptions): SduxHost {
  return new SduxHost(options);
}
