import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, RpcPeer, findNode, type Json, type SduxNode, type Transport } from '../src';
import { connect, type SduxExtension } from '../src/extension';
import { ui } from './ui';
import { createHost, type HostEvents, type HostOptions, type SduxHost } from '../src/host';
import { createMemoryConnector } from '../src/testing';

type Boot = (ext: SduxExtension) => void | Promise<void>;

/** A host whose extensions are the given in-process boot functions. */
function setup(boots: Record<string, Boot>, options: Partial<HostOptions> = {}) {
  const extensions: Record<string, SduxExtension> = {};
  const booted = new Map<string, () => void>();
  const host = createHost({
    surfaces: ['main', 'panel'],
    components: ['sdux.tabs', 'sdux.tab', 'sdux.button'],
    heartbeat: false,
    connector: createMemoryConnector(async (transport, manifest) => {
      const ext = await connect({ transport });
      extensions[manifest.id] = ext;
      await boots[manifest.id]?.(ext);
      booted.get(manifest.id)?.();
    }),
    ...options,
  });
  for (const id of Object.keys(boots)) host.register({ id, script: `https://${id}.example.com/extension.js` });
  /** Load extensions and wait until their boot functions have finished too. */
  const load = (...ids: string[]) =>
    Promise.all(
      ids.map(async (id) => {
        const done = new Promise<void>((resolve) => booted.set(id, resolve));
        await host.load(id);
        await done;
      }),
    );
  return { host, extensions, load };
}

function next<K extends keyof HostEvents>(host: SduxHost, event: K): Promise<HostEvents[K]> {
  return new Promise((resolve) => {
    const off = host.on(event, (payload) => {
      off();
      resolve(payload);
    });
  });
}

const hosts: SduxHost[] = [];
const track = <T extends { host: SduxHost }>(value: T): T => (hosts.push(value.host), value);
afterEach(() => {
  for (const host of hosts.splice(0)) host.destroy();
  vi.useRealTimers();
});

describe('handshake and lifecycle', () => {
  it('assigns identity from the manifest and advertises capabilities', async () => {
    const { host, extensions, load } = track(
      setup({ billing: () => {} }, { metadata: (manifest) => ({ theme: 'dark', for: manifest.id }) }),
    );
    const statuses: string[] = [];
    host.on('status', ({ status }) => statuses.push(status));
    await load('billing');

    const ext = extensions.billing!;
    expect(ext.id).toBe('billing');
    expect(ext.host.surfaces).toEqual(['main', 'panel']);
    expect(ext.host.metadata).toEqual({ theme: 'dark', for: 'billing' });
    expect(ext.supports('sdux.tabs')).toBe(true);
    expect(ext.supports('acme.chart')).toBe(false);
    expect(statuses).toEqual(['loading', 'active']);
    expect(host.status('billing')).toBe('active');
  });

  it('loads once for concurrent callers', async () => {
    const boot = vi.fn();
    const { host, load } = track(setup({ billing: boot }));
    await Promise.all([load('billing'), host.load('billing'), host.load('billing')]);
    expect(boot).toHaveBeenCalledOnce();
  });

  it('fails the load when the extension never handshakes', async () => {
    const host = createHost({
      surfaces: ['main'],
      heartbeat: false,
      loadTimeoutMs: 20,
      connector: createMemoryConnector(() => {}),
    });
    hosts.push(host);
    host.register({ id: 'silent', script: 'https://silent.example.com/extension.js' });
    await expect(host.load('silent')).rejects.toThrow(/handshake/);
    expect(host.status('silent')).toBe('failed');
  });

  it('refuses everything before the handshake and incompatible versions', async () => {
    let raw!: Transport;
    const host = createHost({
      surfaces: ['main'],
      heartbeat: false,
      loadTimeoutMs: 100,
      connector: createMemoryConnector((transport) => void (raw = transport)),
    });
    hosts.push(host);
    host.register({ id: 'early', script: 'https://early.example.com/extension.js' });
    const loading = host.load('early');
    loading.catch(() => {});
    await vi.waitFor(() => expect(raw).toBeDefined());
    const peer = new RpcPeer(raw);
    await expect(peer.request('sdux.render', { surface: 'main', tree: { type: 'sdux.text' } })).rejects.toMatchObject({
      code: ErrorCode.Forbidden,
    });
    await expect(peer.request('sdux.handshake', { protocolVersion: '2.0' })).rejects.toMatchObject({
      code: ErrorCode.IncompatibleVersion,
    });
    await expect(peer.request('sdux.handshake', { protocolVersion: '1.7' })).resolves.toMatchObject({ extensionId: 'early' });
    await loading;
  });

  it('clears surfaces and notifies the extension on unload', async () => {
    const shutdown = vi.fn();
    const { host, load } = track(
      setup({
        billing: async (ext) => {
          ext.onShutdown(shutdown);
          await ext.render('main', ui.text({ text: 'hi' }));
        },
      }),
    );
    const rendered = next(host, 'render');
    await load('billing');
    await rendered;

    const disposed = next(host, 'dispose');
    host.unload('billing', 'user closed it');
    expect(await disposed).toEqual({ extensionId: 'billing', surface: 'main' });
    expect(host.getTree('billing', 'main')).toBeUndefined();
    expect(host.status('billing')).toBe('unloaded');
    await vi.waitFor(() => expect(shutdown).toHaveBeenCalledWith('user closed it'));
    // An action from the tree it had is not a reason to start it again.
    await expect(host.invoke('billing', { $action: 'billing.$1' })).rejects.toMatchObject({ code: ErrorCode.Unavailable });
    expect(host.status('billing')).toBe('unloaded');
  });

  it('unloads an extension that stops answering pings', async () => {
    vi.useFakeTimers();
    let raw!: Transport;
    const host = createHost({
      surfaces: ['main'],
      heartbeat: { intervalMs: 1_000, timeoutMs: 500, maxMissed: 2 },
      connector: createMemoryConnector((transport) => void (raw = transport)),
    });
    hosts.push(host);
    host.register({ id: 'hung', script: 'https://hung.example.com/extension.js' });
    const loading = host.load('hung');
    await vi.advanceTimersByTimeAsync(0);
    // Handshake by hand, then never answer anything again.
    const peer = new RpcPeer(raw, { handler: () => new Promise(() => {}) });
    await peer.request('sdux.handshake', { protocolVersion: '1.0' });
    await loading;

    const status = next(host, 'status');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await status).toEqual({ extensionId: 'hung', status: 'failed', reason: 'unresponsive' });
  });
});

