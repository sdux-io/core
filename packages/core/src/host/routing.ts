import type { ExtensionLink } from '../protocol/link';
import { compilePattern } from '../protocol/pattern';
import { isSafeUrl } from '../schema/validate';

export const MOUNT_PATTERN = /^\/([A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*)?$/;

/** A portal URL split into the parts routing cares about. */
export interface ParsedUrl {
  /** Normalised `path?query#hash`, always starting with `/`. */
  url: string;
  path: string;
  query: Record<string, string>;
}

/** Where a link or navigation request points, as worked out by the host. */
export type LinkTarget =
  /** Inside the portal. `extensionId` and `path` are set when a mounted extension owns the URL. */
  | { kind: 'internal'; url: string; extensionId?: string; path?: string }
  /** Somewhere else on the web. The portal decides whether and how to follow it. */
  | { kind: 'external'; url: string }
  /**
   * A page of another extension's that cannot be linked to. `url` is the `extension:` link; navigating to it
   * ends with no page to show. `reason`: the extension is not in this portal, it would not start, it has
   * registered no such link, or the link's values do not fit its route.
   */
  | { kind: 'missing'; url: string; link: ExtensionLink; reason: 'extension' | 'failed' | 'type' | 'params' }
  /**
   * A page of another extension's that has not been asked for its links yet. `host.findLink(url)` asks, starting
   * the extension if need be, and the `links` event says when this is worth resolving again. Show it as text until then.
   */
  | { kind: 'pending'; url: string; link: ExtensionLink }
  /** Not a usable URL. */
  | { kind: 'invalid'; url: string };

const BASE = 'http://sdux.invalid';

/** Parse a portal-relative URL. Returns undefined for anything that points outside the portal. */
export function parsePortalUrl(url: string, relativeTo = '/'): ParsedUrl | undefined {
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url.trim()) || url.trim().startsWith('//')) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(url, BASE + relativeTo);
  } catch {
    return undefined;
  }
  if (parsed.origin !== BASE) return undefined;
  const path = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, '') || '/' : '/';
  const query: Record<string, string> = {};
  parsed.searchParams.forEach((value, key) => (query[key] = value));
  return { url: path + parsed.search + parsed.hash, path, query };
}

/** The part of `path` below `mount`, or undefined if the mount does not contain it. */
export function pathWithin(mount: string, path: string): string | undefined {
  if (mount === '/') return path;
  if (path === mount) return '/';
  return path.startsWith(`${mount}/`) ? path.slice(mount.length) : undefined;
}

/** Classify a link written by an extension mounted at `mount`. Ownership is filled in by the host. */
export function classifyLink(to: string, mount: string): LinkTarget {
  const trimmed = to.trim();
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) || trimmed.startsWith('//')) {
    return isSafeUrl(trimmed) ? { kind: 'external', url: trimmed } : { kind: 'invalid', url: to };
  }
  // Relative links resolve against the extension's own mount, as if it were a directory.
  const parsed = parsePortalUrl(trimmed, mount === '/' ? '/' : `${mount}/`);
  return parsed ? { kind: 'internal', url: parsed.url } : { kind: 'invalid', url: to };
}

/**
 * The path and query a link's values make of its route: values the pattern
 * names fill its segments, and the rest become the query. `fault`
 * names the value to blame when one is absent or cannot be a segment.
 */
export function linkPath(pattern: string, params: Record<string, string>): { path: string; query: string } | { fault: string } {
  const used = new Set<string>();
  const parts: string[] = [];
  for (const segment of compilePattern(pattern)) {
    if (segment.kind === 'static') parts.push(segment.value);
    else {
      const name = segment.kind === 'rest' ? '*' : segment.name;
      const value = Object.hasOwn(params, name) ? params[name]! : '';
      // A URL reads `.` and `..` as directions, encoded or not, so neither can stand for a thing.
      if (segment.kind === 'rest' || value === '' || value === '.' || value === '..') return { fault: name };
      used.add(name);
      parts.push(encodeURIComponent(value));
    }
  }
  const query = new URLSearchParams(Object.entries(params).filter(([name]) => !used.has(name))).toString();
  return { path: `/${parts.join('/')}`, query: query === '' ? '' : `?${query}` };
}
