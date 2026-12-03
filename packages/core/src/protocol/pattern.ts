/**
 * Path patterns shared by routes, partials and grants: `/invoices/:id`
 * captures a segment, a trailing `*` captures the rest.
 */

export type Segment = { kind: 'static'; value: string } | { kind: 'param'; name: string } | { kind: 'rest' };

const RANK = { static: 3, param: 2, rest: 1 } as const;

function split(path: string): string[] {
  return path.split('/').filter((part) => part.length > 0);
}

export function compilePattern(pattern: string): Segment[] {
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
export function bySpecificity(a: { segments: Segment[] }, b: { segments: Segment[] }): number {
  const length = Math.max(a.segments.length, b.segments.length);
  for (let index = 0; index < length; index++) {
    const rankA = a.segments[index] ? RANK[a.segments[index]!.kind] : 0;
    const rankB = b.segments[index] ? RANK[b.segments[index]!.kind] : 0;
    if (rankA !== rankB) return rankB - rankA;
  }
  return 0;
}

function matchPath<H>(
  routes: { pattern: string; segments: Segment[]; handler: H }[],
  path: string,
): { pattern: string; handler: H; params: Record<string, string> } | undefined {
  let parts: string[];
  try {
    parts = split(path).map(decodeURIComponent);
  } catch {
    return undefined;
  }
  for (const route of routes) {
    const params = match(route.segments, parts);
    if (params) return { pattern: route.pattern, handler: route.handler, params };
  }
  return undefined;
}

/** A set of handlers keyed by path pattern, matched most specific first. */
export class PatternTable<H> {
  private entries: { pattern: string; segments: Segment[]; handler: H }[] = [];

  add(pattern: string, handler: H): void {
    const segments = compilePattern(pattern);
    this.entries = this.entries.filter((entry) => entry.pattern !== pattern);
    this.entries.push({ pattern, segments, handler });
    this.entries.sort(bySpecificity);
  }

  /** The most specific entry whose pattern matches the path. */
  find(path: string): { pattern: string; handler: H; params: Record<string, string> } | undefined {
    return matchPath(this.entries, path);
  }

  /** Match the path against one named pattern only. */
  exact(pattern: string, path: string): { handler: H; params: Record<string, string> } | undefined {
    return matchPath(this.entries.filter((entry) => entry.pattern === pattern), path);
  }

  get patterns(): string[] {
    return this.entries.map((entry) => entry.pattern);
  }
}
