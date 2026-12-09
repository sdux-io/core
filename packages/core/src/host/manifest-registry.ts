import type { SduxHost } from './host';
import { validateManifest, type ExtensionManifest } from './manifest';

/**
 * The document a portal reads to learn which extensions it has: a list of
 * manifests as JSON. SDUX defines this format and what a portal does with
 * it. Where the document comes from is the portal's business: a static
 * file, a service with a database behind it, or something built per user.
 *
 *     { "sdux": "registry", "v": 1, "extensions": [ { "id": "billing", "script": "https://…/extension.js" } ] }
 *
 * Whoever serves it is trusted as much as the portal's own code: it decides
 * what runs, what each extension may reach (`network`) and which exact file
 * is started (`integrity`). An extension does not get to say those things
 * about itself.
 */
export interface RegistryDocument {
  sdux: 'registry';
  /** The version of this format. */
  v: 1;
  extensions: ExtensionManifest[];
}

/** An entry of a registry document that could not be used, and why. */
export interface RegistryProblem {
  /** Where it stood in `extensions`. */
  index: number;
  /** Its id, if it had a usable one. */
  id?: string;
  message: string;
}

export interface ParsedRegistry {
  /** The manifests that can be registered, in the document's order. */
  extensions: ExtensionManifest[];
  /** The entries that cannot. One bad entry does not cost the portal the others. */
  problems: RegistryProblem[];
}

export interface ParseRegistryOptions {
  /** The URL the document came from. A relative `entry` or `script` is resolved against it. */
  base?: string;
}

// The fields of a manifest. Anything else in an entry is left out, so a newer registry does not break an older portal.
const FIELDS = ['id', 'entry', 'script', 'integrity', 'network', 'name', 'version', 'mount', 'resources', 'surfaces', 'requires', 'permits', 'methods', 'idleAfterMs', 'tokens'] as const;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isStrings = (value: unknown): boolean => Array.isArray(value) && value.every((item) => typeof item === 'string');

function readEntry(entry: unknown, base: string | undefined): ExtensionManifest {
  if (!isObject(entry)) throw new Error('an extension must be an object');
  if (typeof entry.id !== 'string') throw new Error('an extension needs an id');
  const manifest: Record<string, unknown> = {};
  for (const field of FIELDS) if (entry[field] !== undefined && entry[field] !== null) manifest[field] = entry[field];
  const where = `Extension "${entry.id}"`;
  for (const field of ['entry', 'script', 'integrity', 'name', 'version', 'mount'] as const) {
    if (manifest[field] !== undefined && typeof manifest[field] !== 'string') throw new Error(`${where}: ${field} must be a string`);
  }
  if (manifest.surfaces !== undefined && !isStrings(manifest.surfaces)) throw new Error(`${where}: surfaces must be a list of names`);
  if (manifest.methods !== undefined && !(Array.isArray(manifest.methods) && manifest.methods.every(isObject))) throw new Error(`${where}: methods must be a list of method contracts`);
  for (const field of ['resources', 'requires', 'permits', 'tokens'] as const) {
    if (manifest[field] !== undefined && !isObject(manifest[field])) throw new Error(`${where}: ${field} must be an object`);
  }
  if (base !== undefined) {
    for (const field of ['entry', 'script'] as const) {
      const value = manifest[field];
      if (typeof value !== 'string' || value.length === 0) continue;
      try {
        manifest[field] = new URL(value, base).href;
      } catch {
        throw new Error(`${where}: ${field} is not a URL`);
      }
    }
  }
  const result = manifest as unknown as ExtensionManifest;
  validateManifest(result);
  return result;
}

/**
 * Read a registry document: anything that came out of `JSON.parse`. Throws
 * if it is not a registry document this version understands. Entries that
 * are not usable manifests, or that repeat an id, are reported in
 * `problems` and left out.
 */
