import type { ResourceRef } from '../protocol/resource';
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
  /** A resource of a type no extension has declared. `url` is the `resource:` link; navigating to it ends not found. */
  | { kind: 'missing'; url: string; resource: ResourceRef }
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
