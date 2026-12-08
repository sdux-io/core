/**
 * Resources: things an extension manages that others may want to point at
 * without knowing its URLs. The owner declares a type in its manifest;
 * anyone else names the type and an id, and the host finds the page.
 */

/** A reference to one resource, and optionally one of the views its owner declared for the type. */
export interface ResourceRef {
  /** The declared type, e.g. `storage.account`. */
  type: string;
  /** Which one. Any non-empty string: the owner decides what its ids look like. */
  id: string;
  /** A named page of it, e.g. `access`. Omit for the resource's main page. */
  view?: string;
}

/** Type names: lowercase words joined by dots, e.g. `storage.account`. */
export const RESOURCE_TYPE_PATTERN = /^[a-z][a-z0-9-]{0,63}(\.[a-z][a-z0-9-]{0,63}){0,3}$/;
/** View names: one lowercase word. */
export const RESOURCE_VIEW_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;

const SCHEME = 'resource:';

/**
 * A link to a resource, for anywhere a link can be written: `sdux.link`, a
 * menu item, a breadcrumb, `ext.navigate`. The host turns it into the
 * owner's URL, so the writer never needs to know the owner's routes.
 *
 *     ui.link({ text: 'backups', href: resourceLink('storage.account', 'backups') })
 *     ext.navigate(resourceLink('storage.account', 'backups', 'access'))
 */
export function resourceLink(type: string, id: string, view?: string): string {
  return `${SCHEME}${type}/${encodeURIComponent(id)}${view === undefined ? '' : `/${view}`}`;
}

/** Whether a link is written in the `resource:` form, well formed or not. */
export function isResourceLink(to: string): boolean {
  return to.trim().toLowerCase().startsWith(SCHEME);
}

/** Read a `resource:` link back. Undefined if it is not one, or is malformed. */
export function parseResourceLink(to: string): ResourceRef | undefined {
  const trimmed = to.trim();
  if (!isResourceLink(trimmed)) return undefined;
  const [type, rawId, view, ...rest] = trimmed.slice(SCHEME.length).split('/');
  if (rest.length > 0 || type === undefined || !RESOURCE_TYPE_PATTERN.test(type) || !rawId) return undefined;
  if (view !== undefined && !RESOURCE_VIEW_PATTERN.test(view)) return undefined;
  let id: string;
  try {
    id = decodeURIComponent(rawId);
  } catch {
    return undefined;
  }
  return id === '' ? undefined : { type, id, ...(view === undefined ? {} : { view }) };
}
