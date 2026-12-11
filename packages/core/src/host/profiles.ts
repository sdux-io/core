import type { SduxHost } from './host';
import type { ExtensionManifest } from './manifest';
import { applyRegistry, type ApplyRegistryOptions, type ParsedRegistry, type RegistryChanges } from './manifest-registry';

/** Where the choices are remembered: profile name by extension id. */
export interface ProfileStore {
  read(): Record<string, string>;
  write(choices: Record<string, string>): void;
}

export interface ProfilesOptions {
  /**
   * Where to remember which profile was chosen for which extension.
   * Default: this tab, until it is closed (`sessionStorage`), so a reload
   * keeps the choice and a new tab starts from the defaults. `false`
   * remembers nothing beyond this page.
   */
  store?: ProfileStore | false;
}

/** One version of an extension that can be run. */
export interface ProfileOption {
  /** The profile's name; `undefined` for the registry's default. */
  profile: string | undefined;
  version?: string;
  /** Where its code comes from. */
  source: string;
}

/** An extension that was offered more than its default. */
export interface ProfileChoice {
  extensionId: string;
  name?: string;
  /** The profile in use; `undefined` for the default. */
  active: string | undefined;
  /** The default first, then the profiles offered. */
  options: ProfileOption[];
}

export interface SduxProfiles {
  /**
   * Bring the host in line with a registry document, as `applyRegistry`
   * does, running each extension from the profile chosen for it. Call it
   * wherever the portal called `applyRegistry`. A choice the document no
   * longer offers is dropped, and the default runs.
   */
  apply(registry: ParsedRegistry, options?: ApplyRegistryOptions): RegistryChanges;
  /** The extensions that have a choice, and what is chosen. */
  list(): ProfileChoice[];
  /** The profile in use for an extension; `undefined` for the default. */
  active(extensionId: string): string | undefined;
  /**
   * Run an extension from another profile, or from its default
   * (`undefined`). The extension is replaced where it stands. Throws for a
   * profile the last document did not offer: there is nothing to run.
   */
  select(extensionId: string, profile: string | undefined): RegistryChanges;
  /** Back to the default for every extension. */
  reset(): RegistryChanges;
  /** Called after the choices or what is offered changed. Returns a function that stops it. */
  subscribe(listener: () => void): () => void;
}

const STORAGE_KEY = 'sdux.profiles';

function sessionStore(): ProfileStore {
  let memory: Record<string, string> = {};
  return {
    read() {
      try {
        const stored: unknown = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '{}');
        if (typeof stored === 'object' && stored !== null && !Array.isArray(stored)) {
          return Object.fromEntries(Object.entries(stored).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
        }
      } catch {
        // No storage here, or something else wrote to it: this page's memory will do.
      }
      return memory;
    },
    write(choices) {
      memory = choices;
      try {
        if (Object.keys(choices).length === 0) sessionStorage.removeItem(STORAGE_KEY);
        else sessionStorage.setItem(STORAGE_KEY, JSON.stringify(choices));
      } catch {
        // As above.
      }
    },
  };
}

/**
 * Lets the person at the portal choose which of the registry's profiles an
 * extension runs from: a canary build, a version under review, their own
 * machine. The choice is only ever among the profiles the registry document
 * offered this reader, so who may run what is decided where the document is
 * served, not here.
 *
 *     const profiles = createProfiles(host);
 *     profiles.apply(await fetchRegistry(url));     // in place of applyRegistry
 *     mountDevtools(host, { profiles });            // a tab to switch in
 */
export function createProfiles(host: SduxHost, options: ProfilesOptions = {}): SduxProfiles {
  const store: ProfileStore = options.store === false ? { read: () => ({}), write: () => undefined } : (options.store ?? sessionStore());
  let choices: Record<string, string> = options.store === false ? {} : store.read();
  let registry: ParsedRegistry = { extensions: [], profiles: {}, problems: [] };
  let applyOptions: ApplyRegistryOptions | undefined;
  const listeners = new Set<() => void>();

  const offered = (extensionId: string, profile: string): ExtensionManifest | undefined =>
    Object.hasOwn(registry.profiles, extensionId) && Object.hasOwn(registry.profiles[extensionId]!, profile) ? registry.profiles[extensionId]![profile] : undefined;

  const run = (): RegistryChanges => {
    // What was chosen before but is not on offer now is forgotten, not kept for later: the registry took it away.
    const kept = Object.fromEntries(Object.entries(choices).filter(([extensionId, profile]) => offered(extensionId, profile) !== undefined));
    if (Object.keys(kept).length !== Object.keys(choices).length) store.write(kept);
    choices = kept;
    const changes = applyRegistry(
      host,
      registry.extensions.map((manifest) => (Object.hasOwn(choices, manifest.id) ? offered(manifest.id, choices[manifest.id]!)! : manifest)),
      applyOptions,
    );
    for (const listener of [...listeners]) listener();
    return changes;
  };

  return {
    apply(next, nextOptions) {
      registry = next;
      applyOptions = nextOptions;
      return run();
    },
    list() {
      return registry.extensions
        .filter((manifest) => Object.hasOwn(registry.profiles, manifest.id) && Object.keys(registry.profiles[manifest.id]!).length > 0)
        .map((manifest) => {
          const option = (profile: string | undefined, from: ExtensionManifest): ProfileOption => ({
            profile,
            ...(from.version === undefined ? {} : { version: from.version }),
            source: (from.script ?? from.entry)!,
          });
          return {
            extensionId: manifest.id,
            ...(manifest.name === undefined ? {} : { name: manifest.name }),
            active: Object.hasOwn(choices, manifest.id) ? choices[manifest.id] : undefined,
            options: [option(undefined, manifest), ...Object.entries(registry.profiles[manifest.id]!).map(([name, from]) => option(name, from))],
          };
        });
    },
    active: (extensionId) => (Object.hasOwn(choices, extensionId) ? choices[extensionId] : undefined),
    select(extensionId, profile) {
      if (profile !== undefined && offered(extensionId, profile) === undefined) {
        throw new Error(`Extension "${extensionId}" was not offered a profile called "${String(profile).slice(0, 40)}"`);
      }
      const { [extensionId]: _previous, ...rest } = choices;
      choices = profile === undefined ? rest : { ...rest, [extensionId]: profile };
      store.write(choices);
      return run();
    },
    reset() {
      choices = {};
      store.write(choices);
      return run();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