export function parseRegistry(document: unknown, options: ParseRegistryOptions = {}): ParsedRegistry {
  if (!isObject(document) || document.sdux !== 'registry') throw new Error('Not an SDUX registry document: expected { "sdux": "registry", "v": 1, "extensions": [...] }');
  if (document.v !== 1) throw new Error(`Unsupported registry document version ${JSON.stringify(document.v)}: this portal reads version 1`);
  if (!Array.isArray(document.extensions)) throw new Error('A registry document needs an "extensions" list');
  const extensions: ExtensionManifest[] = [];
  const problems: RegistryProblem[] = [];
  const seen = new Set<string>();
  document.extensions.forEach((entry: unknown, index) => {
    const id = isObject(entry) && typeof entry.id === 'string' ? entry.id : undefined;
    try {
      const manifest = readEntry(entry, options.base);
      if (seen.has(manifest.id)) throw new Error(`Extension "${manifest.id}" is listed more than once`);
      seen.add(manifest.id);
      extensions.push(manifest);
    } catch (error) {
      problems.push({ index, ...(id === undefined ? {} : { id }), message: (error as Error).message });
    }
  });
  return { extensions, problems };
}

export interface FetchRegistryOptions {
  /** Passed to `fetch`: credentials, headers, a signal. */
  init?: RequestInit;
  /** In place of the global `fetch`. */
  fetch?: typeof fetch;
}

/**
 * Fetch a registry document and read it. A convenience over `fetch` and
 * `parseRegistry`; a portal that gets its document another way calls
 * `parseRegistry` itself.
 */
export async function fetchRegistry(url: string, options: FetchRegistryOptions = {}): Promise<ParsedRegistry> {
  const response = await (options.fetch ?? fetch)(url, { ...options.init, headers: { accept: 'application/json', ...(options.init?.headers as Record<string, string> | undefined) } });
  if (!response.ok) throw new Error(`The registry at ${url} answered ${response.status}`);
  let document: unknown;
  try {
    document = await response.json();
  } catch {
    throw new Error(`The registry at ${url} did not answer with JSON`);
  }
  return parseRegistry(document, { base: response.url || url });
}

/** What `applyRegistry` did, by extension id. */
export interface RegistryChanges {
  added: string[];
  removed: string[];
  /** Registered before with a different manifest: unloaded and registered again. */
  replaced: string[];
  /** Could not be registered, e.g. a mount another extension has. A replaced extension that fails is gone. */
  failed: { id: string; message: string }[];
}

export interface ApplyRegistryOptions {
  /** Extensions the portal registered itself, in code: left alone whatever the document says. */
  keep?: readonly string[];
}

/** The same text for the same manifest, whatever order its fields were written in. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isObject(value)) {
    return `{${Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * Bring a host in line with a registry's manifests: register the ones it
 * lacks, unregister the ones no longer listed, and replace the ones whose
 * manifest changed. Extensions whose manifest is the same are not touched,
 * so they keep running. Call it at startup and again whenever the portal
 * fetches the document anew.
 */
export function applyRegistry(host: SduxHost, extensions: readonly ExtensionManifest[], options: ApplyRegistryOptions = {}): RegistryChanges {
  const keep = new Set(options.keep ?? []);
  const wanted = new Map(extensions.filter((manifest) => !keep.has(manifest.id)).map((manifest) => [manifest.id, manifest]));
  const changes: RegistryChanges = { added: [], removed: [], replaced: [], failed: [] };
  const present = new Set<string>();
  // Everything that goes, goes first: what comes may need its mount or its resource types.
  for (const { manifest } of host.list()) {
    if (keep.has(manifest.id)) continue;
    const next = wanted.get(manifest.id);
    // The host records the mount it gave an extension that named none.
    if (next !== undefined && canonical({ ...next, mount: next.mount ?? `/${next.id}` }) === canonical(manifest)) {
      present.add(manifest.id);
      continue;
    }
    host.unregister(manifest.id);
    if (next === undefined) changes.removed.push(manifest.id);
    else changes.replaced.push(manifest.id);
  }
  for (const manifest of wanted.values()) {
    if (present.has(manifest.id)) continue;
    try {
      host.register(manifest);
      if (!changes.replaced.includes(manifest.id)) changes.added.push(manifest.id);
    } catch (error) {
      changes.failed.push({ id: manifest.id, message: (error as Error).message });
    }
  }
  return changes;
}
