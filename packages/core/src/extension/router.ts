import type { Json } from '../protocol/jsonrpc';
import type { RouteResult } from '../protocol/messages';
import { LINK_TYPE_PATTERN } from '../protocol/link';
import { PatternTable, compilePattern } from '../protocol/pattern';

/**
 * Parameters a pattern captures, worked out from the pattern's text:
 * `'/invoices/:id'` gives `{ id: string }`, and a trailing `/*` adds `'*'`.
 */
export type RouteParams<Pattern extends string> = Pattern extends `${infer Head}/*`
  ? RouteParams<Head> & { '*': string }
  : Pattern extends `${string}:${infer Param}/${infer Rest}`
    ? { [K in Param]: string } & RouteParams<`/${Rest}`>
    : Pattern extends `${string}:${infer Param}`
      ? { [K in Param]: string }
      : {};

export interface RouteContext<Params = Record<string, string>> {
  /** The path below this extension's mount, e.g. `/invoices/7`. */
  path: string;
  /** Values captured by the pattern, URL-decoded. */
  params: Params;
  query: Record<string, string>;
  /** State this extension attached when it navigated here; null otherwise. */
  state: Json;
}

export interface RouteOptions {
  /**
   * A name for this route, for the portal and other extensions to link to it
   * by: `ticket`, `ticket.new`. Lowercase words joined by dots. Each name is
   * for one route, and a route ending in `*` cannot have one.
   */
  link?: string;
}

export type RouteHandler<Params = Record<string, string>> = (
  route: RouteContext<Params>,
) => RouteResult | void | Promise<RouteResult | void>;

/**
 * Pattern routing for the path below an extension's mount. The most specific
 * pattern wins, whatever order the routes were registered in.
 */
export class Router {
  private readonly routes = new PatternTable<RouteHandler<never>>();
  private fallback: RouteHandler | undefined;
  private readonly named = new Map<string, string>();

  add(pattern: string, handler: RouteHandler<never>, { link }: RouteOptions = {}): void {
    if (link !== undefined) {
      if (!LINK_TYPE_PATTERN.test(link)) throw new Error(`"${link}" is not a link name: use lowercase words joined by dots`);
      if (compilePattern(pattern).some((segment) => segment.kind === 'rest')) throw new Error(`Route "${pattern}" ends in "*", so it cannot be linked to by name`);
      const other = this.named.get(link);
      if (other !== undefined && other !== pattern) throw new Error(`Link "${link}" already names the route "${other}"`);
    }
    this.routes.add(pattern, handler);
    if (link !== undefined) this.named.set(link, pattern);
  }

  /** The routes that were given a name: link name to pattern. */
  get links(): Record<string, string> {
    return Object.fromEntries(this.named);
  }

  /** Handles paths no pattern matches. Without one, such paths are reported as not found. */
  setFallback(handler: RouteHandler): void {
    this.fallback = handler;
  }

  get isEmpty(): boolean {
    return this.routes.patterns.length === 0 && !this.fallback;
  }

  async dispatch(path: string, query: Record<string, string>, state: Json): Promise<RouteResult> {
    const found = this.routes.find(path);
    if (found) return (await found.handler({ path, params: found.params, query, state } as never)) ?? {};
    if (this.fallback) return (await this.fallback({ path, params: {}, query, state })) ?? {};
    // An extension that registered nothing simply does not route.
    return this.isEmpty ? {} : { notFound: true };
  }
}

export { PatternTable };
