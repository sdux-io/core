import type { Json } from '../protocol/jsonrpc';
import type { RouteResult } from '../protocol/messages';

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

type Segment = { kind: 'static'; value: string } | { kind: 'param'; name: string } | { kind: 'rest' };

interface Route {
  pattern: string;
  segments: Segment[];
  handler: RouteHandler<never>;
}

const RANK = { static: 3, param: 2, rest: 1 } as const;

function split(path: string): string[] {
  return path.split('/').filter((part) => part.length > 0);
}

function compile(pattern: string): Segment[] {
  if (!pattern.startsWith('/')) throw new Error(`Route pattern "${pattern}" must start with "/"`);
  const parts = split(pattern);
  return parts.map((part, index): Segment => {
    if (part === '*') {
      if (index !== parts.length - 1) throw new Error(`"*" must be the last segment of "${pattern}"`);
      return { kind: 'rest' };
    }
    if (part.startsWith(':')) {
      if (!/^:[A-Za-z_][A-Za-z0-9_]*$/.test(part)) throw new Error(`Invalid parameter "${part}" in "${pattern}"`);
      return { kind: 'param', name: part.slice(1) };
    }
    return { kind: 'static', value: part };
  });
}

function match(segments: Segment[], parts: string[]): Record<string, string> | undefined {
  const params: Record<string, string> = {};
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index]!;
    if (segment.kind === 'rest') {
      params['*'] = parts.slice(index).join('/');
      return params;
    }
    const part = parts[index];
    if (part === undefined) return undefined;
    if (segment.kind === 'static') {
      if (segment.value !== part) return undefined;
    } else params[segment.name] = part;
  }
  return parts.length === segments.length ? params : undefined;
}

/** More specific first: static beats `:param` beats `*`, compared segment by segment. */
function bySpecificity(a: { segments: Segment[] }, b: { segments: Segment[] }): number {
  const length = Math.max(a.segments.length, b.segments.length);
  for (let index = 0; index < length; index++) {
    const rankA = a.segments[index] ? RANK[a.segments[index]!.kind] : 0;
    const rankB = b.segments[index] ? RANK[b.segments[index]!.kind] : 0;
    if (rankA !== rankB) return rankB - rankA;
  }
  return 0;
}

function matchPath<H>(
  routes: { segments: Segment[]; handler: H }[],
  path: string,
): { handler: H; params: Record<string, string> } | undefined {
  let parts: string[];
  try {
    parts = split(path).map(decodeURIComponent);
  } catch {
    return undefined;
  }
  for (const route of routes) {
    const params = match(route.segments, parts);
    if (params) return { handler: route.handler, params };
  }
  return undefined;
}

/** A set of handlers keyed by path pattern, matched most specific first. */
export class PatternTable<H> {
  private entries: { pattern: string; segments: Segment[]; handler: H }[] = [];

  add(pattern: string, handler: H): void {
    const segments = compile(pattern);
    this.entries = this.entries.filter((entry) => entry.pattern !== pattern);
    this.entries.push({ pattern, segments, handler });
    this.entries.sort(bySpecificity);
  }

  find(path: string): { handler: H; params: Record<string, string> } | undefined {
    return matchPath(this.entries, path);
  }
}

/**
 * Pattern routing for the path below an extension's mount. The most specific
 * pattern wins, whatever order the routes were registered in.
 */
export class Router {
  private routes: Route[] = [];
  private fallback: RouteHandler | undefined;

  add(pattern: string, handler: RouteHandler<never>): void {
    const segments = compile(pattern);
    this.routes = this.routes.filter((route) => route.pattern !== pattern);
    this.routes.push({ pattern, segments, handler });
    this.routes.sort(bySpecificity);
  }

  /** Handles paths no pattern matches. Without one, such paths are reported as not found. */
  setFallback(handler: RouteHandler): void {
    this.fallback = handler;
  }

  get isEmpty(): boolean {
    return this.routes.length === 0 && !this.fallback;
  }

  async dispatch(path: string, query: Record<string, string>, state: Json): Promise<RouteResult> {
    const found = matchPath(this.routes, path);
    if (found) return (await found.handler({ path, params: found.params, query, state } as never)) ?? {};
    if (this.fallback) return (await this.fallback({ path, params: {}, query, state })) ?? {};
    // An extension that registered nothing simply does not route.
    return this.isEmpty ? {} : { notFound: true };
  }
}
