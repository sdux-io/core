import { ASK_NAME_PATTERN } from '../protocol/ask';
import { PatternTable, compilePattern } from '../protocol/pattern';
import type { ExtensionManifest } from './manifest';

/**
 * Access between extensions takes two declarations: the consumer `requires`
 * it and the provider `permits` that consumer. Both live in the manifests, so
 * the answer is known without starting either extension.
 */

/** Who a provider lets use one of its methods or partials: named extensions, or `'*'` for any that require it. */
export type Permitted = string[] | '*';

export interface Requires {
  /** Partials to embed, as `<extension>:<partial pattern>` (e.g. `crm:/customers/:id/card`) or `<extension>:*`. */
  embed?: string[];
  /** Methods to call, as `<extension>.<method>` or `<extension>.*`. */
  call?: string[];
  /** What to ask other extensions for, as `<extension>.<ask>` (e.g. `ticketing.pickTicket`) or `<extension>.*`. The portal needs no entry. */
  ask?: string[];
  /**
   * Shared token resources to ask the portal for, by name. Unlike `embed` and
   * `call` there is no other side to agree: the portal defines the resources
   * and accepts this manifest. `self` and the portal's default need no entry.
   */
  tokens?: string[];
}

export interface Permits {
  /** Partial pattern, exactly as passed to `ext.partial`, to who may embed it. */
  embed?: Record<string, Permitted>;
  /** Method name, as passed to `ext.expose`, to who may call it. */
  call?: Record<string, Permitted>;
  /** What this extension answers, by the name of the ask, to who may ask it. */
  ask?: Record<string, Permitted>;
}

export type GrantDecision = { allowed: true; pattern?: string } | { allowed: false; reason: string };

const allows = (permitted: Permitted | undefined, consumer: string): boolean =>
  permitted === '*' || (Array.isArray(permitted) && permitted.includes(consumer));

function decideNamed(kind: 'call' | 'ask', consumer: ExtensionManifest, provider: ExtensionManifest, name: string): GrantDecision {
  const item = `${provider.id}.${name}`;
  const required = consumer.requires?.[kind] ?? [];
  if (!required.includes(item) && !required.includes(`${provider.id}.*`)) {
    return { allowed: false, reason: `"${consumer.id}" does not require "${item}"` };
  }
  const offered = provider.permits?.[kind] ?? {};
  if (!allows(Object.hasOwn(offered, name) ? offered[name] : undefined, consumer.id)) {
    return { allowed: false, reason: `"${provider.id}" does not permit "${consumer.id}" to ${kind === 'call' ? 'call' : 'ask for'} "${name}"` };
  }
  return { allowed: true };
}

/** May `consumer` call `<provider.id>.<name>`? */
export function decideCall(consumer: ExtensionManifest, provider: ExtensionManifest, name: string): GrantDecision {
  return decideNamed('call', consumer, provider, name);
}

/** May `consumer` ask `provider` for `name`? */
export function decideAsk(consumer: ExtensionManifest, provider: ExtensionManifest, name: string): GrantDecision {
  return decideNamed('ask', consumer, provider, name);
}

/**
 * May `consumer` embed the partial of `provider` at `path`? The path is
 * matched against the patterns the provider offers; the most specific one
 * decides, and is returned so the provider serves exactly that partial.
 */
export function decideEmbed(consumer: ExtensionManifest, provider: ExtensionManifest, path: string): GrantDecision {
  const offered = new PatternTable<Permitted>();
  for (const [pattern, permitted] of Object.entries(provider.permits?.embed ?? {})) offered.add(pattern, permitted);
  const match = offered.find(path);
  if (!match) return { allowed: false, reason: `"${provider.id}" offers no partial at "${path}"` };

  const required = consumer.requires?.embed ?? [];
  if (!required.includes(`${provider.id}:${match.pattern}`) && !required.includes(`${provider.id}:*`)) {
    return { allowed: false, reason: `"${consumer.id}" does not require "${provider.id}:${match.pattern}"` };
  }
  if (!allows(match.handler, consumer.id)) {
    return { allowed: false, reason: `"${provider.id}" does not permit "${consumer.id}" to embed "${match.pattern}"` };
  }
  return { allowed: true, pattern: match.pattern };
}

/**
 * Whether `consumer` requires anything of `providerId` that could be at
 * `path`. All that can be said of a provider that is not registered: there
 * is no manifest to say what it offers.
 */
