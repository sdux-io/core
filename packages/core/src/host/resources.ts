import { compilePattern, type Segment } from '../protocol/pattern';
import { RESOURCE_TYPE_PATTERN, RESOURCE_VIEW_PATTERN } from '../protocol/resource';

/**
 * A kind of resource an extension manages, declared in its manifest so that
 * the portal and other extensions can point at one by type and id.
 */
export interface ResourceType {
  /** The resource's main page, as a route below the extension's mount with `:id` where the id goes: `/instances/:id`. */
  route: string;
  /** What to call the type in the portal's own UI, e.g. "Storage account". */
  label?: string;
  /**
   * Other pages of a resource that can be linked to by name, each a route with `:id`:
   * `{ access: '/instances/:id/access' }`. Asking for a view that is not here gives the main page.
   */
  views?: Record<string, string>;
}

/** A declared type as the host reports it. */
export interface ResourceTypeInfo {
  type: string;
  /** The extension that declared it. */
  extensionId: string;
  label?: string;
  /** The named views that can be linked to, besides the main page. */
  views: string[];
}

function routeSegments(where: string, route: unknown): Segment[] {
  if (typeof route !== 'string') throw new Error(`${where} must be a route such as "/items/:id"`);
  let segments: Segment[];
  try {
    segments = compilePattern(route);
  } catch (error) {
    throw new Error(`${where}: ${(error as Error).message}`);
  }
  const params = segments.filter((segment) => segment.kind !== 'static');
  if (params.length !== 1 || params[0]!.kind !== 'param' || params[0]!.name !== 'id') {
    throw new Error(`${where} "${route}" must contain ":id" once and no other parameter`);
  }
  return segments;
}

/** Check the `resources` of a manifest. Throws on the first thing wrong. */
export function validateResources(extensionId: string, resources: unknown): void {
  if (resources === undefined) return;
  if (typeof resources !== 'object' || resources === null || Array.isArray(resources)) {
    throw new Error(`Extension "${extensionId}": resources must be an object of type name to declaration`);
  }
  for (const [type, declared] of Object.entries(resources as Record<string, ResourceType>)) {
    const where = `Extension "${extensionId}": resource type "${type}"`;
    if (!RESOURCE_TYPE_PATTERN.test(type)) throw new Error(`${where} must be lowercase words joined by dots, such as "storage.account"`);
    if (typeof declared !== 'object' || declared === null) throw new Error(`${where} needs a declaration with a route`);
    routeSegments(`${where} route`, declared.route);
    if (declared.label !== undefined && typeof declared.label !== 'string') throw new Error(`${where} label must be a string`);
    for (const [view, route] of Object.entries(declared.views ?? {})) {
      if (!RESOURCE_VIEW_PATTERN.test(view)) throw new Error(`${where} view "${view}" must be one lowercase word`);
      routeSegments(`${where} view "${view}"`, route);
    }
  }
}

/** The portal URL of a resource's page: the mount, then the route with the id in place. */
export function resourceUrl(mount: string, route: string, id: string): string {
  const path = compilePattern(route)
    .map((segment) => (segment.kind === 'static' ? segment.value : encodeURIComponent(id)))
    .join('/');
  return `${mount === '/' ? '' : mount}/${path}`;
}
