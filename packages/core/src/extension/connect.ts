import { ErrorCode, RpcError } from '../protocol/errors';
import { splitMethod, type Json, type JsonObject } from '../protocol/jsonrpc';
import {
  ExtensionMethod,
  HostMethod,
  PROTOCOL_VERSION,
  type ActionInvocation,
  type HandshakeParams,
  type HandshakeResult,
  type NotifyLevel,
  type PartialRequest,
  type RouteRequest,
  type TokenParams,
  type TokenResult,
} from '../protocol/messages';
import { RpcPeer } from '../rpc/peer';
import type { SduxAction, SduxNode } from '../schema/node';
import { messagePortTransport } from '../transport/message-port';
import type { Transport } from '../transport/types';
import { acquirePort, type BootstrapOptions } from './bootstrap';
import { PatternTable, Router, type RouteHandler, type RouteParams } from './router';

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
  /** Run when the partial is removed from the page. */
  onDispose(listener: () => void): void;
}

/** Return the partial's tree, `{ notFound: true }`, or nothing after rendering to `surface` yourself. */
export type PartialHandler<Params = Record<string, string>> = (
  partial: PartialContext<Params>,
) => SduxNode | { notFound: true } | void | Promise<SduxNode | { notFound: true } | void>;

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

/** The extension's handle on the portal. */
export interface SduxExtension {
  /** The id the portal registered this extension under. */
  readonly id: string;
  /** What the portal told us at handshake. */
  readonly host: Readonly<HandshakeResult>;
  /** Whether the portal advertised this component type. True when it advertised nothing. */
  supports(type: string): boolean;

  /** Replace everything this extension shows on a surface. */
  render(surface: string, tree: SduxNode): Promise<void>;
  /** Shallow-merge props into one node (by `id`) of the tree already on a surface. */
  update(surface: string, id: string, props: JsonObject): Promise<void>;
  /** Replace one node's `context`. Actions beneath it pick up the change. */
  setContext(surface: string, id: string, context: JsonObject): Promise<void>;
  /** Clear a surface. */
  dispose(surface: string): Promise<void>;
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
   */
  route<Pattern extends string>(pattern: Pattern, handler: RouteHandler<RouteParams<Pattern>>): void;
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
   */
  action<E = Json, P = Json, C = JsonObject>(handler: ActionHandler<E, P, C>, params?: P & Json): SduxAction;
  /**
   * Expose `<id>.<name>` to the portal (and to extensions it permits).
   * Calls that arrive early are held until the task after `connect()`
   * resolves, so methods registered straight after it never miss one.
   */
  expose(name: string, handler: MethodHandler): void;
  /** Build a descriptor for a method registered with `expose`; its handler receives `{ params, event, context }`. */
  actionFor(name: string, params?: Json): SduxAction;

  /** Call any host method: a portal API such as `portal.getUser`, or another extension's method. */
  call<T extends Json = Json>(method: string, params?: Json): Promise<T>;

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
  const transport = options.transport ?? messagePortTransport(await acquirePort(options));

  const methods = new Map<string, MethodHandler>();
  const actionIds = new Map<ActionHandler<never, never, never>, string>();
  const shutdownListeners = new Set<(reason?: string) => void>();
  const leaveListeners = new Set<() => void>();
  const router = new Router();
  const partials = new PatternTable<PartialHandler<never>>();
  const partialDisposers = new Map<string, (() => void)[]>();
  let nextAction = 1;
  let openGate!: () => void;
  const gate = new Promise<void>((resolve) => (openGate = resolve));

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
      if (method === ExtensionMethod.Partial) {
        const { surface, pattern, path, query, embedder } = params as PartialRequest;
        // The host has checked the grant for this one pattern; a more specific sibling must not answer instead.
        const found = partials.exact(pattern, path);
        if (!found) return { notFound: true };
        const disposers: (() => void)[] = [];
        partialDisposers.set(surface, disposers);
        const result = await found.handler({
          path,
          params: found.params,
          query,
          surface,
          embedder,
          onDispose: (listener: () => void) => void disposers.push(listener),
        } as never);
        if (result && 'notFound' in result) return { notFound: true };
        if (result) await peer.request(HostMethod.Render, { surface, tree: result });
        return {};
      }
      if (method === ExtensionMethod.PartialDisposed) {
        const surface = (params as { surface: string }).surface;
        for (const listener of partialDisposers.get(surface) ?? []) listener();
        partialDisposers.delete(surface);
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
    const hello: HandshakeParams = { protocolVersion: PROTOCOL_VERSION, sdk: '@sdux/core' };
    host = await peer.request<HandshakeResult>(HostMethod.Handshake, hello);
  } catch (error) {
    peer.close();
    throw error;
  }
  setTimeout(openGate, 0);
  const id = host.extensionId;
  const qualify = (name: string) => `${id}.${name}`;
  const send = async (method: string, params: Json): Promise<void> => {
    await peer.request(method, params);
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
    supports: (type) => host.components.length === 0 || host.components.includes(type),

    render: (surface, tree) => send(HostMethod.Render, { surface, tree }),
    update: (surface, nodeId, props) => send(HostMethod.Update, { surface, id: nodeId, props }),
    setContext: (surface, nodeId, context) => send(HostMethod.Update, { surface, id: nodeId, context }),
    dispose: (surface) => send(HostMethod.Dispose, { surface }),
    navigate: (to, extra = {}) => send(HostMethod.Navigate, { to, ...extra }),
    route: (pattern, handler) => router.add(pattern, handler as RouteHandler<never>),
    onRoute: (handler) => router.setFallback(handler),
    partial: (pattern, handler) => partials.add(pattern, handler as PartialHandler<never>),
    onLeave(listener) {
      leaveListeners.add(listener);
      return () => leaveListeners.delete(listener);
    },
    notify: (message, extra = {}) => send(HostMethod.Notify, { message, ...extra }),

    action(handler, params) {
      const key = handler as ActionHandler<never, never, never>;
      let method = actionIds.get(key);
      if (!method) {
        method = qualify(`$action-${nextAction++}`);
        actionIds.set(key, method);
        methods.set(method, async (raw) => {
          const invocation = raw as ActionInvocation;
          const result = await handler(invocation.event as never, invocation.params as never, (invocation.context ?? {}) as never);
          return (result ?? null) as Json;
        });
      }
      return params === undefined ? { $action: method } : { $action: method, params };
    },
    expose(name, handler) {
      if (name.startsWith('$')) throw new Error('Method names starting with "$" are reserved');
      methods.set(qualify(name), handler);
    },
    actionFor(name, params) {
      return params === undefined ? { $action: qualify(name) } : { $action: qualify(name), params };
    },

    call(method, params) {
      if (!splitMethod(method)) {
        return Promise.reject(new RpcError(ErrorCode.InvalidParams, 'Method must be "<namespace>.<method>"'));
      }
      return peer.request(method, params);
    },

    getToken,
    fetch: authorizedFetch,

    onShutdown(listener) {
      shutdownListeners.add(listener);
      return () => shutdownListeners.delete(listener);
    },
    close: () => peer.close(),
  };
}
