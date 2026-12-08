import { afterEach, describe, expect, it } from 'vitest';
import { parseResourceLink, resourceLink, validateTree } from '../src';
import { connect, type SduxExtension } from '../src/extension';
import { createHost, type HostEvents, type SduxHost } from '../src/host';
import { createMemoryConnector } from '../src/testing';

describe('resource links', () => {
  it('are written and read back, whatever the id holds', () => {
    expect(resourceLink('storage.account', 'backups')).toBe('resource:storage.account/backups');
    expect(resourceLink('storage.account', 'a/b c', 'access')).toBe('resource:storage.account/a%2Fb%20c/access');
    expect(parseResourceLink('resource:storage.account/a%2Fb%20c/access')).toEqual({ type: 'storage.account', id: 'a/b c', view: 'access' });
    expect(parseResourceLink(' Resource:storage.account/backups ')).toEqual({ type: 'storage.account', id: 'backups' });
  });

  it('are refused when malformed', () => {
    for (const link of ['resource:', 'resource:storage.account', 'resource:storage.account/', 'resource:Storage/x', 'resource:a/b/c/d', 'resource:a/b/Not-A-View', 'resource:a/%E0%A4%A', '/storage/x']) {
      expect(parseResourceLink(link), link).toBeUndefined();
    }
  });

  it('are allowed in a tree wherever a link is', () => {
    expect(() => validateTree({ type: 'sdux.link', props: { text: 'Backups', href: resourceLink('storage.account', 'backups') } }, { extensionId: 'access' })).not.toThrow();
  });
});

