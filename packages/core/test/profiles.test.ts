import { afterEach, describe, expect, it } from 'vitest';
import { createHost, createProfiles, filterProfiles, parseRegistry, resolveProfiles, type ProfileStore, type RegistryDocument, type SduxHost } from '../src/host';

const stable = 'https://cdn.example.com/billing/1.4.0/extension.js';
const canary = 'https://cdn.example.com/billing/1.5.0-rc.1/extension.js';
const local = 'http://127.0.0.1:5171/billing/extension.js';
const document = (): RegistryDocument => ({
  sdux: 'registry',
  v: 1,
  extensions: [
    {
      id: 'billing',
      name: 'Billing',
      version: '1.4.0',
      script: stable,
      integrity: 'sha384-AAAA',
      network: ['https://api.example.com'],
      profiles: {
        canary: { script: canary, integrity: 'sha384-BBBB', version: '1.5.0-rc.1' },
        local: { script: local, integrity: null, version: null },
      },
    },
    { id: 'reports', script: 'https://cdn.example.com/reports/extension.js' },
  ],
});

let host: SduxHost;
afterEach(() => host?.destroy());
const running = () => Object.fromEntries(host.list().map(({ manifest }) => [manifest.id, manifest.script]));
const memory = (initial: Record<string, string> = {}): ProfileStore & { choices: Record<string, string> } => {
  const store = { choices: initial, read: () => store.choices, write: (choices: Record<string, string>) => void (store.choices = choices) };
  return store;
};

describe('profiles in a registry document', () => {
  it('are the entry with some fields changed, each a whole manifest with its name on it', () => {
    const { extensions, profiles, problems } = parseRegistry(document());
    expect(problems).toEqual([]);
    // The entry is the default, and reads as it always did.
    expect(extensions[0]).toEqual({ id: 'billing', name: 'Billing', version: '1.4.0', script: stable, integrity: 'sha384-AAAA', network: ['https://api.example.com'] });
    expect(profiles).toEqual({
      billing: {
        canary: { id: 'billing', profile: 'canary', name: 'Billing', version: '1.5.0-rc.1', script: canary, integrity: 'sha384-BBBB', network: ['https://api.example.com'] },
        // null takes a field away: a local build has no hash to match.
        local: { id: 'billing', profile: 'local', name: 'Billing', script: local, network: ['https://api.example.com'] },
      },
    });
  });

  it('cost only themselves when they are wrong, and cannot change which extension they are', () => {
    const { extensions, profiles, problems } = parseRegistry({
      sdux: 'registry',
      v: 1,
      extensions: [
        { id: 'billing', script: stable, profiles: { Canary: { script: canary }, broken: { mount: 'nope' }, other: { id: 'reports', profile: 'stable', script: canary }, relative: { script: 'next/extension.js' } } },
        { id: 'reports', script: stable, profiles: ['canary'] },
      ],
    }, { base: 'https://registry.example.com/registry.json' });
    expect(extensions.map(({ id }) => id)).toEqual(['billing', 'reports']);
    expect(profiles).toEqual({
      billing: {
        other: { id: 'billing', profile: 'other', script: canary },
        relative: { id: 'billing', profile: 'relative', script: 'https://registry.example.com/next/extension.js' },
      },
    });
    expect(problems).toEqual([
      { index: 0, id: 'billing', profile: 'Canary', message: expect.stringContaining('not a usable profile name') },
      { index: 0, id: 'billing', profile: 'broken', message: expect.stringContaining('mount') },
      { index: 1, id: 'reports', message: expect.stringContaining('profiles must be an object') },
    ]);
  });
});

describe('whoever serves the document', () => {
  it('decides which profiles a reader is sent', () => {
    const original = document();
    const forStaff = filterProfiles(original, (extensionId, profile) => extensionId === 'billing' && profile === 'canary');
    expect(forStaff.extensions[0]!.profiles).toEqual({ canary: { script: canary, integrity: 'sha384-BBBB', version: '1.5.0-rc.1' } });
    const forEveryone = filterProfiles(original, () => false);
    expect(forEveryone.extensions.every((entry) => !('profiles' in entry))).toBe(true);
    expect(parseRegistry(forEveryone).profiles).toEqual({});
    // The original is whole.
    expect(Object.keys(original.extensions[0]!.profiles!)).toEqual(['canary', 'local']);
  });

  it('can settle the version itself, and send no choice at all', () => {
    const pinned = resolveProfiles(document(), (extensionId) => (extensionId === 'billing' ? 'local' : 'canary'));
    expect(pinned.extensions).toEqual([
      { id: 'billing', profile: 'local', name: 'Billing', script: local, network: ['https://api.example.com'] },
      // It has no such profile, so its default.
      { id: 'reports', script: 'https://cdn.example.com/reports/extension.js' },
    ]);
    const { extensions, profiles, problems } = parseRegistry(pinned);
    expect(problems).toEqual([]);
    expect(profiles).toEqual({});
    expect(extensions[0]!.profile).toBe('local');
    expect(resolveProfiles(document(), () => undefined).extensions[0]).toMatchObject({ script: stable, integrity: 'sha384-AAAA' });
  });
});

