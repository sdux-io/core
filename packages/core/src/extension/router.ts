import type { Json } from '../protocol/jsonrpc';
import type { RouteResult } from '../protocol/messages';
import { PatternTable } from '../protocol/pattern';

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

  add(pattern: string, handler: RouteHandler<never>): void {
    this.routes.add(pattern, handler);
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
