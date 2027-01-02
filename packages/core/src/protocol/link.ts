import type { AnswerInfo } from './ask';
import type { Json } from './jsonrpc';

/**
 * Links between extensions. An extension names some of its routes as it
 * registers them; anyone else names the extension, the link and some values,
 * and the host finds the page. Nobody needs another extension's URLs.
 */

/** Where a link points: another extension, one of the links it registered, and the values that link takes. */
export interface ExtensionLink {
  /** The id the portal registered the target extension under. */
  extension: string;
  /** The name it gave the link, e.g. `ticket`. */
  type: string;
  /** Values by name. Those in the route's pattern go into its path; the rest become its query. */
  params: Record<string, string>;
}

/** Values as a link's writer gives them. Numbers and booleans are written as text; null and undefined are left out. */
export type LinkParams = Record<string, string | number | boolean | null | undefined>;

/** Link names: lowercase words joined by dots, e.g. `ticket` or `ticket.new`. */
export const LINK_TYPE_PATTERN = /^[a-z][a-z0-9-]{0,63}(\.[a-z][a-z0-9-]{0,63}){0,3}$/;
const EXTENSION_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;

const SCHEME = 'extension:';

/**
 * Write a link to another extension as a string, for anywhere a link can be
 * written. In an extension, `ext.extension(id).link(type, params)` is the
 * same thing. The host turns it into the owner's URL.
 *
 *     extensionLink({ extension: 'ticketing', type: 'ticket', params: { id: 'TICK-42' } })
 */
export function extensionLink({ extension, type, params = {} }: { extension: string; type: string; params?: LinkParams }): string {
  if (!EXTENSION_PATTERN.test(extension)) throw new Error(`"${extension}" is not an extension id`);
  if (!LINK_TYPE_PATTERN.test(type)) throw new Error(`"${type}" is not a link name: use lowercase words joined by dots`);
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) if (value !== undefined && value !== null) query.append(name, String(value));
  const text = query.toString();
  return `${SCHEME}${extension}/${type}${text === '' ? '' : `?${text}`}`;
}

/** Whether a link is written in the `extension:` form, well formed or not. */
export function isExtensionLink(to: string): boolean {
  return to.trim().toLowerCase().startsWith(SCHEME);
}

/** Read an `extension:` link back. Undefined if it is not one, or is malformed. */
export function parseExtensionLink(to: string): ExtensionLink | undefined {
  const trimmed = to.trim();
  if (!isExtensionLink(trimmed)) return undefined;
  const rest = trimmed.slice(SCHEME.length);
  const mark = rest.indexOf('?');
  const [extension, type, ...more] = (mark < 0 ? rest : rest.slice(0, mark)).split('/');
  if (more.length > 0 || !EXTENSION_PATTERN.test(extension ?? '') || !LINK_TYPE_PATTERN.test(type ?? '')) return undefined;
  const params: Record<string, string> = {};
  if (mark >= 0) new URLSearchParams(rest.slice(mark + 1)).forEach((value, name) => (params[name] = value));
  return { extension: extension!, type: type!, params };
}

/**
 * What others can use of an extension by name: the answer to `sdux.links`, and params of the notification
 * that it changed. `links` is link name to route pattern; `answers` is what other extensions can ask it for.
 */
export type LinksResult = { links: Record<string, string>; answers?: Record<string, AnswerInfo> };

/** What to ask the host about another extension or, with `kind: 'ask'`, about the portal itself. */
export type LookupParams =
  | { extension: string; kind: 'exists' }
  | { extension: string; kind: 'link'; name: string }
  /** May the asker call this method of it, at this version of its contract or later (default 1)? */
  | { extension: string; kind: 'method'; name: string; version?: number }
  /** May the asker embed what it offers at this route? */
  | { extension: string; kind: 'partial'; route: string }
  /** May the asker ask it for this, and does it answer, at this version or later? */
  | { extension: string; kind: 'ask'; name: string; version?: number }
  /** Does the portal answer this, at this version or later? */
  | { kind: 'ask'; name: string; version?: number };
export type LookupResult = { found: boolean };
/** Names another extension, to be told about or that changed. */
export type WatchParams = { extension: string };

/** The links in an extension's answer that can be used. It is as untrusted as anything else an extension sends. */
export function readLinks(reply: Json | undefined): [type: string, pattern: string][] {
  const links = typeof reply === 'object' && reply !== null && !Array.isArray(reply) ? reply.links : undefined;
  if (typeof links !== 'object' || links === null || Array.isArray(links)) return [];
  return Object.entries(links)
    .filter((entry): entry is [string, string] => LINK_TYPE_PATTERN.test(entry[0]) && typeof entry[1] === 'string' && entry[1].length <= 500)
    .slice(0, 500);
}