export function requiresEmbed(consumer: ExtensionManifest, providerId: string, path: string): boolean {
  return (consumer.requires?.embed ?? []).some((entry) => {
    if (!entry.startsWith(`${providerId}:`)) return false;
    const pattern = entry.slice(providerId.length + 1);
    if (pattern === '*') return true;
    const wanted = new PatternTable<true>();
    wanted.add(pattern, true);
    return wanted.find(path) !== undefined;
  });
}

/** A `requires` entry that cannot currently be satisfied. */
export interface UnmetRequirement {
  extensionId: string;
  kind: 'embed' | 'call' | 'ask' | 'token';
  /** The entry as written in the manifest. */
  requirement: string;
  reason: 'unknown-extension' | 'not-offered' | 'not-permitted';
}

/** Check every `requires` entry against the registered manifests and the token resources the portal defines. */
export function findUnmetRequirements(manifests: readonly ExtensionManifest[], tokenResources: readonly string[] = []): UnmetRequirement[] {
  const byId = new Map(manifests.map((manifest) => [manifest.id, manifest]));
  const unmet: UnmetRequirement[] = [];
  for (const consumer of manifests) {
    const check = (kind: 'embed' | 'call' | 'ask', requirement: string, providerId: string, item: string) => {
      const provider = byId.get(providerId);
      const offers = provider?.permits?.[kind] ?? {};
      const candidates = item === '*' ? Object.values(offers) : item in offers ? [offers[item]] : [];
      const reason = !provider
        ? 'unknown-extension'
        : candidates.length === 0
          ? 'not-offered'
          : candidates.some((permitted) => allows(permitted, consumer.id))
            ? undefined
            : 'not-permitted';
      if (reason) unmet.push({ extensionId: consumer.id, kind, requirement, reason });
    };
    for (const entry of consumer.requires?.embed ?? []) {
      const colon = entry.indexOf(':');
      check('embed', entry, entry.slice(0, colon), entry.slice(colon + 1));
    }
    for (const kind of ['call', 'ask'] as const) {
      for (const entry of consumer.requires?.[kind] ?? []) {
        const dot = entry.indexOf('.');
        check(kind, entry, entry.slice(0, dot), entry.slice(dot + 1));
      }
    }
    for (const entry of consumer.requires?.tokens ?? []) {
      if (!tokenResources.includes(entry)) unmet.push({ extensionId: consumer.id, kind: 'token', requirement: entry, reason: 'not-offered' });
    }
  }
  return unmet;
}

/** Validate the shape of a manifest's grants. Throws with a message naming the problem. */
export function validateGrants(manifest: ExtensionManifest): void {
  const fail = (message: string): never => {
    throw new Error(`Extension "${manifest.id}": ${message}`);
  };
  const id = '[a-z][a-z0-9-]*';
  for (const entry of manifest.requires?.embed ?? []) {
    const parts = new RegExp(`^(${id}):(.+)$`).exec(entry);
    if (!parts) fail(`requires.embed entry "${entry}" must look like "<extension>:<pattern>"`);
    else if (parts[2] !== '*') compilePattern(parts[2]!);
  }
  for (const entry of manifest.requires?.call ?? []) {
    if (!new RegExp(`^${id}\\.(\\*|[^.$*][^*]*)$`).test(entry)) {
      fail(`requires.call entry "${entry}" must look like "<extension>.<method>"`);
    }
  }
  for (const entry of manifest.requires?.ask ?? []) {
    const parts = new RegExp(`^${id}\\.(.+)$`).exec(entry);
    if (!parts || (parts[1] !== '*' && !ASK_NAME_PATTERN.test(parts[1]!))) fail(`requires.ask entry "${entry}" must look like "<extension>.<ask>"`);
  }
  const checkPermitted = (where: string, permitted: unknown) => {
    const ok = permitted === '*' || (Array.isArray(permitted) && permitted.every((item) => typeof item === 'string' && item !== '*'));
    if (!ok) fail(`${where} must be a list of extension ids or "*"`);
  };
  for (const [pattern, permitted] of Object.entries(manifest.permits?.embed ?? {})) {
    compilePattern(pattern);
    checkPermitted(`permits.embed["${pattern}"]`, permitted);
  }
  for (const [name, permitted] of Object.entries(manifest.permits?.call ?? {})) {
    if (name.length === 0 || name.startsWith('$')) fail(`permits.call name "${name}" is not a valid method name`);
    checkPermitted(`permits.call["${name}"]`, permitted);
  }
  for (const [name, permitted] of Object.entries(manifest.permits?.ask ?? {})) {
    if (!ASK_NAME_PATTERN.test(name)) fail(`permits.ask name "${name}" is not the name of an ask`);
    checkPermitted(`permits.ask["${name}"]`, permitted);
  }
}