describe('rendering', () => {
  const tabs = (ext: SduxExtension, onSelect: (event: { tab: string }) => void): SduxNode =>
    ui.tabs({ id: 'tabs', active: 'a', onSelect: ext.action(onSelect) }, [
      ui.tab({ id: 'a', label: 'A' }, [ui.text({ text: 'first' })]),
      ui.tab({ id: 'b', label: 'B' }),
    ]);

  it('round-trips render -> action -> update', async () => {
    const selected: string[] = [];
    const { host, load } = track(
      setup({
        billing: async (ext) => {
          await ext.render(
            'main',
            tabs(ext, async ({ tab }) => {
              selected.push(tab);
              await ext.update('main', 'tabs', { active: tab });
            }),
          );
        },
      }),
    );
    const first = next(host, 'render');
    await load('billing');
    const { tree, surface, extensionId } = await first;
    expect([extensionId, surface, tree.type]).toEqual(['billing', 'main', 'sdux.tabs']);

    // The portal's tab component fires the action from its click handler.
    const second = next(host, 'render');
    await host.invoke('billing', tree.props!.onSelect as never, { tab: 'b' });
    const update = await second;
    expect(selected).toEqual(['b']);
    expect(update.updatedId).toBe('tabs');
    expect(update.tree.props!.active).toBe('b');
    expect(update.tree).not.toBe(tree);
    expect(tree.props!.active).toBe('a'); // previous tree is not mutated
    expect(host.getTree('billing', 'main')).toBe(update.tree);
  });

  it('passes action params and event to named handlers and returns their result', async () => {
    const { host, extensions, load } = track(
      setup({
        billing: (ext) => {
          ext.expose('open', (params) => ({ got: params ?? null }));
        },
      }),
    );
    await load('billing');
    const action = extensions.billing!.actionFor('open', { invoice: 7 });
    expect(action).toEqual({ $action: 'billing.open', params: { invoice: 7 } });
    await expect(host.invoke('billing', action, { shift: true })).resolves.toEqual({
      got: { params: { invoice: 7 }, event: { shift: true }, context: {} },
    });
  });

  it('reuses one action per handler function', async () => {
    const { extensions, load } = track(setup({ billing: () => {} }));
    await load('billing');
    const ext = extensions.billing!;
    const handler = () => {};
    expect(ext.action(handler, { row: 1 }).$action).toBe(ext.action(handler, { row: 2 }).$action);
    expect(ext.action(() => {}).$action).not.toBe(ext.action(handler).$action);
  });

  it('rejects invalid trees, unknown surfaces and unknown nodes', async () => {
    const { host, extensions, load } = track(setup({ billing: () => {} }));
    const violations: string[] = [];
    host.on('violation', ({ method, error }) => violations.push(`${method}:${error.code}`));
    await load('billing');
    const ext = extensions.billing!;

    await expect(ext.render('main', { type: 'sdux.link', props: { href: 'javascript:alert(1)' } })).rejects.toMatchObject({
      code: ErrorCode.InvalidTree,
    });
    await expect(ext.render('nowhere', ui.text({ text: 'x' }))).rejects.toMatchObject({ code: ErrorCode.UnknownSurface });
    await expect(ext.update('main', 'ghost', { a: 1 })).rejects.toMatchObject({ code: ErrorCode.InvalidParams });
    expect(host.getTree('billing', 'main')).toBeUndefined();
    expect(violations).toEqual([
      `sdux.render:${ErrorCode.InvalidTree}`,
      `sdux.render:${ErrorCode.UnknownSurface}`,
      `sdux.update:${ErrorCode.InvalidParams}`,
    ]);
  });

  it('merges context down the tree and returns it with actions', async () => {
    const seen: unknown[] = [];
    const record = (event: unknown, params: unknown, context: unknown) => void seen.push({ event, params, context });
    const { host, load } = track(
      setup({
        billing: async (ext) => {
          const onClick = ext.action(record, 'p');
          await ext.render(
            'main',
            ui.stack({ context: { account: 'a1', region: 'eu' } }, [
              ui.card({ id: 'inv', context: { invoice: 7, region: 'us' } }, [
                ui.button({ id: 'pay', label: 'Pay', onClick }),
                ui.table({ id: 'lines', columns: [], rows: [{ open: onClick }] }),
              ]),
              ui.button({ id: 'outer', label: 'New', onClick }),
              ui.form({ id: 'f', context: { step: 2 }, onSubmit: onClick }),
            ]),
          );
          ext.expose('rescope', () => ext.setContext('main', 'inv', { invoice: 8 }));
        },
      }),
    );
    const rendered = next(host, 'render');
    await load('billing');
    const { tree } = await rendered;
    const action = (id: string, prop: string) => findNode(tree, id)!.props![prop] as never;

    await host.invoke('billing', action('pay', 'onClick'), null);
    await host.invoke('billing', action('outer', 'onClick'), null);
    await host.invoke('billing', action('f', 'onSubmit'), { values: {} });
    await host.invoke('billing', (findNode(tree, 'lines')!.props!.rows as never[])[0]!['open'], null);
    expect(seen).toEqual([
      { event: null, params: 'p', context: { account: 'a1', region: 'us', invoice: 7 } },
      { event: null, params: 'p', context: { account: 'a1', region: 'eu' } },
      { event: { values: {} }, params: 'p', context: { account: 'a1', region: 'eu', step: 2 } },
      { event: null, params: 'p', context: { account: 'a1', region: 'us', invoice: 7 } },
    ]);

    // Replacing a node's context re-resolves everything beneath it.
    const updated = next(host, 'render');
    await host.call('billing', 'rescope');
    const fresh = (await updated).tree;
    await host.invoke('billing', findNode(fresh, 'pay')!.props!.onClick as never, null);
    expect(seen.at(-1)).toEqual({ event: null, params: 'p', context: { account: 'a1', region: 'eu', invoice: 8 } });
  });

  it('does not let an extension forge context on an action', async () => {
    const { extensions, load } = track(setup({ billing: () => {} }));
    await load('billing');
    const forged = { $action: 'billing.x', context: { admin: true } };
    await expect(
      extensions.billing!.render('main', { type: 'sdux.button', props: { onClick: forged } }),
    ).rejects.toMatchObject({ code: ErrorCode.InvalidTree });
    await expect(
      extensions.billing!.render('main', { type: 'sdux.button', context: 'nope' as never }),
    ).rejects.toMatchObject({ code: ErrorCode.InvalidTree });
  });

  it('limits an extension to the surfaces in its manifest', async () => {
    const { host, extensions, load } = track(setup({}));
    host.register({ id: 'side', script: 'https://side.example.com/extension.js', surfaces: ['panel'] });
    await load('side');
    const ext = extensions.side!;
    expect(ext.host.surfaces).toEqual(['panel']);
    await expect(ext.render('main', ui.text({ text: 'x' }))).rejects.toMatchObject({ code: ErrorCode.UnknownSurface });
    await expect(ext.render('panel', ui.text({ text: 'x' }))).resolves.toBeUndefined();
    await ext.dispose('panel');
    expect(host.getTree('side', 'panel')).toBeUndefined();
  });

  it('emits navigate and notify', async () => {
    const { host, extensions, load } = track(setup({ billing: () => {} }));
    await load('billing');
    const navigated = next(host, 'navigate');
    const notified = next(host, 'notify');
    await extensions.billing!.navigate('invoices/7', { state: { from: 'list' } });
    await extensions.billing!.notify('Saved', { level: 'success' });
    expect(await navigated).toEqual({
      extensionId: 'billing',
      to: 'invoices/7',
      target: { kind: 'internal', url: '/billing/invoices/7', extensionId: 'billing', path: '/invoices/7' },
      replace: false,
      state: { from: 'list' },
    });
    expect(await notified).toEqual({ extensionId: 'billing', message: 'Saved', level: 'success' });
  });
});

