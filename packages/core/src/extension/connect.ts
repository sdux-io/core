import { ErrorCode, RpcError } from '../protocol/errors';
import { splitMethod, type Json, type JsonObject } from '../protocol/jsonrpc';
import {
  ExtensionMethod,
  HostMethod,
  PROTOCOL_VERSION,
  isBytes,
  type ActionInvocation,
  type ChannelData,
  type ChannelParams,
  type HandshakeParams,
  type HandshakeResult,
  type ClosedParams,
  type NotifyLevel,
  type OpenParams,
  type OpenResult,
  type OutcomeStatus,
  type OverlayKind,
  type OverlaySize,
  type PartialRequest,
  type RouteRequest,
  type TokenParams,
  type TokenResult,
} from '../protocol/messages';
import { extensionLink, type LinkParams, type LinksResult, type LookupParams, type LookupResult, type WatchParams } from '../protocol/link';
import type { AnswerInfo, AskParams, AskResult } from '../protocol/ask';
import { RpcPeer } from '../rpc/peer';
import { defineAsk, type AnyAskDefinition, type AskParamsOf, type AskValueOf } from '../schema/ask';
import type { AnyMethodDefinition, ParamsArgs, ParamsOf, ResultOf } from '../schema/method';
import { CHANNEL_PROTOCOL_PATTERN, type ChannelMode, type SduxAction, type SduxChannel, type SduxNode } from '../schema/node';
import { messagePortTransport } from '../transport/message-port';
import type { Transport } from '../transport/types';
import { acquirePort, takeTestTransport, type BootstrapOptions } from './bootstrap';
import { LiveViews, type LiveView, type State, type StateMap, type StateMapOptions } from './live';
import { PatternTable, Router, type RouteHandler, type RouteOptions, type RouteParams } from './router';

export interface ChannelOptions {
  /** What is spoken over the channel, e.g. `yjs`. Must be the one the component expects. */
  protocol: string;
  /**
   * A name for what the channel carries, e.g. `notes/7`. Asking again with
   * the same name gives the same channel, so a view function can call
   * `ext.channel` each time it runs. Without a name every call makes a new one.
   */
  name?: string;
  /** `write` (the default) lets the portal component send too. `read` makes the channel one-way. */
  mode?: ChannelMode;
}

/**
 * The extension's end of a channel: a stream of messages between it and the
 * portal components showing a node that carries `ref`.
 */
export interface Channel {
  /** Put this in the prop the component's definition lists under `channels`. */
  readonly ref: SduxChannel;
  /** Whether a portal component is listening right now. */
  readonly open: boolean;
  /** Whether bytes can be sent as they are: the portal said at handshake that it relays them. */
  readonly binary: boolean;
  /**
   * Send to every component listening. Returns false, sending nothing, while
   * nobody is. Throws for bytes where `binary` is false.
   */
  send(data: ChannelData): boolean;
  /** Messages from portal components. Never called on a `read` channel. */
  onMessage(listener: (data: ChannelData) => void): () => void;
  /**
   * Run each time a component starts listening where none was: the moment to
   * send what a newcomer needs. It can run again without `onClose` in between,
   * when listeners left and came back quickly; anything sent meanwhile reached nobody.
   */
  onOpen(listener: () => void): () => void;
  /** Run when nobody is listening any more. The channel can open again. */
  onClose(listener: () => void): () => void;
  /** Finish with the channel. Components showing it are told, and the name can be used afresh. */
  close(): void;
}

const CHANNEL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_\-/:.]{0,127}$/;

interface ChannelState {
  channel: Channel;
  open: boolean;
  messages: Set<(data: ChannelData) => void>;
  opened: Set<() => void>;
  closed: Set<() => void>;
}

export interface ConnectOptions extends BootstrapOptions {
  /** Use an existing channel instead of bootstrapping from the portal. Mainly for tests. */
  transport?: Transport;
}

export interface PartialContext<Params = Record<string, string>> {
  /** The route the embedding extension asked for. */
  path: string;
  params: Params;
  query: Record<string, string>;
  /** A surface private to this one embedding. Use it with `ext.update` to change the partial later. */
  surface: string;
  /** Id of the extension that embedded the partial. */
  embedder: string;
  /** Run when the partial is removed from the page, or the overlay it fills is closed. */
  onDispose(listener: () => void): void;
  /**
   * Like `ext.action`, for a handler created inside this partial: it is
   * released when the partial goes away, so a closure per embedding does not
   * pile up. Create it in the handler, not inside a view function.
   *
   *     const open = ext.state(false);
   *     const toggle = partial.action(() => open.update((is) => !is));
   */
  action<E = Json, P = Json, C = JsonObject>(handler: ActionHandler<E, P, C>, params?: P & Json): SduxAction;
  /** Set when the partial is the content of a dialog or aside opened with `ext.open`. */
  overlay?: OverlayKind;
  /** Close the overlay this partial fills, handing `value` to whoever opened it. Fails for a partial in a page. */
  close(value?: Json): Promise<void>;
}

/** How an overlay ended. `dismissed`: the user or the portal closed it, so there is no `value`. */
export interface OverlayResult<T = Json> {
  dismissed: boolean;
  value?: T;
}

