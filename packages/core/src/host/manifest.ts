import { SDUX_NAMESPACE } from '../protocol/messages';
import { defineMethod, type AnyMethodDefinition } from '../schema/method';
import { validateGrants, type Permits, type Requires } from './grants';
import { validateResources, type ResourceType } from './resources';
import { MOUNT_PATTERN } from './routing';
import { isTokenResourceName, validateTokenResource, type TokenResource } from './tokens';

/** How a portal describes an extension it is willing to load. */
export interface ExtensionManifest {
  /** Unique id and the extension's method namespace. Lowercase letters, digits and dashes. */
  id: string;
  /** URL of the extension's HTML entry page. Loaded client-side into a sandboxed iframe. */
  entry: string;
  name?: string;
  version?: string;
  /**
   * The URL prefix this extension owns, e.g. `/billing`. Default `/<id>`.
   * Everything below it is the extension's to route. `/` makes it the
   * fallback for URLs no other extension owns.
   */
  mount?: string;
  /**
   * The kinds of resource this extension manages, by type name, and where
   * the page for one lives. With this, the portal and other extensions can
   * go to a resource by type and id (`resourceLink`, `host.resolveResource`)
   * and only this extension has to know its routes. A type has one owner.
   *
   *     resources: { 'storage.account': { route: '/instances/:id', views: { access: '/instances/:id/access' } } }
   */
  resources?: Record<string, ResourceType>;
  /** Surfaces this extension may render into. Omit to allow every host surface. */
  surfaces?: string[];
  /** What this extension needs from others. Takes effect only where the other side `permits` it. */
  requires?: Requires;
  /** What this extension offers to others, and to whom. */
  permits?: Permits;
  /**
   * Contracts for methods this extension exposes, each named `<id>.<method>`.
   * The host checks every call to one, from the portal or from another
   * extension, and what comes back, so neither side has to trust the other's
   * data. A method without a contract is passed through unchecked.
   */
  methods?: readonly AnyMethodDefinition[];
  /**
   * How long this extension may go unused before the host unloads it, in
   * place of the host's `idle.afterMs`. `false` keeps it running: for one
   * that does work nobody is looking at.
   */
  idleAfterMs?: number | false;
  /** Token settings particular to this extension. */
  tokens?: {
    /** Its own backend. With this, the extension can ask the portal for a `self` token. */
    self?: TokenResource;
  };
}

const ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;

export function validateManifest(manifest: ExtensionManifest, reserved: Iterable<string> = []): void {
  if (!ID_PATTERN.test(manifest.id)) {
    throw new Error(`Invalid extension id "${manifest.id}": use lowercase letters, digits and dashes`);
  }
  if (manifest.id === SDUX_NAMESPACE || [...reserved].includes(manifest.id)) {
    throw new Error(`Extension id "${manifest.id}" is reserved`);
  }
  if (manifest.idleAfterMs !== undefined && manifest.idleAfterMs !== false && !(Number.isFinite(manifest.idleAfterMs) && manifest.idleAfterMs > 0)) {
    throw new Error(`Extension "${manifest.id}": idleAfterMs must be a positive number of milliseconds, or false`);
  }
  if (typeof manifest.entry !== 'string' || manifest.entry.length === 0) {
    throw new Error(`Extension "${manifest.id}" has no entry URL`);
  }
  if (manifest.mount !== undefined && !MOUNT_PATTERN.test(manifest.mount)) {
    throw new Error(`Extension "${manifest.id}" mount must look like "/segment/segment"`);
  }
  validateResources(manifest.id, manifest.resources);
  validateGrants(manifest);
  const seen = new Set<string>();
  for (const definition of manifest.methods ?? []) {
    defineMethod(definition);
    if (!definition.name.startsWith(`${manifest.id}.`)) {
      throw new Error(`Extension "${manifest.id}": method contract "${definition.name}" must be named "${manifest.id}.<method>"`);
    }
    if (seen.has(definition.name)) throw new Error(`Extension "${manifest.id}": method contract "${definition.name}" is listed more than once`);
    seen.add(definition.name);
  }
  if (manifest.tokens?.self !== undefined) validateTokenResource(`Extension "${manifest.id}" tokens.self`, manifest.tokens.self);
  for (const name of manifest.requires?.tokens ?? []) {
    if (!isTokenResourceName(name)) throw new Error(`Extension "${manifest.id}": requires.tokens entry "${String(name)}" is not a resource name`);
  }
  const absolute = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(manifest.entry);
  if (absolute && !['http', 'https'].includes(absolute[1]!.toLowerCase())) {
    throw new Error(`Extension "${manifest.id}" entry must be an http(s) URL`);
  }
}