describe('isolation between extensions', () => {
  it('will not invoke an action in another extension’s namespace', async () => {
    const { host, load } = track(setup({ billing: () => {}, other: () => {} }));
    await load('billing', 'other');
    await expect(host.invoke('billing', { $action: 'other.secret' })).rejects.toMatchObject({ code: ErrorCode.Forbidden });
  });

  it('brokers cross-extension calls only when the manifest permits them', async () => {
    const { host, extensions, load } = track(
      setup({
        billing: (ext) => {
          ext.expose('total', (params) => ({ total: 42, asked: params ?? null }));
          ext.expose('refund', () => 'refunded');
        },
        nosy: () => {},
      }),
    );
    // billing says who may call what; reports says what it needs.
    host.unregister('billing');
    host.register({
      id: 'billing',
      script: 'https://billing.example.com/extension.js',
      permits: { call: { total: ['reports'], refund: ['reports'] } },
    });
    host.register({
      id: 'reports',
      script: 'https://reports.example.com/extension.js',
      requires: { call: ['billing.total', 'billing.audit'] },
    });
    await load('nosy', 'reports');

    // `billing` is loaded on demand by the first permitted call.
    expect(host.status('billing')).toBe('registered');
    await expect(extensions.reports!.call('billing.total', { year: 2026 })).resolves.toEqual({
      total: 42,
      asked: { year: 2026 },
    });
    expect(host.status('billing')).toBe('active');
    // Each side has to agree: requiring is not enough, and neither is being permitted.
    await expect(extensions.reports!.call('billing.refund')).rejects.toMatchObject({
      code: ErrorCode.Forbidden,
      message: '"reports" does not require "billing.refund"',
    });
    await expect(extensions.reports!.call('billing.audit')).rejects.toMatchObject({
      code: ErrorCode.Forbidden,
      message: '"billing" does not permit "reports" to call "audit"',
    });
    await expect(extensions.nosy!.call('billing.total')).rejects.toMatchObject({ code: ErrorCode.Forbidden });
    await expect(extensions.nosy!.call('nosy.self')).rejects.toMatchObject({ code: ErrorCode.MethodNotFound });
  });

  it('tells portal methods who is calling, from the channel not the payload', async () => {
    const { host, extensions, load } = track(setup({ billing: () => {}, other: () => {} }));
    host.expose('portal.whoAmI', (params, { extensionId }) => ({ extensionId, claimed: params ?? null }));
    await load('billing', 'other');
    await expect(extensions.other!.call('portal.whoAmI', { extensionId: 'billing' })).resolves.toEqual({
      extensionId: 'other',
      claimed: { extensionId: 'billing' },
    });
    expect(() => host.expose('billing.fake', () => null)).toThrow(/not available/);
    expect(() => host.expose('sdux.render', () => null)).toThrow(/not available/);
    expect(() => host.register({ id: 'portal', script: 'https://x.example.com/extension.js' })).toThrow(/reserved/);
  });

  it('rate-limits a flooding extension without affecting others', async () => {
    const { extensions, load } = track(
      setup({ flood: () => {}, calm: () => {} }, { rateLimit: { perSecond: 1, burst: 5 } }),
    );
    await load('flood', 'calm');
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () => extensions.flood!.notify('spam')),
    );
    const limited = results.filter((r) => r.status === 'rejected' && (r.reason as { code: number }).code === ErrorCode.RateLimited);
    expect(limited.length).toBeGreaterThanOrEqual(15);
    await expect(extensions.calm!.notify('hello')).resolves.toBeUndefined();
  });
});

describe('registry', () => {
  it('validates manifests', () => {
    const host = createHost({ surfaces: ['main'], connector: createMemoryConnector(() => {}) });
    hosts.push(host);
    const script = 'https://a.example.com/extension.js';
    expect(() => host.register({ id: 'Bad Id', script })).toThrow(/Invalid extension id/);
    expect(() => host.register({ id: 'sdux', script })).toThrow(/reserved/);
    expect(() => host.register({ id: 'a', script: 'javascript:alert(1)' })).toThrow(/http/);
    host.register({ id: 'a', script });
    expect(() => host.register({ id: 'a', script })).toThrow(/already registered/);
    expect(host.list().map((e) => [e.manifest.id, e.status])).toEqual([['a', 'registered']]);
    host.unregister('a');
    expect(host.list()).toEqual([]);
  });
});

// Type-level check: results are plain JSON.
const _json: Json = { ok: true };
void _json;
