import { optional, standardDefinitions } from '@sduxio/components';
import type { AnyComponentDefinition } from '@sduxio/core';
import { createHost, createIframeConnector, createProfiles, fetchRegistry, type RegistryChanges, type SduxHost, type SduxProfiles, type TokenGrant, type TokenRequest } from '@sduxio/core/host';
import { badge } from './components';
import { getUser } from './methods';

/** Injected by the dev server: the example registry, a service of its own. */
declare const __REGISTRY_URL__: string;

/** Who is signed in to the example portals. */
const USER = 'ada';

const profiles = new WeakMap<SduxHost, SduxProfiles>();

/**
 * Which version of each extension runs, where the registry offered this
 * user more than one. The developer tools are given this to let them choose.
 */
export function profilesOf(host: SduxHost): SduxProfiles {
  let found = profiles.get(host);
  if (!found) profiles.set(host, (found = createProfiles(host)));
  return found;
}

/** What to tell the user is not as everyone else has it: one line per extension running from a profile. */
export function offDefault(host: SduxHost): string[] {
  return profilesOf(host)
    .list()
    .filter(({ active }) => active !== undefined)
    .map(({ extensionId, name, active }) => `${name ?? extensionId} is running from its “${active}” profile`);
}

/**
 * Bring the portal in line with the registry: which extensions it has, where
 * each runs from, what each may reach. Nothing about an extension is written
 * into the portal. Called at startup and whenever the registry may have changed.
 */
export async function syncRegistry(host: SduxHost): Promise<RegistryChanges> {
  // The registry is told who is asking, and answers with what that person may run. `user` stands in for a session.
  const registry = await fetchRegistry(`${__REGISTRY_URL__}/registry.json?user=${encodeURIComponent(USER)}`);
  for (const problem of registry.problems) {
    console.warn(`[portal] registry entry ${problem.id ?? `#${problem.index}`}${problem.profile ? ` (profile ${problem.profile})` : ''} left out: ${problem.message}`);
  }
  // Each extension runs from the profile chosen for it in the developer tools, or from its default.
  const changes = profilesOf(host).apply(registry);
  for (const failure of changes.failed) console.warn(`[portal] ${failure.id} could not be registered: ${failure.message}`);
  // Surface misconfigured grants now rather than when a user reaches them.
  for (const unmet of host.unmetRequirements()) {
    console.warn(`[portal] ${unmet.extensionId} requires ${unmet.kind} "${unmet.requirement}": ${unmet.reason}`);
  }
  return changes;
}

/**
 * What follows is not SDUX: it is how this example's registry lets its
 * portals add and remove applications. Another registry would do it its own
 * way, or not offer it to the portal at all.
 */
export interface Application {
  id: string;
  name: string;
  enabled: boolean;
}

/** The applications that can be added to the portal or taken away. */
export async function listApplications(): Promise<Application[]> {
  const response = await fetch(`${__REGISTRY_URL__}/applications`);
  if (!response.ok) throw new Error(`The registry answered ${response.status}`);
  return (await response.json()) as Application[];
}

/** Ask the registry to switch an application on or off, then bring the portal in line with it. */
export async function setApplication(host: SduxHost, id: string, enabled: boolean): Promise<void> {
  const response = await fetch(`${__REGISTRY_URL__}/applications/${encodeURIComponent(id)}`, { method: enabled ? 'PUT' : 'DELETE' });
  if (!response.ok) throw new Error(`The registry answered ${response.status}`);
  await syncRegistry(host);
}

/**
 * Stands in for the portal's identity provider. A real portal would exchange
 * its session for a token with this audience (OAuth token exchange,
 * on-behalf-of, MSAL...). This one is unsigned and proves nothing.
 */
function demoToken({ extensionId, audience, scopes }: TokenRequest): TokenGrant {
  const expiresAt = Date.now() + 5 * 60_000;
  const part = (value: object) => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const claims = { sub: USER, aud: audience, azp: extensionId, scp: scopes.join(' '), exp: Math.floor(expiresAt / 1000) };
  return { token: `${part({ alg: 'none', typ: 'JWT' })}.${part(claims)}.`, expiresAt };
}

/**
 * The host both example portals use: same grants, same tokens, same
 * component contracts. Which extensions it has comes from the registry
 * (`syncRegistry`); none is named here. Each portal draws those components its
 * own way. `extra` is for contracts only one of them offers.
 */
export function createExampleHost(extra: AnyComponentDefinition[] = []): SduxHost {
  // The page's own policy covers the pages that start extensions, so those need its nonce (docs/security.md).
  const nonce = document.querySelector<HTMLScriptElement>('script[nonce]')?.nonce;
  const host = createHost({
    surfaces: ['main'],
    connector: createIframeConnector(nonce ? { nonce } : {}),
    // The contracts this portal offers. The host checks every node an extension sends against them.
    // The identity input is one a portal may leave out; both of these have a directory to search, and draw it.
    components: [...standardDefinitions, optional.identityInput, badge, ...extra],
    metadata: { theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light', locale: navigator.language },
    // Short intervals so the "Hang" demo resolves quickly; the defaults are far more relaxed.
    heartbeat: { intervalMs: 1_500, timeoutMs: 1_000, maxMissed: 2 },
    // Extensions nobody has used for five minutes are unloaded; they start again when next needed.
    idle: { afterMs: 5 * 60_000 },
    // The kinds of overlay this portal knows how to draw.
    overlays: { dialog: true, aside: true },
    // Extensions get tokens only from the portal, and only for audiences it has agreed to.
    tokens: {
      resources: { directory: { audience: 'https://directory.example.com', scopes: ['user.read'] } },
      acquire: demoToken,
    },
  });

  // A portal-specific API, available to every extension as `portal.getUser`. The host checks it against its contract.
  host.expose(getUser, () => ({ name: 'Ada Lovelace' }));

  return host;
}