describe('choosing a profile at the portal', () => {
  it('runs the defaults until something else is chosen, and replaces the extension where it stands', () => {
    host = createHost({ surfaces: ['main'] });
    const profiles = createProfiles(host, { store: false });
    expect(profiles.apply(parseRegistry(document()))).toMatchObject({ added: ['billing', 'reports'] });
    expect(running()).toEqual({ billing: stable, reports: 'https://cdn.example.com/reports/extension.js' });
    expect(profiles.list()).toEqual([
      {
        extensionId: 'billing',
        name: 'Billing',
        active: undefined,
        options: [
          { profile: undefined, version: '1.4.0', source: stable },
          { profile: 'canary', version: '1.5.0-rc.1', source: canary },
          { profile: 'local', source: local },
        ],
      },
    ]);

    let told = 0;
    profiles.subscribe(() => told++);
    expect(profiles.select('billing', 'canary')).toEqual({ added: [], removed: [], replaced: ['billing'], failed: [] });
    expect(running().billing).toBe(canary);
    expect(profiles.active('billing')).toBe('canary');
    expect(host.list().find(({ manifest }) => manifest.id === 'billing')!.manifest.profile).toBe('canary');
    expect(told).toBe(1);

    // The same choice again changes nothing, so nothing is restarted.
    expect(profiles.select('billing', 'canary').replaced).toEqual([]);
    expect(profiles.select('billing', undefined).replaced).toEqual(['billing']);
    expect(running().billing).toBe(stable);
    expect(profiles.active('billing')).toBeUndefined();
  });

  it('cannot run a profile the document did not offer', () => {
    host = createHost({ surfaces: ['main'] });
    const profiles = createProfiles(host, { store: false });
    profiles.apply(parseRegistry(filterProfiles(document(), (_extensionId, profile) => profile === 'canary')));
    expect(() => profiles.select('billing', 'local')).toThrow('Extension "billing" was not offered a profile called "local"');
    expect(() => profiles.select('reports', 'canary')).toThrow(/was not offered/);
    expect(() => profiles.select('billing', 'constructor')).toThrow(/was not offered/);
    expect(() => profiles.select('constructor', 'canary')).toThrow(/was not offered/);
    expect(running().billing).toBe(stable);
  });

  it('remembers the choice, and drops one the registry has taken away', () => {
    host = createHost({ surfaces: ['main'] });
    // As left by an earlier page: one choice that still stands, one for a profile this reader is no longer sent.
    const store = memory({ billing: 'local', reports: 'canary' });
    const profiles = createProfiles(host, { store });
    profiles.apply(parseRegistry(document()));
    expect(running().billing).toBe(local);
    expect(store.choices).toEqual({ billing: 'local' });

    // The registry stops offering it: back to the default, and the choice does not come back with the profile.
    profiles.apply(parseRegistry(filterProfiles(document(), () => false)));
    expect(running().billing).toBe(stable);
    expect(store.choices).toEqual({});
    profiles.apply(parseRegistry(document()));
    expect(running().billing).toBe(stable);

    profiles.select('billing', 'canary');
    expect(store.choices).toEqual({ billing: 'canary' });
    expect(profiles.reset().replaced).toEqual(['billing']);
    expect(store.choices).toEqual({});
  });

  it('leaves alone what the portal registered itself', () => {
    host = createHost({ surfaces: ['main'] });
    host.register({ id: 'shell', script: 'https://portal.example.com/shell.js' });
    const profiles = createProfiles(host, { store: false });
    profiles.apply(parseRegistry(document()), { keep: ['shell'] });
    profiles.select('billing', 'canary');
    expect(Object.keys(running()).sort()).toEqual(['billing', 'reports', 'shell']);
    expect(running().shell).toBe('https://portal.example.com/shell.js');
  });
});