export type OpenOptions = {
  kind: OverlayKind;
  /** Plain text for the portal's frame. */
  title?: string;
  size?: OverlaySize;
} & (
  | {
      /** A partial to show: one of this extension's own, or `extension`'s if the manifests grant embedding it. */
      route: string;
      extension?: string;
    }
  | {
      /** The content itself: a tree, or a function like a partial handler that returns one. */
      content: SduxNode | PartialHandler;
    }
);

/** Resolves when the overlay has closed. `close()` closes it from the opener's side. */
export interface OpenedOverlay<T = Json> extends Promise<OverlayResult<T>> {
  close(): Promise<void>;
}

/**
 * Return the partial's tree, a function that builds it (a live view: it is
 * rendered again whenever state it reads changes), `{ notFound: true }` or
 * `{ status: 'forbidden' | 'error' | 'notFound', message }` when there is nothing to show, or
 * nothing after rendering to `surface` yourself.
 */
export type PartialHandler<Params = Record<string, string>> = (
  partial: PartialContext<Params>,
) => PartialContent | Promise<PartialContent>;
export type PartialContent = SduxNode | (() => SduxNode) | { notFound: true; message?: string } | { status: OutcomeStatus; message?: string } | void;

export interface GetTokenOptions {
  scopes?: string[];
  /** Skip the cache, here and in the portal: use after the token was rejected. */
  forceRefresh?: boolean;
  /** The portal may need to involve the user, so this defaults to 65 000 ms rather than the usual timeout. */
  timeoutMs?: number;
}

/** A cached token is reused until this long before it expires. */
const TOKEN_EXPIRY_MARGIN_MS = 30_000;

export type MethodHandler = (params: Json | undefined) => Json | undefined | void | Promise<Json | undefined | void>;
/** `context` is the merged node context: see `SduxNode.context`. */
export type ActionHandler<E = Json, P = Json, C = JsonObject> = (event: E, params: P, context: C) => unknown;

/** What one extension can find out about another. Every answer is false when the other one is not in the portal. */
export interface OtherExtension {
  readonly id: string;
  /** Whether it is in this portal. It may not have been started, and this does not start it. */
  exists(): Promise<boolean>;
  readonly supports: {
    /**
     * Whether it has registered a link of this name. Only the extension
     * itself knows, so the first time anyone asks, the portal starts it.
     * Says nothing about whether any one thing exists or may be seen.
     */
    link(type: string): Promise<boolean>;
    /**
     * Whether this extension may call a method of it: this one's manifest
     * requires it and the other's permits it. Give the method's name without
     * the extension's id, or a definition, which checks its contract version
     * too. The answer is as of now, where `ext.canCall` is as of connecting.
     */
    method(method: string | AnyMethodDefinition, version?: number): Promise<boolean>;
    /** Whether this extension may embed the partial at this route, by the same two manifests. */
    partial(route: string): Promise<boolean>;
    /**
     * Whether it answers this, at the definition's version or later, and the
     * two manifests let this extension ask. Only then is it started, the
     * first time, to find out what it answers.
     */
    ask(definition: AnyAskDefinition | string): Promise<boolean>;
  };
  /**
   * Ask it for something the user answers in an interface of its own, and
   * wait. As `ext.portal.ask`, but this extension's manifest has to require
   * it and the other's to permit it. It is started if need be.
   *
   *     const { dismissed, value } = await ext.extension('ticketing').ask(pickTicket, { project: 'web' });
   */
  ask<D extends AnyAskDefinition>(definition: D, ...params: ParamsArgs<AskParamsOf<D>>): Promise<AskResult<AskValueOf<D>>>;
  /**
   * A link to one of its pages, for anywhere a link can be written. Values
   * named in the route go into its path and the rest into its query. Values
   * end up in the address bar: put nothing secret in them.
   */
  link(type: string, params?: LinkParams): string;
  /** Run when it is added to the portal, removed or replaced, or its links or answers change: the moment to ask again. */
  onChange(listener: () => void): () => void;
}

/** Another extension's ask, as the handler that answers it sees it. */
export interface AnswerContext<D extends AnyAskDefinition = AnyAskDefinition> {
  /** What was sent, checked against the contract. */
  params: AskParamsOf<D>;
  /** The id of the extension that asked. The portal fills it in, so it can be trusted. */
  askedBy: string;
  /** The user chose this. Closes the frame. Rejects, and leaves it open, if the value breaks the contract. */
  answer(value: AskValueOf<D>): Promise<void>;
  /** The user chose nothing. Closes the frame, as the portal's own close button does. */
  dismiss(): Promise<void>;
  /** The private surface the content is drawn on, for `ext.update`. */
  surface: string;
  /** Which frame the portal drew. */
  overlay: OverlayKind;
  /** Run when the frame closes, however that happens. */
  onDispose(listener: () => void): void;
  /** Like `ext.action`, for a handler created here: it is released when the frame closes. */
  action<E = Json, P = Json, C = JsonObject>(handler: ActionHandler<E, P, C>, params?: P & Json): SduxAction;
}

