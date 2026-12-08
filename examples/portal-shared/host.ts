import { standardDefinitions } from '@sdux/components';
import type { AnyComponentDefinition } from '@sdux/core';
import { createHost, type ExtensionManifest, type SduxHost, type TokenGrant, type TokenRequest } from '@sdux/core/host';
import { badge } from './components';
import { getUser } from './methods';

/** Injected by the dev server: the (different) site the example extensions are served from. */
declare const __EXTENSION_ORIGIN__: string;

// Each extension owns the URLs under its mount, which defaults to `/<id>`.
const manifests: ExtensionManifest[] = [
  {
    id: 'hello',
    name: 'Hello',
    mount: '/hello',
    entry: `${__EXTENSION_ORIGIN__}/extension-hello/`,
    // What hello needs from other extensions...
    // ...and from the portal: a token for the shared directory service. `self` needs no entry here.
    requires: { embed: ['customers:/customers/:key/card'], tokens: ['directory'] },
    tokens: { self: { audience: 'api://hello', origins: ['https://hello-api.example.com'] } },
  },
  {
    id: 'customers',
    name: 'Customers',
    entry: `${__EXTENSION_ORIGIN__}/extension-customers/`,
    // ...and who customers lets use what it offers. Access needs both.
    permits: { embed: { '/customers/:key/card': ['hello'] } },
  },
  {
    id: 'notes',
    name: 'Notes',
    entry: `${__EXTENSION_ORIGIN__}/extension-notes/`,
    // A token for its own sync server.
    tokens: { self: { audience: 'api://notes' } },
  },
  // A script, not a page: the portal starts it in a worker itself, so it cannot run on a main thread,
  // and it may connect only to where its script came from. Nothing about that is up to the extension.
  { id: 'rogue', name: 'Rogue', script: `${__EXTENSION_ORIGIN__}/extension-rogue/dist/extension.js` },
];

/**
 * Applications the portal knows of but has not been given: they are added and
 * removed while it runs. A real portal would fetch this list from a registry
 * service; nothing about an entry is special, it is a manifest like the others.
 */
export const catalogue: ExtensionManifest[] = [
  {
    id: 'storage',
    name: 'Storage accounts',
    script: `${__EXTENSION_ORIGIN__}/extension-storage/dist/extension.js`,
    // The kind of thing it manages. Anyone can now go to an account by type and id; only storage knows its routes.
    resources: {
      'storage.account': { label: 'Storage account', route: '/instances/:id', views: { configuration: '/instances/:id/configuration', access: '/instances/:id/access' } },
    },
    // One page of every account is the access application's card.
    requires: { embed: ['access:/resources/:type/:id/assignments'] },
  },
  {
    id: 'access',
    name: 'Access control',
    script: `${__EXTENSION_ORIGIN__}/extension-access/dist/extension.js`,
    permits: { embed: { '/resources/:type/:id/assignments': ['storage'] } },
  },
];

// Which of them this browser tab has added, so a reload brings back the same portal.
const ADDED = 'sdux-example-added';
const added = (): string[] => {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(ADDED) ?? '[]');
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
};
const remember = (ids: string[]): void => {
  try {
    sessionStorage.setItem(ADDED, JSON.stringify(ids));
  } catch {
    // no storage: the portal simply starts without them next time
  }
};

/** Add an application from the catalogue. Its pages work at once, the one on screen included. */
export function addApplication(host: SduxHost, id: string): void {
  const manifest = catalogue.find((item) => item.id === id);
  if (!manifest || host.list().some((item) => item.manifest.id === id)) return;
  host.register(manifest);
  remember([...added().filter((item) => item !== id), id]);
}

/** Take one away again: it is unloaded, and its URLs belong to nobody. */
export function removeApplication(host: SduxHost, id: string): void {
  if (!catalogue.some((item) => item.id === id)) return;
  host.unregister(id);
  remember(added().filter((item) => item !== id));
}

/**
 * Stands in for the portal's identity provider. A real portal would exchange
 * its session for a token with this audience (OAuth token exchange,
 * on-behalf-of, MSAL...). This one is unsigned and proves nothing.
 */
function demoToken({ extensionId, audience, scopes }: TokenRequest): TokenGrant {
  const expiresAt = Date.now() + 5 * 60_000;
  const part = (value: object) => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const claims = { sub: 'ada', aud: audience, azp: extensionId, scp: scopes.join(' '), exp: Math.floor(expiresAt / 1000) };
  return { token: `${part({ alg: 'none', typ: 'JWT' })}.${part(claims)}.`, expiresAt };
}

/**
 * The host both example portals use: same extensions, same grants, same
 * tokens, same component contracts. Each portal draws those components its
 * own way. `extra` is for contracts only one of them offers.
 */
export function createExampleHost(extra: AnyComponentDefinition[] = []): SduxHost {
  const host = createHost({
    surfaces: ['main'],
    // The contracts this portal offers. The host checks every node an extension sends against them.
    components: [...standardDefinitions, badge, ...extra],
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

  for (const manifest of manifests) host.register(manifest);
  for (const manifest of catalogue) if (added().includes(manifest.id)) host.register(manifest);

  // Surface misconfigured grants at startup rather than when a user reaches them.
  for (const unmet of host.unmetRequirements()) {
    console.warn(`[portal] ${unmet.extensionId} requires ${unmet.kind} "${unmet.requirement}": ${unmet.reason}`);
  }

  return host;
}
