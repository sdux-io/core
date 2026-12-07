import { afterEach, describe, expect, it } from 'vitest';
import { defineMethod } from '../src';
import { connect, type SduxExtension } from '../src/extension';
import { createHost, type ExtensionManifest, type HostEvents, type HostOptions, type SduxHost } from '../src/host';
import { createMemoryConnector } from '../src/testing';

type Boot = (ext: SduxExtension) => void;

const hosts: SduxHost[] = [];
afterEach(() => {
  for (const host of hosts.splice(0)) host.destroy();
});

const IDLE = 60;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function start(manifests: (Omit<ExtensionManifest, 'entry'> & { boot?: Boot })[], idle: HostOptions['idle'] = { afterMs: IDLE }) {
  const boots = new Map(manifests.map(({ id, boot }) => [id, boot]));
  const starts: string[] = [];
  const host = createHost({
    surfaces: ['main'],
    heartbeat: false,
    channels: { protocols: ['feed'], lingerMs: 10 },
    idle,
    connector: createMemoryConnector(async (transport, manifest) => {
      starts.push(manifest.id);
      const ext = await connect({ transport });
      boots.get(manifest.id)?.(ext);
    }),
  });
  hosts.push(host);
  for (const { boot: _boot, ...manifest } of manifests) host.register({ ...manifest, entry: `https://${manifest.id}.example.com/` });
  const statuses: string[] = [];
  host.on('status', ({ extensionId, status, reason }: HostEvents['status']) => statuses.push(`${extensionId}: ${status}${reason ? ` (${reason})` : ''}`));
  /** Resolves once the extension has been unloaded for being idle. */
  const idled = (id: string) =>
    new Promise<void>((resolve) => {
      const off = host.on('status', ({ extensionId, status, reason }) => {
        if (extensionId !== id || status !== 'unloaded' || reason !== 'idle') return;
        off();
        resolve();
      });
    });
  return { host, statuses, starts, idled };
}

describe('idle unload', () => {
  it('unloads an extension nobody is using and tells it why', async () => {
    const reasons: (string | undefined)[] = [];
    const { host, statuses, idled } = start([{ id: 'billing', boot: (ext) => ext.onShutdown((reason) => reasons.push(reason)) }]);
    const gone = idled('billing');
    await host.load('billing');
    const loaded = Date.now();
    await gone;
    expect(Date.now() - loaded).toBeGreaterThanOrEqual(IDLE - 5);
    await wait(20);
    expect(reasons).toEqual(['idle']);
    expect(statuses).toEqual(['billing: loading', 'billing: active', 'billing: unloaded (idle)']);
  });

  it('leaves extensions alone unless asked to', async () => {
    const { host } = start([{ id: 'billing' }], {});
    await host.load('billing');
    await wait(IDLE * 2);
    expect(host.status('billing')).toBe('active');
  });

  it('keeps the extension on the current route, and brings an idle one back when its route is visited', async () => {
    const boot: Boot = (ext) => {
      ext.route('/', () => void ext.render('main', { type: 'sdux.text', props: { text: ext.id } }));
    };
    const { host, starts, idled } = start([{ id: 'billing', boot }, { id: 'reports', boot }]);
    await host.navigate('/billing');
    await wait(IDLE * 2.5);
    expect(host.status('billing')).toBe('active');

    const gone = idled('billing');
    await host.navigate('/reports');
    await gone;
    expect(host.getTree('billing', 'main')).toBeUndefined();
    expect(host.status('reports')).toBe('active');

    await host.navigate('/billing');
    expect(host.status('billing')).toBe('active');
    expect(host.getTree('billing', 'main')).toMatchObject({ props: { text: 'billing' } });
    expect(starts).toEqual(['billing', 'reports', 'billing']);
  });

  it('lets a manifest set its own time, or opt out', async () => {
    const { host, idled } = start([{ id: 'quick', idleAfterMs: 20 }, { id: 'worker', idleAfterMs: false }, { id: 'usual' }], { afterMs: 5_000 });
    const gone = idled('quick');
    await Promise.all([host.load('quick'), host.load('worker'), host.load('usual')]);
    await gone;
    expect(host.status('worker')).toBe('active');
    expect(host.status('usual')).toBe('active');

    const alone = start([{ id: 'quick', idleAfterMs: 20 }, { id: 'usual' }], {});
    const goneToo = alone.idled('quick');
    await Promise.all([alone.host.load('quick'), alone.host.load('usual')]);
    await goneToo;
    expect(alone.host.status('usual')).toBe('active');
  });

  it('refuses a manifest with a time that makes no sense', () => {
    const { host } = start([]);
    expect(() => host.register({ id: 'billing', entry: 'https://billing.example.com/', idleAfterMs: 0 })).toThrow(/idleAfterMs/);
    expect(() => host.register({ id: 'billing', entry: 'https://billing.example.com/', idleAfterMs: Number.NaN })).toThrow(/idleAfterMs/);
  });

  it('asks the portal about use it cannot see, and counts a touch as use', async () => {
    let showing = true;
    const { host, idled } = start([{ id: 'panel' }, { id: 'poked' }], { afterMs: IDLE, keep: (id) => id === 'panel' && showing });
    await Promise.all([host.load('panel'), host.load('poked')]);
    await wait(IDLE * 0.7);
    host.touch('poked');
    await wait(IDLE * 0.7);
    expect(host.status('poked')).toBe('active'); // would have gone by now
    await idled('poked');
    expect(host.status('panel')).toBe('active');
    showing = false;
    await idled('panel');
  });

  it('keeps an extension while it has a request to answer, and one with a channel someone listens to', async () => {
    const slow = defineMethod({ name: 'billing.slow' });
    let finish!: () => void;
    let ref!: ReturnType<SduxExtension['channel']>['ref'];
    const { host, idled } = start([
      {
        id: 'billing',
        methods: [slow],
        boot: (ext) => {
          ext.expose(slow, () => new Promise<undefined>((resolve) => (finish = () => resolve(undefined))));
        },
      },
      { id: 'feed', boot: (ext) => void (ref = ext.channel({ name: 'ticks', protocol: 'feed' }).ref) },
    ]);
    await host.load('feed');
    await host.load('billing');
    await wait(5); // the boot functions run just after the handshake
    const stop = host.channel('feed', ref).subscribe(() => {});
    const call = host.call(slow);
    await wait(IDLE * 2.5);
    expect(host.status('billing')).toBe('active');
    expect(host.status('feed')).toBe('active');
    finish();
    await call;
    stop();
    await Promise.all([idled('billing'), idled('feed')]);
  });

  it('starts an idle extension again when another extension calls it, or the portal loads it', async () => {
    const ping = defineMethod({ name: 'billing.ping', result: { type: 'string' } });
    let reports!: SduxExtension;
    const { host, starts, idled } = start(
      [
        { id: 'billing', idleAfterMs: 20, methods: [ping], permits: { call: { ping: ['reports'] } }, boot: (ext) => void ext.expose(ping, () => 'pong') },
        { id: 'reports', requires: { call: ['billing.ping'] }, boot: (ext) => void (reports = ext) },
      ],
      { afterMs: 5_000 },
    );
    await host.load('reports');
    await host.load('billing');
    expect(await host.call(ping)).toBe('pong');
    await idled('billing');
    await expect(host.call(ping)).rejects.toMatchObject({ message: expect.stringContaining('not active') });
    await host.load('billing');
    expect(await host.call(ping)).toBe('pong');
    await idled('billing');
    expect(await reports.call(ping)).toBe('pong');
    expect(starts).toEqual(['reports', 'billing', 'billing', 'billing']);
  });
});