/** Returns what to show, as a partial's handler does. */
export type AnswerHandler<D extends AnyAskDefinition = AnyAskDefinition> = (context: AnswerContext<D>) => PartialContent | Promise<PartialContent>;

export interface AnswerOptions {
  /** Plain text for the portal's frame. */
  title?: string;
  /** The frame you would like. Default `dialog`. The portal uses the other where it has none, or no room. */
  frame?: OverlayKind;
  size?: OverlaySize;
}

/** The portal, as something to ask. */
export interface PortalHandle {
  /**
   * Ask for something the user has to answer, and wait for it. The portal
   * shows its own dialog, aside or whatever it likes, so this extension never
   * sees what the answer was chosen from. There is no timeout, and an action
   * handler may await it.
   *
   *     const { dismissed, value } = await ext.portal.ask(lookupIdentities, { multiple: true });
   *     if (dismissed) return;
   *
   * Rejects if the portal does not answer it, or this extension is not on
   * screen or already has an ask open.
   */
  ask<D extends AnyAskDefinition>(definition: D, ...params: ParamsArgs<AskParamsOf<D>>): Promise<AskResult<AskValueOf<D>>>;
  readonly supports: {
    /** Whether the portal answers this, at the definition's version or later. */
    ask(definition: AnyAskDefinition | string): Promise<boolean>;
  };
}

/** A lookup may have to wait for the other extension to start. */
const LOOKUP_TIMEOUT_MS = 30_000;

/** The extension's handle on the portal. */
export interface SduxExtension {
  /** The id the portal registered this extension under. */
  readonly id: string;
  /** What the portal told us at handshake. */
  readonly host: Readonly<HandshakeResult>;
  /**
   * Whether the portal advertised this component type, and at least this
   * version of its contract if one is given. True when it advertised nothing.
   */
  supports(type: string, version?: number): boolean;
  /**
   * Whether this extension could call a method when it connected: one the
   * portal offers, or one of another extension that the manifests allow.
   * Give a definition and its contract version is checked too.
   */
  canCall(method: string | AnyMethodDefinition, version?: number): boolean;

  /** Replace everything this extension shows on a surface. */
  render(surface: string, tree: SduxNode): Promise<void>;
  /** Shallow-merge props into one node (by `id`) of the tree already on a surface. */
  update(surface: string, id: string, props: JsonObject): Promise<void>;
  /** Replace one node's `context`. Actions beneath it pick up the change. */
  setContext(surface: string, id: string, context: JsonObject): Promise<void>;
  /** Clear a surface. */
  dispose(surface: string): Promise<void>;
  /**
   * Hold a value whose changes redraw whatever shows it. Read it with `get()`
   * inside a view function; every view that did is rendered again after `set`
   * or `update`, wherever it is on screen.
   *
   *     const notes = ext.state<Record<string, number>>({});
   */
  state<T>(initial: T): State<T>;
  /**
   * State per key, for data that would otherwise grow with everything ever
   * shown. Each key's value is made by `initial` when first read, a view is
   * redrawn only for the keys it read, and a key no view reads is forgotten
   * after `keepMs`. Keep the data itself somewhere it can be read again.
   *
   *     const notes = ext.stateMap<string, number>((id) => saved.get(id) ?? 0);
   */
  stateMap<K, V>(initial: (key: K) => V, options?: StateMapOptions): StateMap<K, V>;
  /**
   * Keep a surface showing `build()`: it runs now and again whenever state it
   * read changes. Resolves once the first render is accepted. Rendering or
   * disposing the surface any other way ends the view. For a partial or
   * overlay, return the function from the handler instead.
   *
   *     await ext.view('main', () => page(notes.get()));
   */
  view(surface: string, build: () => SduxNode): Promise<LiveView>;
  /** Render pending live-view changes now; resolves when the portal has them. Rarely needed outside tests. */
  flush(): Promise<void>;
  /**
   * Ask the portal to go to a URL: relative to this extension's mount
   * (`invoices/7`), an absolute portal path, or an external URL. The portal
   * decides; if it agrees, the matching route handler runs.
   */
  navigate(to: string, options?: { state?: Json; replace?: boolean }): Promise<void>;
  /**
   * Handle the paths below this extension's mount that match `pattern`.
   * `:name` captures one segment and a trailing `*` captures the rest; both
   * arrive decoded in `params`. The most specific pattern wins.
   *
   *     ext.route('/invoices/:id', ({ params }) => showInvoice(params.id));
   *
   * With `{ link: 'invoice' }` the route has a name that other extensions
   * can link to it by, without knowing the pattern.
   */
  route<Pattern extends string>(pattern: Pattern, handler: RouteHandler<RouteParams<Pattern>>, options?: RouteOptions): void;
  /**
   * Another extension, by the id the portal gave it: whether it is there,
   * what it supports, and links to its pages.
   *
   *     const ticketing = ext.extension('ticketing');
   *     if (await ticketing.supports.link('ticket')) ui.link({ text: id, href: ticketing.link('ticket', { id }) });
   */
  extension(id: string): OtherExtension;
  /** The portal: what it can be asked for. */
  readonly portal: PortalHandle;
  /**
   * Offer a piece of UI that other extensions may embed with `sdux.partial`,
   * once this extension's manifest `permits.embed` lists the same pattern and
   * theirs `requires` it. Patterns work as in
   * `route`, but partials are a separate set: a page route is never embeddable
   * and a partial never answers a URL.
   *
   *     ext.partial('/customers/:id/card', ({ params }) => customerCard(params.id));
   */
  partial<Pattern extends string>(pattern: Pattern, handler: PartialHandler<RouteParams<Pattern>>): void;
  /**
   * Answer other extensions' asks. The content is ordinary sdux interface,
   * in a frame of the portal's that says it is from this extension. Who may
   * ask is for the manifest: `permits: { ask: { pickTicket: ['wiki'] } }`.
   * Register answers straight after `connect()`, as for routes with links.
   *
   *     ext.answer(pickTicket, ({ params, answer }) => ticketList(params.project, answer), { title: 'Choose a ticket' });
   */
  answer<D extends AnyAskDefinition>(definition: D, handler: AnswerHandler<D>, options?: AnswerOptions): void;
  /** Handle any path no pattern matches. Without this, such paths are reported to the portal as not found. */
  onRoute(handler: RouteHandler): void;
  /** Run when the portal navigates away to something this extension does not own. It keeps running. */
  onLeave(listener: () => void): () => void;
  notify(message: string, options?: { level?: NotifyLevel; title?: string }): Promise<void>;

