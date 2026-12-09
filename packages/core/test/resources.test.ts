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
    script: 'https://storage.example.com/extension.js',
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
    host.register({ id: 'access', script: 'https://access.example.com/extension.js' });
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
    // A type nobody has declared: following it shows that it is missing.
    expect(host.resolveLink('access', 'resource:storage.queue/x')).toEqual({ kind: 'missing', url: 'resource:storage.queue/x', resource: { type: 'storage.queue', id: 'x' } });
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
    expect(asked.at(-1)!.target).toMatchObject({ kind: 'missing', url: 'resource:storage.queue/x' });
    await expect(extensions.access!.navigate('resource:nonsense')).rejects.toThrow(/Cannot navigate/);
  });

  it('can be navigated to by link, and one nobody manages is a place nobody owns', async () => {
    start();
    const route = events('route');
    const asked = events('navigate');
    expect(await host.navigate(resourceLink('storage.account', 'backups'))).toMatchObject({ url: '/apps/storage/instances/backups', extensionId: 'storage' });

    // Not found, and the outcome says which resource was meant. The host stays at the link, as it would at a URL nobody owns.
    const missing = { type: 'storage.queue', id: 'jobs' };
    const link = 'resource:storage.queue/jobs';
    expect(await host.navigate(link)).toEqual({ url: link, notFound: true, status: 'notFound', resource: missing });
    expect(route.at(-1)).toEqual({ url: link, resource: missing });
    expect(host.location).toEqual({ url: link, resource: missing });
    // A URL nobody owns is the same thing, without a resource to name.
    expect(await host.navigate('/nowhere/at/all')).toEqual({ url: '/nowhere/at/all', notFound: true, status: 'notFound' });

    // When its owner arrives while the portal is showing that it is missing, the portal is asked to go to it.
    await host.navigate(link);
    host.register({ id: 'queues', script: 'https://queues.example.com/extension.js', resources: { 'storage.queue': { route: '/q/:id' } } });
    expect(asked.at(-1)).toEqual({
      extensionId: 'queues',
      to: link,
      target: { kind: 'internal', url: '/queues/q/jobs', extensionId: 'queues', path: '/q/jobs' },
      replace: true,
    });
  });

  it('come and go with the extension that declared them, and have one owner', () => {
    start();
    expect(() => host.register({ id: 'other', script: 'https://other.example.com/extension.js', resources: { 'storage.account': { route: '/x/:id' } } })).toThrow(
      'Resource type "storage.account" is already declared by "storage"',
    );
    expect(host.list().map(({ manifest }) => manifest.id)).toEqual(['storage', 'access']);
    host.unregister('storage');
    expect(host.resolveResource({ type: 'storage.account', id: 'backups' })).toBeUndefined();
    expect(host.resourceTypes()).toEqual([]);
    host.register({ id: 'other', script: 'https://other.example.com/extension.js', resources: { 'storage.account': { route: '/x/:id' } } });
    expect(host.resolveResource({ type: 'storage.account', id: 'backups' })).toEqual({ extensionId: 'other', url: '/other/x/backups' });
  });

  it('are checked when the manifest is registered', () => {
    start();
    const bad = (resources: unknown) => () => host.register({ id: 'bad', script: 'https://bad.example.com/extension.js', resources: resources as never });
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