describe('resource types', () => {
  let host: SduxHost;
  const extensions: Record<string, SduxExtension> = {};
  const storage = {
    id: 'storage',
    entry: 'https://storage.example.com/',
    mount: '/apps/storage',
    resources: {
      'storage.account': { label: 'Storage account', route: '/instances/:id', views: { access: '/instances/:id/access' } },
      'storage.container': { route: '/containers/:id' },
    },
  };

  function start() {
    host = createHost({
      surfaces: ['main'],
      heartbeat: false,
      connector: createMemoryConnector(async (transport, manifest) => {
        extensions[manifest.id] = await connect({ transport });
      }),
    });
    host.register(storage);
    host.register({ id: 'access', entry: 'https://access.example.com/' });
  }
  const events = <K extends keyof HostEvents>(event: K) => {
    const list: HostEvents[K][] = [];
    host.on(event, (payload) => list.push(payload));
    return list;
  };
  afterEach(() => host.destroy());

  it('resolve a type and id to the owner and its URL', () => {
    start();
    expect(host.resolveResource({ type: 'storage.account', id: 'backups' })).toEqual({ extensionId: 'storage', url: '/apps/storage/instances/backups' });
    expect(host.resolveResource({ type: 'storage.account', id: 'a/b c', view: 'access' })).toEqual({
      extensionId: 'storage',
      url: '/apps/storage/instances/a%2Fb%20c/access',
      view: 'access',
    });
    // The id comes back out of the URL as it went in.
    expect(host.resolve('/apps/storage/instances/a%2Fb%20c/access')).toMatchObject({ extensionId: 'storage', path: '/instances/a%2Fb%20c/access' });
    // A view the type does not have (any more) lands on the resource's main page.
    const main = { extensionId: 'storage', url: '/apps/storage/instances/backups' };
    expect(host.resolveResource({ type: 'storage.account', id: 'backups', view: 'nope' })).toEqual(main);
    expect(host.resolveResource({ type: 'storage.account', id: 'backups', view: 'constructor' })).toEqual(main);
    expect(host.resolveResource({ type: 'storage.container', id: 'backups', view: 'access' })).toEqual({ extensionId: 'storage', url: '/apps/storage/containers/backups' });
    expect(host.resolveLink('access', resourceLink('storage.account', 'backups', 'gone'))).toMatchObject({ kind: 'internal', url: main.url, path: '/instances/backups' });
    expect(host.resolveResource({ type: 'storage.queue', id: 'backups' })).toBeUndefined();
    expect(host.resolveResource({ type: 'storage.account', id: '' })).toBeUndefined();
    expect(host.resourceTypes()).toEqual([
      { type: 'storage.account', extensionId: 'storage', label: 'Storage account', views: ['access'] },
      { type: 'storage.container', extensionId: 'storage', views: [] },
    ]);
  });

  it('let any extension link to a resource without knowing its routes', () => {
    start();
    expect(host.resolveLink('access', resourceLink('storage.account', 'backups', 'access'))).toEqual({
      kind: 'internal',
      url: '/apps/storage/instances/backups/access',
      extensionId: 'storage',
      path: '/instances/backups/access',
    });
    // A type nobody has declared: its address, which nobody owns, so following it shows that it is missing.
    expect(host.resolveLink('access', 'resource:storage.queue/x')).toEqual({ kind: 'internal', url: '/resource/storage.queue/x' });
    expect(host.resolveLink('access', 'resource:nonsense')).toMatchObject({ kind: 'invalid' });
  });

  it('let an extension navigate to a resource, and say so when nobody owns the type', async () => {
    start();
    await host.load('access');
    await expect.poll(() => extensions.access).toBeDefined();
    const asked = events('navigate');
    await extensions.access!.navigate(resourceLink('storage.account', 'backups'));
    expect(asked.at(-1)).toMatchObject({ extensionId: 'access', target: { kind: 'internal', url: '/apps/storage/instances/backups', extensionId: 'storage' } });
    // Nobody owns the type: the portal is still asked, and is the one to say so.
    await extensions.access!.navigate(resourceLink('storage.queue', 'x'));
    expect(asked.at(-1)!.target).toEqual({ kind: 'internal', url: '/resource/storage.queue/x' });
    await expect(extensions.access!.navigate('resource:nonsense')).rejects.toThrow(/Cannot navigate/);
  });

  it('have an address that does not depend on who owns them', async () => {
    start();
    expect(host.resourceUrl({ type: 'storage.account', id: 'a/b c', view: 'access' })).toBe('/resource/storage.account/a%2Fb%20c/access');
    expect(host.resolve('/resource/storage.account/backups/access?tab=1#top')).toMatchObject({
      url: '/apps/storage/instances/backups/access?tab=1#top',
      extensionId: 'storage',
      path: '/instances/backups/access',
      query: { tab: '1' },
    });
    // Going there is going to the owner's page.
    const route = events('route');
    expect(await host.navigate('/resource/storage.account/backups')).toMatchObject({ url: '/apps/storage/instances/backups', extensionId: 'storage' });
    expect(route.at(-1)).toEqual({ url: '/apps/storage/instances/backups', extensionId: 'storage', path: '/instances/backups' });

    // One nobody owns is not found, and the outcome says which resource was meant.
    const missing = { type: 'storage.queue', id: 'jobs' };
    expect(await host.navigate('/resource/storage.queue/jobs')).toEqual({ url: '/resource/storage.queue/jobs', notFound: true, status: 'notFound', resource: missing });
    expect(route.at(-1)).toEqual({ url: '/resource/storage.queue/jobs', resource: missing });
    expect(host.location).toEqual({ url: '/resource/storage.queue/jobs', resource: missing });
    expect(await host.navigate('/resource/not a type')).toEqual({ url: '/resource/not%20a%20type', notFound: true, status: 'notFound' });
    await host.navigate('/resource/storage.queue/jobs');

    // When its owner arrives, the page the portal is on becomes that owner's.
    host.register({ id: 'queues', entry: 'https://queues.example.com/', resources: { 'storage.queue': { route: '/q/:id' } } });
    await expect.poll(() => host.location).toMatchObject({ url: '/queues/q/jobs', extensionId: 'queues' });
  });

  it('keep their address to themselves', () => {
    start();
    expect(() => host.register({ id: 'resource', entry: 'https://r.example.com/' })).toThrow(/keeps for resource addresses/);
    expect(() => host.register({ id: 'r', entry: 'https://r.example.com/', mount: '/resource/mine' })).toThrow(/keeps for resource addresses/);
    // Not even an extension mounted at the root answers for one.
    host.register({ id: 'home', entry: 'https://home.example.com/', mount: '/' });
    expect(host.resolve('/resource/storage.queue/jobs')).toBeUndefined();
    expect(host.resolve('/anything-else')).toMatchObject({ extensionId: 'home' });

    // A portal can move them, or do without.
    const moved = createHost({ surfaces: ['main'], heartbeat: false, resourcePath: '/r' });
    moved.register(storage);
    expect(moved.resourceUrl({ type: 'storage.account', id: 'x' })).toBe('/r/storage.account/x');
    expect(moved.resolve('/r/storage.account/x')).toMatchObject({ extensionId: 'storage' });
    moved.destroy();
    const off = createHost({ surfaces: ['main'], heartbeat: false, resourcePath: false });
    off.register({ id: 'resource', entry: 'https://r.example.com/' });
    expect(off.resourceUrl({ type: 'storage.account', id: 'x' })).toBeUndefined();
    expect(off.resolveLink('resource', 'resource:storage.queue/x')).toEqual({ kind: 'invalid', url: 'resource:storage.queue/x' });
    off.destroy();
    expect(() => createHost({ surfaces: ['main'], resourcePath: 'nope' })).toThrow(/resourcePath/);
  });

  it('come and go with the extension that declared them, and have one owner', () => {
    start();
    expect(() => host.register({ id: 'other', entry: 'https://other.example.com/', resources: { 'storage.account': { route: '/x/:id' } } })).toThrow(
      'Resource type "storage.account" is already declared by "storage"',
    );
    expect(host.list().map(({ manifest }) => manifest.id)).toEqual(['storage', 'access']);
    host.unregister('storage');
    expect(host.resolveResource({ type: 'storage.account', id: 'backups' })).toBeUndefined();
    expect(host.resourceTypes()).toEqual([]);
    host.register({ id: 'other', entry: 'https://other.example.com/', resources: { 'storage.account': { route: '/x/:id' } } });
    expect(host.resolveResource({ type: 'storage.account', id: 'backups' })).toEqual({ extensionId: 'other', url: '/other/x/backups' });
  });

  it('are checked when the manifest is registered', () => {
    start();
    const bad = (resources: unknown) => () => host.register({ id: 'bad', entry: 'https://bad.example.com/', resources: resources as never });
    expect(bad({ Storage: { route: '/x/:id' } })).toThrow(/lowercase words joined by dots/);
    expect(bad({ 'a.b': { route: '/x' } })).toThrow(/must contain ":id" once/);
    expect(bad({ 'a.b': { route: '/x/:id/:other' } })).toThrow(/must contain ":id" once/);
    expect(bad({ 'a.b': { route: '/x/:id/*' } })).toThrow(/must contain ":id" once/);
    expect(bad({ 'a.b': { route: 'x/:id' } })).toThrow(/must start with/);
    expect(bad({ 'a.b': { route: '/x/:id', views: { Bad: '/x/:id/y' } } })).toThrow(/one lowercase word/);
    expect(bad({ 'a.b': { route: '/x/:id', views: { keys: '/x/keys' } } })).toThrow(/must contain ":id" once/);
    expect(bad({ 'a.b': {} })).toThrow(/must be a route/);
  });
});