  /**
   * Turn a function into an action descriptor that can be placed in props.
   * Whatever the handler returns goes back to the portal component that fired
   * it; `sdux.form` uses that for `FormSubmitResult`.
   * The same function always maps to the same action, so hoist handlers
   * rather than creating closures per render; put per-item data in `params`.
   * An action made here lasts as long as the extension: inside a partial or
   * overlay, use the `action` the handler is given for closures of its own.
   */
  action<E = Json, P = Json, C = JsonObject>(handler: ActionHandler<E, P, C>, params?: P & Json): SduxAction;
  /**
   * Open a channel to the portal components that will show a node: a stream
   * of messages in both directions (or one, with `mode: 'read'`) that does
   * not go through render. It is how state that many people edit at once,
   * such as a shared document, reaches a component. The host relays the
   * messages and does not look inside them.
   *
   *     const notes = ext.channel({ protocol: 'yjs', name: `notes/${id}` });
   *     editor({ content: notes.ref });
   */
  channel(options: ChannelOptions): Channel;
  /**
   * Expose `<id>.<name>` to the portal (and to extensions it permits).
   * Calls that arrive early are held until the task after `connect()`
   * resolves, so methods registered straight after it never miss one.
   */
  expose(name: string, handler: MethodHandler): void;
  /**
   * The same, for a method with a contract from `defineMethod`, which types
   * the handler. The checking is the host's: it compares calls and results
   * with the contract in this extension's manifest.
   */
  expose<D extends AnyMethodDefinition>(definition: D, handler: (params: ParamsOf<D>) => ResultOf<D> | Promise<ResultOf<D>>): void;
  /** Build a descriptor for a method registered with `expose`; its handler receives `{ params, event, context }`. */
  actionFor(name: string, params?: Json): SduxAction;

  /** Call any host method: a portal API such as `portal.getUser`, or another extension's method. */
  call<T extends Json = Json>(method: string, params?: Json): Promise<T>;
  /** The same by definition, which types the params and the result. */
  call<D extends AnyMethodDefinition>(definition: D, ...params: ParamsArgs<ParamsOf<D>>): Promise<ResultOf<D>>;

  /**
   * Open a dialog (modal) or an aside (beside the page) and wait for it to
   * close. The content is a partial, given by `route` or inline as `content`;
   * it ends the overlay with its `close(value)`. `ext.host.overlays` lists
   * the kinds the portal offers.
   *
   *     const { dismissed, value } = await ext.open({ kind: 'dialog', title: 'Delete?', content: confirmTree });
   */
  open<T extends Json = Json>(options: OpenOptions): OpenedOverlay<T>;
  /**
   * Ask the portal for an access token. `resource` is `'self'` for this
   * extension's own backend, a shared resource its manifest requires, or
   * omitted for the portal's default; `ext.host.tokens` lists what is
   * available. Tokens are kept until shortly before they expire, so call this
   * before each request rather than holding on to the result.
   */
  getToken(resource?: string, options?: GetTokenOptions): Promise<TokenResult>;
  /**
   * `fetch` with a token from the portal attached. The URL must be absolute.
   * If the portal said where the resource's token belongs, any other origin
   * is refused. A 401 is retried once with a fresh token.
   *
   *     const response = await ext.fetch('https://api.example.com/invoices', { resource: 'self' });
   */
  fetch(url: string | URL, init?: RequestInit & { resource?: string; scopes?: string[] }): Promise<Response>;

  /** Run when the portal is about to tear this extension down. */
  onShutdown(listener: (reason?: string) => void): () => void;
  close(): void;
}

/**
 * Connect to the portal that loaded this extension and complete the handshake.
 * Works unchanged in the extension's iframe page or in a worker started with `startWorker`.
 */
