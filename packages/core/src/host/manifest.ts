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
  /**
   * URL of the extension's script. The portal starts it in a worker from a
   * page of its own, so the extension never runs on a main thread and cannot
   * stall the portal in any browser. The script must be one bundled file,
   * served with `Access-Control-Allow-Origin`, and calls `connect()`. It has
   * no DOM. Give this or `entry`, not both.
   */
  script?: string;
  /**
   * Instead of `script`: URL of an HTML page of the extension's own, loaded
   * into the sandboxed iframe. For an extension that needs a DOM. What runs
   * there is up to the extension, the portal sets no network policy on it,
   * and where the browser gives the iframe no process of its own it can
   * stall the portal. A host takes one only with `allowEntryPages`.
   */
  entry?: string;
  /** With `script`: its subresource-integrity hash, e.g. `sha384-…`. The script is not started unless it matches. */
  integrity?: string;
  /**
   * With `script`: the origins the extension may connect to with `fetch`,
   * `WebSocket` and `EventSource`, besides the one its script came from:
   * `['https://api.example.com', 'wss://live.example.com']`. The browser
   * enforces it. `['*']` allows any.
   */
  network?: string[];
  name?: string;
  version?: string;
  /**
   * Which of the registry's profiles this manifest is, when it is not the
   * default: `canary`, `local`. A label and nothing more: it shows in
   * `host.list()` and goes with every token request, so a portal can say
   * what is running and a token issuer can treat it differently.
   */
  profile?: string;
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
/** A profile's name: lowercase letters, digits and dashes. */
export const PROFILE_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
const INTEGRITY_PATTERN = /^sha(256|384|512)-[A-Za-z0-9+/]+={0,2}$/;
// An origin and nothing more. These go into a content security policy, so nothing else may get in.
const NETWORK_PATTERN = /^(https?|wss?):\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/;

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
  if (manifest.profile !== undefined && !(typeof manifest.profile === 'string' && PROFILE_PATTERN.test(manifest.profile))) {
    throw new Error(`Extension "${manifest.id}": a profile's name uses lowercase letters, digits and dashes`);
  }
  const source = manifest.script ?? manifest.entry;
  if ((manifest.entry === undefined) === (manifest.script === undefined) || typeof source !== 'string' || source.length === 0) {
    throw new Error(`Extension "${manifest.id}" needs an entry URL or a script URL, and not both`);
  }
  if (manifest.script === undefined && (manifest.integrity !== undefined || manifest.network !== undefined)) {
    throw new Error(`Extension "${manifest.id}": integrity and network apply to a script, not an entry page`);
  }
  if (manifest.integrity !== undefined && !INTEGRITY_PATTERN.test(manifest.integrity)) {
    throw new Error(`Extension "${manifest.id}": integrity must look like "sha384-…"`);
  }
  if (manifest.network !== undefined) {
    const ok = Array.isArray(manifest.network) && manifest.network.every((item) => item === '*' || (typeof item === 'string' && NETWORK_PATTERN.test(item)));
    if (!ok) throw new Error(`Extension "${manifest.id}": network entries must be origins such as "https://api.example.com", or "*"`);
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
  const absolute = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(source);
  if (absolute && !['http', 'https'].includes(absolute[1]!.toLowerCase())) {
    throw new Error(`Extension "${manifest.id}" ${manifest.script === undefined ? 'entry' : 'script'} must be an http(s) URL`);
  }
}
