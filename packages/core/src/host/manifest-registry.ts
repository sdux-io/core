import type { SduxHost } from './host';
import { PROFILE_PATTERN, validateManifest, type ExtensionManifest } from './manifest';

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
  extensions: RegistryEntry[];
}

/**
 * What a profile changes: any field of the manifest but its id. A field
 * given replaces the entry's; `null` takes the entry's away (a local build
 * has no `integrity` to match).
 */
export type RegistryProfile = { [Field in Exclude<keyof ExtensionManifest, 'id' | 'profile'>]?: ExtensionManifest[Field] | null };

/**
 * An entry of a registry document: a manifest, and optionally other
 * versions of it by name.
 *
 *     { "id": "billing", "script": "https://cdn/billing/1.4.0/extension.js", "integrity": "sha384-…",
 *       "profiles": { "canary": { "script": "https://cdn/billing/1.5.0-rc.1/extension.js", "integrity": "sha384-…" } } }
 *
 * The entry itself is the default: what runs unless something else is
 * chosen. Whoever serves the document decides which profiles a reader is
 * sent (`filterProfiles`); the portal can only ever run one it was sent.
 */
export interface RegistryEntry extends ExtensionManifest {
  profiles?: Record<string, RegistryProfile>;
}

/** An entry of a registry document that could not be used, and why. */
export interface RegistryProblem {
  /** Where it stood in `extensions`. */
  index: number;
  /** Its id, if it had a usable one. */
  id?: string;
  /** The profile that could not be used. The entry itself, and its other profiles, still can. */
  profile?: string;
  message: string;
}

export interface ParsedRegistry {
  /** The manifests that can be registered, in the document's order: each entry's default. */
  extensions: ExtensionManifest[];
  /**
   * The other versions this reader was offered, by extension id and then by
   * profile name: each a whole manifest, labelled with its `profile`.
   * Extensions with none are not listed.
   */
  profiles: Record<string, Record<string, ExtensionManifest>>;
  /** The entries that cannot. One bad entry does not cost the portal the others. */
  problems: RegistryProblem[];
}

export interface ParseRegistryOptions {
  /** The URL the document came from. A relative `entry` or `script` is resolved against it. */
  base?: string;
}

// The fields of a manifest, and `resources`, which was one and is refused by name. Anything else in an entry is left out, so a newer registry does not break an older portal.
const FIELDS = ['id', 'profile', 'entry', 'script', 'integrity', 'network', 'name', 'version', 'mount', 'resources', 'surfaces', 'requires', 'permits', 'methods', 'idleAfterMs', 'tokens'] as const;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isStrings = (value: unknown): boolean => Array.isArray(value) && value.every((item) => typeof item === 'string');

function readEntry(entry: unknown, base: string | undefined): ExtensionManifest {
  if (!isObject(entry)) throw new Error('an extension must be an object');
  if (typeof entry.id !== 'string') throw new Error('an extension needs an id');
  const manifest: Record<string, unknown> = {};
  for (const field of FIELDS) if (entry[field] !== undefined && entry[field] !== null) manifest[field] = entry[field];
  const where = `Extension "${entry.id}"`;
  for (const field of ['profile', 'entry', 'script', 'integrity', 'name', 'version', 'mount'] as const) {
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
  const profiles: Record<string, Record<string, ExtensionManifest>> = {};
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
      return;
    }
    // A profile is the entry with some fields changed. One that does not make a usable manifest costs only itself.
    const offered = (entry as Record<string, unknown>).profiles;
    if (offered === undefined || offered === null) return;
    if (!isObject(offered)) return void problems.push({ index, id: id!, message: `Extension "${id}": profiles must be an object, by profile name` });
    for (const [name, changes] of Object.entries(offered)) {
      try {
        if (!PROFILE_PATTERN.test(name)) throw new Error(`Extension "${id}": "${name.slice(0, 40)}" is not a usable profile name: use lowercase letters, digits and dashes`);
        if (!isObject(changes)) throw new Error(`Extension "${id}", profile "${name}": a profile must be an object`);
        const { id: _id, profile: _profile, profiles: _profiles, ...fields } = changes;
        (profiles[id!] ??= {})[name] = readEntry({ ...(entry as object), ...fields, id, profile: name }, options.base);
      } catch (error) {
        problems.push({ index, id: id!, profile: name, message: (error as Error).message });
      }
    }
  });
  return { extensions, profiles, problems };
}

/**
 * For whoever serves a registry document: leave in it only the profiles
 * this reader may use. `allow` is asked about each one. The document that
 * comes back is the one to send; the original is not changed.
 *
 *     const forThem = filterProfiles(document, (extensionId, profile) => user.develops(extensionId) || profile === 'canary' && user.isStaff);
 *
 * This is where it is decided who may run what. A portal can switch between
 * the profiles it was sent and no others, so a profile that is filtered out
 * here cannot be run from that reader's browser by any means.
 */
export function filterProfiles(document: RegistryDocument, allow: (extensionId: string, profile: string, entry: RegistryEntry) => boolean): RegistryDocument {
  return {
    ...document,
    extensions: document.extensions.map((entry) => {
      const { profiles, ...manifest } = entry;
      const kept = Object.entries(isObject(profiles) ? profiles : {}).filter(([name]) => allow(entry.id, name, entry));
      return kept.length === 0 ? manifest : { ...manifest, profiles: Object.fromEntries(kept) as Record<string, RegistryProfile> };
    }),
  };
}

/**
 * For whoever serves a registry document: settle which version each
 * extension is, so the reader gets one manifest per extension and no
 * choice. `choose` names the profile for an extension, or nothing for its
 * default. For pinning a customer to a version, or a staged rollout.
 *
 *     const forThem = resolveProfiles(document, (extensionId) => rollout.profileFor(extensionId, user));
 *
 * A name that the entry does not have is ignored: the default is used.
 */
export function resolveProfiles(document: RegistryDocument, choose: (extensionId: string, entry: RegistryEntry) => string | undefined): RegistryDocument {
  return {
    ...document,
    extensions: document.extensions.map((entry) => {
      const { profiles, ...manifest } = entry;
      const name = choose(entry.id, entry);
      const changes = name !== undefined && isObject(profiles) && Object.hasOwn(profiles, name) ? profiles[name] : undefined;
      if (name === undefined || !isObject(changes)) return manifest;
      const merged: Record<string, unknown> = { ...manifest };
      for (const [field, value] of Object.entries(changes)) {
        if (field === 'id' || field === 'profile' || field === 'profiles') continue;
        if (value === null) delete merged[field];
        else merged[field] = value;
      }
      return { ...merged, profile: name } as RegistryEntry;
    }),
  };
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
  // Everything that goes, goes first: what comes may need its mount.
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