export async function connect(options: ConnectOptions = {}): Promise<SduxExtension> {
  const transport = options.transport ?? takeTestTransport() ?? messagePortTransport(await acquirePort(options));

  const methods = new Map<string, MethodHandler>();
  const actionIds = new Map<ActionHandler<never, never, never>, string>();
  const shutdownListeners = new Set<(reason?: string) => void>();
  const leaveListeners = new Set<() => void>();
  /** Who wants to hear about another extension, by its id. */
  const changeListeners = new Map<string, Set<() => void>>();
  /** Whether the host has asked for the links, so later ones have to be reported. */
  let linksAsked = false;
  const router = new Router();
  const partials = new PatternTable<PartialHandler<never>>();
  const partialDisposers = new Map<string, (() => void)[]>();
  /** What this extension answers others, by name. */
  const answers = new Map<string, { info: AnswerInfo; handler: AnswerHandler<never> }>();
  /** Content passed straight to `open`, served like a partial that only this extension can ask for. */
  const inlinePartials = new Map<string, PartialHandler<never>>();
  const overlayWaiters = new Map<string, (result: OverlayResult) => void>();
  const closedEarly = new Map<string, OverlayResult>();
  const channels = new Map<string, ChannelState>();
  let nextChannel = 1;
  let nextInline = 1;
  let nextAction = 1;
  let openGate!: () => void;
  const gate = new Promise<void>((resolve) => (openGate = resolve));

  /** What others can use of this extension by name. Params and results are JSON Schema, so JSON, whatever their types say. */
  const registered = () => ({ links: router.links, answers: Object.fromEntries([...answers].map(([name, { info }]) => [name, info])) }) satisfies LinksResult as unknown as Json;

  const peer = new RpcPeer(transport, {
    timeoutMs: options.timeoutMs ?? 10_000,
    onError: (error) => console.error('[sdux]', error),
    async handler(method, params) {
      if (method === ExtensionMethod.Ping) return 'pong';
      await gate;
      if (method === ExtensionMethod.Shutdown) {
        const reason =
          typeof params === 'object' && params !== null && !Array.isArray(params) && typeof params.reason === 'string'
            ? params.reason
            : undefined;
        for (const listener of [...shutdownListeners]) listener(reason);
        return null;
      }
      if (method === ExtensionMethod.Route) {
        const { path, query, state } = params as RouteRequest;
        return router.dispatch(path, query, state);
      }
      if (method === ExtensionMethod.Links) {
        linksAsked = true;
        return registered();
      }
      if (method === ExtensionMethod.ExtensionChanged) {
        for (const listener of [...(changeListeners.get((params as WatchParams).extension) ?? [])]) listener();
        return null;
      }
      if (method === ExtensionMethod.Partial) {
        const { surface, pattern, path, query, embedder, overlay, ask } = params as PartialRequest;
        // With a pattern, the host has checked the grant for that one partial; a more specific sibling must
        // not answer instead. Without one, this extension is asking for its own, inline content included.
        const inline = pattern === undefined ? inlinePartials.get(path) : undefined;
        const answering = ask && answers.get(ask.name);
        const found = ask ? answering && { handler: answering.handler as unknown as PartialHandler<never>, params: ask.params } : inline ? { handler: inline, params: {} } : pattern === undefined ? partials.find(path) : partials.exact(pattern, path);
        if (!found) return { notFound: true };
        const disposers: (() => void)[] = [];
        partialDisposers.set(surface, disposers);
        const close = async (value?: Json) => {
          if (!overlay) throw new Error('Only a partial shown in a dialog or aside can close it');
          await peer.request(HostMethod.Close, { overlay: surface, ...(value === undefined ? {} : { value }) });
        };
        const result = await found.handler({
          ...(ask ? { askedBy: embedder, answer: (value: Json) => close(value), dismiss: () => close() } : { path, query, embedder, close }),
          params: found.params,
          surface,
          onDispose: (listener: () => void) => void disposers.push(listener),
          action: (handler: ActionHandler<never, never, never>, actionParams?: Json) => {
            const fresh = !actionIds.has(handler);
            const method = registerAction(handler);
            // One that `ext.action` registered first belongs to the extension and stays.
            if (fresh) {
              disposers.push(() => {
                actionIds.delete(handler);
                methods.delete(method);
              });
            }
            return actionParams === undefined ? { $action: method } : { $action: method, params: actionParams };
          },
          ...(overlay ? { overlay } : {}),
        } as never);
        if (typeof result === 'function') {
          disposers.push(() => live.drop(surface));
          await live.view(surface, result);
        } else if (result && !('type' in result)) {
          // Nothing to show: pass on why, and what to tell the user.
          const status = 'status' in result ? result.status : 'notFound';
          return { status, ...(result.message === undefined ? {} : { message: result.message }) };
        }
        else if (result) await peer.request(HostMethod.Render, { surface, tree: result });
        return {};
      }
      if (method === ExtensionMethod.PartialDisposed) {
        const surface = (params as { surface: string }).surface;
        for (const listener of partialDisposers.get(surface) ?? []) listener();
        partialDisposers.delete(surface);
        return null;
      }
      if (method === ExtensionMethod.Closed) {
        const { overlay, dismissed, value } = params as ClosedParams;
        const result: OverlayResult = { dismissed, ...(value === undefined ? {} : { value }) };
        const waiter = overlayWaiters.get(overlay);
        overlayWaiters.delete(overlay);
        if (waiter) waiter(result);
        else closedEarly.set(overlay, result);
        return null;
      }
      if (method === ExtensionMethod.ChannelOpen || method === ExtensionMethod.ChannelClosed || method === ExtensionMethod.ChannelMessage) {
        const { channel, data } = params as ChannelParams;
        const state = channels.get(channel);
        if (!state) return null; // closed here a moment ago
        if (method === ExtensionMethod.ChannelMessage) {
          // The host never relays these on a read channel; refusing here too costs nothing.
          if (state.channel.ref.mode === 'write' && (typeof data === 'string' || isBytes(data))) for (const listener of [...state.messages]) listener(data);
          return null;
        }
        const open = method === ExtensionMethod.ChannelOpen;
        // Open can arrive twice running: listeners left and came back before the portal called it closed.
        if (!open && !state.open) return null;
        state.open = open;
        for (const listener of [...(open ? state.opened : state.closed)]) listener();
        return null;
      }
      if (method === ExtensionMethod.Leave) {
        for (const listener of [...leaveListeners]) listener();
        return null;
      }
      const handler = methods.get(method);
      if (!handler) throw new RpcError(ErrorCode.MethodNotFound, `Unknown method "${method}"`);
      return handler(params);
    },
  });

  let host: HandshakeResult;
  try {
    const hello: HandshakeParams = { protocolVersion: PROTOCOL_VERSION, sdk: '@sduxio/core', binary: true };
    host = await peer.request<HandshakeResult>(HostMethod.Handshake, hello);
  } catch (error) {
    peer.close();
    throw error;
  }
  setTimeout(openGate, 0);
  const id = host.extensionId;
  const qualify = (name: string) => `${id}.${name}`;
  /** The method name an action handler answers to, registering it the first time. */
  const registerAction = (handler: ActionHandler<never, never, never>): string => {
    let method = actionIds.get(handler);
    if (!method) {
      method = qualify(`$action-${nextAction++}`);
      actionIds.set(handler, method);
      methods.set(method, async (raw) => {
        const invocation = raw as ActionInvocation;
        const result = await handler(invocation.event as never, invocation.params as never, (invocation.context ?? {}) as never);
        return (result ?? null) as Json;
      });
    }
    return method;
  };
  const send = async (method: string, params: Json): Promise<void> => {
    await peer.request(method, params);
  };

  const live = new LiveViews({
    render: (target, tree) => send(HostMethod.Render, { surface: target, tree }),
    // `host` is assigned by the handshake, before any view can exist.
    patch: (target, ops) => (host.patch ? send(HostMethod.Patch, { surface: target, ops } as unknown as Json) : Promise.reject(new RpcError(ErrorCode.InvalidParams, 'The portal does not take patches'))),
    onError: (error) => console.error('[sdux] live view', error),
  });

  const open = <T extends Json>(options: OpenOptions): OpenedOverlay<T> => {
    let route: string;
    let inlinePath: string | undefined;
    if ('content' in options) {
      const { content } = options;
      route = inlinePath = `/$inline/${nextInline++}`;
      inlinePartials.set(inlinePath, (typeof content === 'function' ? content : () => content) as PartialHandler<never>);
    } else {
      route = options.route;
    }
    const request: OpenParams = {
      kind: options.kind,
      route,
      ...('extension' in options && options.extension !== undefined ? { extension: options.extension } : {}),
      ...(options.title === undefined ? {} : { title: options.title }),
      ...(options.size === undefined ? {} : { size: options.size }),
    };
    const opened = peer.request<OpenResult>(HostMethod.Open, request);
    const closed = opened
      .then(
        ({ overlay }) =>
          new Promise<OverlayResult<T>>((resolve) => {
            const early = closedEarly.get(overlay);
            closedEarly.delete(overlay);
            if (early) resolve(early as OverlayResult<T>);
            else overlayWaiters.set(overlay, resolve as (result: OverlayResult) => void);
          }),
      )
      .finally(() => inlinePath !== undefined && inlinePartials.delete(inlinePath));
    return Object.assign(closed, {
      close: async () => {
        const { overlay } = await opened;
        await peer.request(HostMethod.Close, { overlay });
      },
    });
  };

  const lookup = async (params: LookupParams): Promise<boolean> => {
    try {
      return (await peer.request<LookupResult>(HostMethod.Lookup, params, { timeoutMs: LOOKUP_TIMEOUT_MS })).found === true;
    } catch (error) {
      // A portal from before extensions could ask: nothing it has can be relied on.
      if (error instanceof RpcError && error.code === ErrorCode.MethodNotFound) return false;
      throw error;
    }
  };

  const ask = <D extends AnyAskDefinition>({ name }: D, params: unknown, extension?: string) =>
    peer.request(
      HostMethod.Ask,
      { name, ...(params === undefined ? {} : { params: params as Json }), ...(extension === undefined ? {} : { extension }) } satisfies AskParams,
      { timeoutMs: false },
    ) as Promise<Json> as Promise<AskResult<AskValueOf<D>>>;
  const supportsAsk = (definition: AnyAskDefinition | string, extension?: string) => {
    const { name, version = 1 } = typeof definition === 'string' ? { name: definition } : definition;
    return lookup({ ...(extension === undefined ? {} : { extension }), kind: 'ask', name, version });
  };

  const tokenCache = new Map<string, TokenResult>();
  const tokenRequests = new Map<string, Promise<TokenResult>>();
  const getToken = (resource?: string, extra: GetTokenOptions = {}): Promise<TokenResult> => {
    const key = JSON.stringify([resource ?? null, [...(extra.scopes ?? [])].sort()]);
    const cached = tokenCache.get(key);
    if (!extra.forceRefresh && cached && cached.expiresAt - TOKEN_EXPIRY_MARGIN_MS > Date.now()) return Promise.resolve({ ...cached });
    const requestKey = `${key}${extra.forceRefresh ? '!' : ''}`;
    let pending = tokenRequests.get(requestKey);
    if (!pending) {
      const params: TokenParams = {
        ...(resource === undefined ? {} : { resource }),
        ...(extra.scopes === undefined ? {} : { scopes: extra.scopes }),
        ...(extra.forceRefresh ? { forceRefresh: true } : {}),
      };
      pending = peer
        .request<TokenResult>(HostMethod.GetToken, params, { timeoutMs: extra.timeoutMs ?? 65_000 })
        .then((result) => {
          tokenCache.set(key, result);
          return result;
        })
        .finally(() => tokenRequests.delete(requestKey));
      tokenRequests.set(requestKey, pending);
    }
    return pending.then((result) => ({ ...result }));
  };

  const authorizedFetch: SduxExtension['fetch'] = async (input, init = {}) => {
    const { resource, scopes, ...rest } = init;
    const url = new URL(String(input)); // throws on a relative URL: a sandboxed extension has no base to resolve against
    const name = resource ?? host.tokens?.default;
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
      throw new RpcError(ErrorCode.Forbidden, 'A token is only sent over https');
    }
    const origins = name === undefined ? undefined : host.tokens?.resources[name]?.origins;
    if (origins && !origins.includes(url.origin)) {
      throw new RpcError(ErrorCode.Forbidden, `The token for "${name}" is not meant for ${url.origin}`);
    }
    const attempt = async (forceRefresh: boolean) => {
      const { token, tokenType } = await getToken(resource, { ...(scopes ? { scopes } : {}), forceRefresh });
      const headers = new Headers(rest.headers);
      headers.set('authorization', `${tokenType} ${token}`);
      return fetch(url, { ...rest, headers });
    };
    const response = await attempt(false);
    // A body that is a stream has been consumed and cannot be sent again.
    const replayable = typeof ReadableStream === 'undefined' || !(rest.body instanceof ReadableStream);
    return response.status === 401 && replayable ? attempt(true) : response;
  };

  return {
    id,
    host,
    supports: (type, version = 1) =>
      host.components.length === 0 || (host.components.includes(type) && version <= (host.componentVersions?.[type] ?? 1)),

    render(surface, tree) {
      live.drop(surface);
      return send(HostMethod.Render, { surface, tree });
    },
    state: (initial) => live.state(initial),
    stateMap: (initial, mapOptions) => live.stateMap(initial, mapOptions),
    view: (surface, build) => live.view(surface, build),
    flush: () => live.flush(),
    update(surface, nodeId, props) {
      live.touched(surface);
      return send(HostMethod.Update, { surface, id: nodeId, props });
    },
    setContext(surface, nodeId, context) {
      live.touched(surface);
      return send(HostMethod.Update, { surface, id: nodeId, context });
    },
    dispose(surface) {
      live.drop(surface);
      return send(HostMethod.Dispose, { surface });
    },
    navigate: (to, extra = {}) => send(HostMethod.Navigate, { to, ...extra }),
    route(pattern, handler, routeOptions) {
      router.add(pattern, handler as RouteHandler<never>, routeOptions);
      if (linksAsked && routeOptions?.link !== undefined) peer.notify(HostMethod.LinksChanged, registered());
    },
    extension: (other) => ({
      id: other,
      exists: () => lookup({ extension: other, kind: 'exists' }),
      supports: {
        link: (type) => lookup({ extension: other, kind: 'link', name: type }),
        async method(method, version) {
          if (typeof method === 'string') return lookup({ extension: other, kind: 'method', name: method, ...(version === undefined ? {} : { version }) });
          if (!method.name.startsWith(`${other}.`)) throw new Error(`"${method.name}" is not a method of "${other}"`);
          return lookup({ extension: other, kind: 'method', name: method.name.slice(other.length + 1), version: version ?? method.version ?? 1 });
        },
        partial: (route) => lookup({ extension: other, kind: 'partial', route }),
        ask: (definition) => supportsAsk(definition, other),
      },
      ask: (definition, ...[params]) => ask(definition, params, other),
      link: (type, params) => extensionLink({ extension: other, type, ...(params ? { params } : {}) }),
      onChange(listener) {
        let listeners = changeListeners.get(other);
        if (!listeners) changeListeners.set(other, (listeners = new Set()));
        listeners.add(listener);
        peer.notify(HostMethod.Watch, { extension: other } satisfies WatchParams);
        return () => void listeners.delete(listener);
      },
    }),
    portal: {
      ask: (definition, ...[params]) => ask(definition, params),
      supports: { ask: (definition) => supportsAsk(definition) },
    },
    answer(definition, handler, { title, frame, size } = {}) {
      // Whoever wrote the definition may not have used `defineAsk`.
      const { name, version, params, result } = defineAsk(definition);
      const info: AnswerInfo = {
        result,
        ...(version === undefined ? {} : { version }),
        ...(params === undefined ? {} : { params }),
        ...(title === undefined ? {} : { title }),
        ...(frame === undefined ? {} : { frame }),
        ...(size === undefined ? {} : { size }),
      };
      answers.set(name, { info, handler: handler as AnswerHandler<never> });
      if (linksAsked) peer.notify(HostMethod.LinksChanged, registered());
    },
    onRoute: (handler) => router.setFallback(handler),
    partial: (pattern, handler) => partials.add(pattern, handler as PartialHandler<never>),
    onLeave(listener) {
      leaveListeners.add(listener);
      return () => leaveListeners.delete(listener);
    },
    notify: (message, extra = {}) => send(HostMethod.Notify, { message, ...extra }),

    action(handler, params) {
      const method = registerAction(handler as ActionHandler<never, never, never>);
      return params === undefined ? { $action: method } : { $action: method, params };
    },
    channel({ protocol, name, mode = 'write' }) {
      if (!CHANNEL_PROTOCOL_PATTERN.test(protocol)) throw new Error(`"${protocol}" is not a channel protocol name`);
      if (name !== undefined && !CHANNEL_NAME_PATTERN.test(name)) throw new Error(`"${name}" is not a channel name`);
      const channelId = qualify(name === undefined ? `$channel-${nextChannel++}` : `$channel/${name}`);
      const existing = channels.get(channelId);
      if (existing) {
        const { ref } = existing.channel;
        if (ref.protocol !== protocol || ref.mode !== mode) throw new Error(`Channel "${name}" is already open as a ${ref.mode} "${ref.protocol}" channel`);
        return existing.channel;
      }
      const listen = <L>(listeners: Set<L>, listener: L) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      };
      const state: ChannelState = {
        open: false,
        messages: new Set(),
        opened: new Set(),
        closed: new Set(),
        channel: {
          ref: { $channel: channelId, protocol, mode },
          get open() {
            return state.open;
          },
          binary: host.binary === true,
          send(data) {
            if (typeof data !== 'string') {
              if (!isBytes(data)) throw new TypeError('Channel messages are strings or Uint8Arrays');
              if (host.binary !== true) throw new TypeError('This portal does not take binary channel messages');
            }
            if (!state.open || channels.get(channelId) !== state) return false;
            peer.notify(HostMethod.ChannelSend, { channel: channelId, data } satisfies ChannelParams as unknown as Json);
            return true;
          },
          onMessage: (listener) => listen(state.messages, listener),
          onOpen: (listener) => listen(state.opened, listener),
          onClose: (listener) => listen(state.closed, listener),
          close() {
            if (channels.get(channelId) !== state) return;
            channels.delete(channelId);
            const wasOpen = state.open;
            state.open = false;
            peer.notify(HostMethod.ChannelClose, { channel: channelId } satisfies ChannelParams);
            if (wasOpen) for (const listener of [...state.closed]) listener();
          },
        },
      };
      channels.set(channelId, state);
      return state.channel;
    },
    canCall(method, version) {
      const name = typeof method === 'string' ? method : method.name;
      const offered = host.methods?.[name];
      return offered !== undefined && (version ?? (typeof method === 'string' ? 1 : (method.version ?? 1))) <= offered;
    },
    expose(method: string | AnyMethodDefinition, handler: MethodHandler) {
      let name = method as string;
      if (typeof method !== 'string') {
        if (!method.name.startsWith(`${id}.`)) throw new Error(`"${method.name}" is not a method of "${id}"`);
        name = method.name.slice(id.length + 1);
      }
      if (name.startsWith('$')) throw new Error('Method names starting with "$" are reserved');
      methods.set(qualify(name), handler);
    },
    actionFor(name, params) {
      return params === undefined ? { $action: qualify(name) } : { $action: qualify(name), params };
    },

    call(method: string | AnyMethodDefinition, params?: Json) {
      const name = typeof method === 'string' ? method : method.name;
      if (!splitMethod(name)) {
        return Promise.reject(new RpcError(ErrorCode.InvalidParams, 'Method must be "<namespace>.<method>"'));
      }
      return peer.request(name, params);
    },

    open,
    getToken,
    fetch: authorizedFetch,

    onShutdown(listener) {
      shutdownListeners.add(listener);
      return () => shutdownListeners.delete(listener);
    },
    close: () => peer.close(),
  };
}
