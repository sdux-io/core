import type { Json } from '../protocol/jsonrpc';
import { isResourceLink, parseResourceLink } from '../protocol/resource';
import type { RouteOutcome, SduxHost } from './host';

export interface HistoryOptions {
  /** `path` uses the URL path (the server must serve the portal for every route); `hash` uses `#/…`. Default `path`. */
  mode?: 'path' | 'hash';
  /** Path prefix the portal itself is served under, for `path` mode. Default none. */
  base?: string;
  /** An extension asked to open an external URL. Default: ignore the request. */
  onExternal?: (url: string, extensionId: string) => void;
}

export interface HistoryBinding {
  /** Navigate from the portal's own UI. */
  navigate(url: string, options?: { replace?: boolean; state?: Json }): Promise<RouteOutcome>;
  /** The `href` to put on an anchor for a portal URL. */
  href(url: string): string;
  dispose(): void;
}

/**
 * Connect a host to the browser's address bar, for portals without a router
 * of their own: routes the current URL, follows back/forward, and carries out
 * navigation requests from extensions.
 */
export function bindHistory(host: SduxHost, options: HistoryOptions = {}): HistoryBinding {
  const mode = options.mode ?? 'path';
  const base = (options.base ?? '').replace(/\/+$/, '');

  const read = (): string => {
    if (mode === 'hash') return location.hash.slice(1) || '/';
    const path = location.pathname.startsWith(base) ? location.pathname.slice(base.length) : location.pathname;
    return (path || '/') + location.search + location.hash;
  };
  const address = (url: string): string => (mode === 'hash' ? `#${url}` : base + url);
  /** A `resource:` link as the portal URL of its owner's page, if somebody manages that type. */
  const owned = (url: string): string | undefined => {
    const ref = isResourceLink(url) ? parseResourceLink(url) : undefined;
    return ref && host.resolveResource(ref)?.url;
  };
  // A resource nobody manages has no URL of its own: a link to it points at the page it is on.
  const href = (url: string): string => (isResourceLink(url) ? address(owned(url) ?? read()) : address(url));
  const stored = (): Json | undefined => (history.state as { sdux?: Json } | null)?.sdux;

  const go = (url: string, extra: { replace?: boolean; state?: Json } = {}): Promise<RouteOutcome> => {
    const target = isResourceLink(url) ? (owned(url) ?? url) : (host.resolve(url)?.url ?? url);
    const entry = extra.state === undefined ? null : { sdux: extra.state };
    // Going to a resource nobody manages is a step in history like any other, so Back leaves the
    // not-found page; the address stays, there being none for it.
    if (extra.replace) history.replaceState(entry, '', href(target));
    else history.pushState(entry, '', href(target));
    return host.navigate(target, extra.state === undefined ? {} : { state: extra.state });
  };

  const onPop = () => {
    const state = stored();
    void host.navigate(read(), state === undefined ? {} : { state });
  };

  window.addEventListener('popstate', onPop);

  const stop = host.on('navigate', ({ extensionId, target, replace, state }) => {
    if (target.kind === 'external') options.onExternal?.(target.url, extensionId);
    else if (target.kind === 'internal' || target.kind === 'missing') void go(target.url, { replace, ...(state === undefined ? {} : { state }) });
  });

  onPop(); // route whatever URL the page was opened on

  return {
    navigate: go,
    href,
    dispose() {
      window.removeEventListener('popstate', onPop);
      stop();
    },
  };
}
