import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineMethod, extensionLink, parseExtensionLink, RpcError, validateTree } from '../src';
import { connect, type SduxExtension } from '../src/extension';
import { applyRegistry, createHost, parseRegistry, type HostEvents, type SduxHost } from '../src/host';
import { createMemoryConnector } from '../src/testing';

describe('extension links', () => {
  it('are written and read back, whatever the values hold', () => {
    expect(extensionLink({ extension: 'ticketing', type: 'ticket.new' })).toBe('extension:ticketing/ticket.new');
    const link = extensionLink({ extension: 'ticketing', type: 'ticket', params: { id: 'a/b c&d=?#', page: 2, open: true, gone: undefined, none: null } });
    expect(link).toBe('extension:ticketing/ticket?id=a%2Fb+c%26d%3D%3F%23&page=2&open=true');
    expect(parseExtensionLink(` ${link} `)).toEqual({ extension: 'ticketing', type: 'ticket', params: { id: 'a/b c&d=?#', page: '2', open: 'true' } });
    expect(() => extensionLink({ extension: 'Ticketing', type: 'ticket' })).toThrow(/not an extension id/);
    expect(() => extensionLink({ extension: 'ticketing', type: 'a b' })).toThrow(/not a link name/);
  });

  it('are refused when malformed', () => {
    for (const link of ['extension:', 'extension:ticketing', 'extension:ticketing/', 'extension:Ticketing/x', 'extension:a/b/c', 'extension:a/B?id=1', '/ticketing/x']) {
      expect(parseExtensionLink(link), link).toBeUndefined();
    }
  });

  it('are allowed in a tree wherever a link is', () => {
    expect(() => validateTree({ type: 'sdux.link', props: { text: 'x', href: extensionLink({ extension: 'a', type: 'b' }) } }, { extensionId: 'wiki' })).not.toThrow();
  });
});

describe('links between extensions', () => {
  let host: SduxHost;
  let running: Record<string, SduxExtension> = {};
  let starts: string[] = [];
  let code: Record<string, (ext: SduxExtension) => void> = {};
  const script = 'https://x.example.com/extension.js';
  const ticketing = { id: 'ticketing', script, mount: '/apps/tickets' };
  const ticket = (params: Record<string, string>, type = 'ticket') => ({ extension: 'ticketing', type, params });

  function start(...ids: string[]) {
    running = {};
    starts = [];
    code = {
      ticketing(ext) {
        ext.route('/', () => undefined, { link: 'list' });
        ext.route('/projects/:project/tickets/:id', ({ params, query }) => ({ title: `${params.project} ${params.id} ${query.tab ?? ''}` }), { link: 'ticket' });
        ext.route('/new', () => undefined, { link: 'ticket.new' });
      },
    };
    host = createHost({
      surfaces: ['main'],
      heartbeat: false,
      connector: createMemoryConnector(async (transport, { id }) => {
        starts.push(id);
        const ext = (running[id] = await connect({ transport }));
        code[id]?.(ext);
      }),
    });
    for (const id of ids) host.register(id === 'ticketing' ? ticketing : { id, script });
  }
  const load = async (id: string) => {
    await host.load(id);
    await expect.poll(() => running[id]).toBeDefined();
    return running[id]!;
  };
  const events = <K extends keyof HostEvents>(event: K) => {
    const list: HostEvents[K][] = [];
    host.on(event, (payload) => list.push(payload));
    return list;
  };
  afterEach(() => host.destroy());

  it('are pending until the extension has been asked, which starts it once', async () => {
    start('ticketing', 'wiki');
    const link = extensionLink(ticket({ project: 'web', id: 'T 1/2', tab: 'comments' }));
    const known = events('links');
    expect(host.resolveLink('wiki', link)).toMatchObject({ kind: 'pending', url: link });
    expect(starts).toEqual([]);

    const internal = { kind: 'internal', url: '/apps/tickets/projects/web/tickets/T%201%2F2?tab=comments', extensionId: 'ticketing', path: '/projects/web/tickets/T%201%2F2' };
    expect(await Promise.all([host.findLink(link), host.findLink(ticket({ project: 'web', id: 'T 1/2', tab: 'comments' }))])).toEqual([internal, internal]);
    expect(starts).toEqual(['ticketing']);
    expect(known).toEqual([{ extensionId: 'ticketing' }]);
    expect(host.resolveLink('wiki', link)).toEqual(internal);
    expect(host.resolveExtensionLink({ extension: 'ticketing', type: 'list' })).toMatchObject({ url: '/apps/tickets' });
    expect(host.resolveExtensionLink({ extension: 'ticketing', type: 'list', params: { page: 2 } })).toMatchObject({ url: '/apps/tickets?page=2' });
    expect(host.resolveExtensionLink({ extension: 'ticketing', type: 'ticket.new' })).toMatchObject({ url: '/apps/tickets/new' });

    // Values arrive in the handler as any route's do.
    expect(await host.navigate(link)).toMatchObject({ title: 'web T 1/2 comments', extensionId: 'ticketing' });

    // What it said is remembered when it stops.
    host.unload('ticketing');
    expect(host.resolveLink('wiki', link)).toEqual(internal);
  });

  it('say why there is no page', async () => {
    start('ticketing', 'wiki');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await host.findLink({ extension: 'crm', type: 'customer' })).toMatchObject({ kind: 'missing', reason: 'extension' });
    expect(await host.findLink({ extension: 'ticketing', type: 'nope' })).toMatchObject({ kind: 'missing', reason: 'type' });
    expect(await host.findLink({ extension: 'ticketing', type: 'constructor' })).toMatchObject({ kind: 'missing', reason: 'type' });
    // Absent, empty, or something a URL would read as a direction.
    for (const params of [{ project: 'web' }, { project: 'web', id: '' }, { project: '..', id: '1' }, { project: 'web', id: '.' }]) {
      expect(host.resolveExtensionLink({ extension: 'ticketing', type: 'ticket', params })).toMatchObject({ kind: 'missing', reason: 'params' });
    }
    expect(warn.mock.calls.map(([text]) => /"(id|project)" \(/.exec(text as string)?.[1])).toEqual(['id', 'project']);
    warn.mockRestore();
    expect(await host.findLink('extension:nonsense')).toMatchObject({ kind: 'invalid' });
  });

  it('let an extension ask, and never throw for one that is not there', async () => {
    start('ticketing', 'wiki');
    const wiki = await load('wiki');
    const other = wiki.extension('ticketing');
    expect(await other.exists()).toBe(true);
    expect(starts).toEqual(['wiki']);
    expect(await Promise.all([other.supports.link('ticket'), other.supports.link('nope')])).toEqual([true, false]);
    expect(starts).toEqual(['wiki', 'ticketing']);
    expect(other.link('ticket', { id: 7 })).toBe('extension:ticketing/ticket?id=7');

    const absent = wiki.extension('crm');
    expect([await absent.exists(), await absent.supports.link('customer')]).toEqual([false, false]);
  });

  it('let an extension ask what the manifests allow it, starting nothing', async () => {
    start();
    const total = defineMethod({ name: 'ticketing.total', version: 2, params: { type: 'object' } });
    const offer = { ...ticketing, methods: [total], permits: { call: { total: ['wiki'], close: ['other'] }, embed: { '/tickets/:id/card': ['wiki'] } } };
    host.register({ id: 'wiki', script, requires: { call: ['ticketing.*'], embed: ['ticketing:/tickets/:id/card'] } });
    host.register({ id: 'other', script });
    const wiki = await load('wiki');
    const { supports, onChange } = wiki.extension('ticketing');
    const ask = () => Promise.all([supports.method('total'), supports.method(total), supports.method('total', 3), supports.method('close'), supports.method('constructor'), supports.partial('/tickets/42/card?x=1'), supports.partial('/tickets')]);
    expect(await ask()).toEqual([false, false, false, false, false, false, false]);
    let changes = 0;
    onChange(() => changes++);
    await wiki.extension('ticketing').exists();
    host.register(offer);
    await expect.poll(() => changes).toBe(1);
    expect(await ask()).toEqual([true, true, false, false, false, true, false]);
    // Permitted on one side only.
    const other = (await load('other')).extension('ticketing');
    expect([await other.supports.method('close'), await other.supports.partial('/tickets/1/card')]).toEqual([false, false]);
    expect(starts).toEqual(['wiki', 'other']);
    await expect(supports.partial('tickets')).rejects.toThrow(/starts with/);
    await expect(wiki.extension('crm').supports.method(total)).rejects.toThrow(/not a method of "crm"/);
  });

  it('say when to ask again, once per change', async () => {
    start('wiki');
    const wiki = await load('wiki');
    const other = wiki.extension('ticketing');
    const heard: boolean[] = [];
    let calls = 0;
    const stop = other.onChange(async () => {
      calls++;
      heard.push(await other.supports.link('ticket'));
    });
    expect(await other.exists()).toBe(false);
    host.register(ticketing);
    await expect.poll(() => heard).toEqual([true]);
    // Replaced in one go, as a registry does: one change, not two.
    applyRegistry(host, [{ id: 'wiki', script }, { ...ticketing, version: '2' }]);
    await expect.poll(() => heard).toEqual([true, true]);
    host.unregister('ticketing');
    await expect.poll(() => heard).toEqual([true, true, false]);
    stop();
    host.register(ticketing);
    await other.exists();
    expect(calls).toBe(3);
  });

  it('follow an extension that registers one late, or comes back as another build', async () => {
    start('ticketing', 'wiki');
    const wiki = await load('wiki');
    const other = wiki.extension('ticketing');
    let calls = 0;
    other.onChange(() => calls++);
    expect(await other.supports.link('board')).toBe(false);
    running.ticketing!.route('/boards/:id', () => undefined, { link: 'board' });
    await expect.poll(() => calls).toBe(1);
    expect(await other.supports.link('board')).toBe(true);

    code.ticketing = (ext) => ext.route('/t/:id', () => undefined, { link: 'ticket' });
    host.unload('ticketing');
    await host.load('ticketing');
    await expect.poll(() => calls).toBe(2);
    expect(host.resolveExtensionLink(ticket({ id: '1' }))).toMatchObject({ kind: 'internal', url: '/apps/tickets/t/1' });
  });

  it('are false for an extension that will not start, until it does', async () => {
    let broken = true;
    running = {};
    host = createHost({
      surfaces: ['main'],
      heartbeat: false,
      connector: createMemoryConnector(async (transport, { id }) => {
        if (id === 'ticketing' && broken) return;
        const ext = (running[id] = await connect({ transport }));
        if (id === 'ticketing') ext.route('/t/:id', () => undefined, { link: 'ticket' });
      }),
      loadTimeoutMs: 30,
    });
    host.register(ticketing);
    host.register({ id: 'wiki', script });
    const other = (await load('wiki')).extension('ticketing');
    let calls = 0;
    other.onChange(() => calls++);
    expect(await other.supports.link('ticket')).toBe(false);
    const link = extensionLink(ticket({ id: '1' }));
    expect(host.resolveLink('wiki', link)).toMatchObject({ kind: 'missing', reason: 'failed' });
    expect(await host.navigate(link)).toMatchObject({ status: 'error', notFound: false, link: { type: 'ticket' }, error: expect.stringMatching(/handshake/) });
    expect(calls).toBe(0);
    broken = false;
    expect(await other.supports.link('ticket')).toBe(true);
    await expect.poll(() => calls).toBe(1);
  });

  it('let an extension navigate to another, unless the user has moved on', async () => {
    start('ticketing', 'wiki', 'other');
    const wiki = await load('wiki');
    const asked = events('navigate');
    await wiki.navigate(wiki.extension('ticketing').link('ticket', { project: 'web', id: 1 }));
    expect(asked).toMatchObject([{ extensionId: 'wiki', target: { kind: 'internal', url: '/apps/tickets/projects/web/tickets/1' } }]);
    await wiki.navigate('extension:crm/customer?id=1');
    expect(asked.at(-1)!.target).toMatchObject({ kind: 'missing', reason: 'extension' });
    await expect(wiki.navigate('extension:nonsense')).rejects.toThrow(/Cannot navigate/);

    host.unregister('ticketing');
    host.register(ticketing); // has to be asked afresh
    const before = asked.length;
    const going = wiki.navigate('extension:ticketing/list');
    await expect.poll(() => starts.filter((id) => id === 'ticketing').length).toBe(2);
    void host.navigate('/other');
    await going;
    expect(asked.length).toBe(before);
  });

  it('end not found when the extension is not there, and go on once it arrives', async () => {
    start('wiki');
    const link = 'extension:ticketing/ticket?project=web&id=1';
    const wanted = { extension: 'ticketing', type: 'ticket', params: { project: 'web', id: '1' } };
    const asked = events('navigate');
    expect(await host.navigate(link)).toEqual({ url: link, notFound: true, status: 'notFound', link: wanted });
    expect(host.location).toEqual({ url: link, link: wanted });
    host.register(ticketing);
    await expect.poll(() => asked).toMatchObject([{ extensionId: 'ticketing', to: link, replace: true, target: { kind: 'internal', url: '/apps/tickets/projects/web/tickets/1' } }]);
  });

  it('work in breadcrumbs: the page is reported at once, and again when the link is known', async () => {
    start('ticketing', 'wiki');
    code.wiki = (ext) => ext.route('/', () => ({ title: 'Page', breadcrumbs: [{ label: 'Tickets', href: ext.extension('ticketing').link('list') }] }));
    const routed = events('routed');
    expect(await host.navigate('/wiki')).toMatchObject({ breadcrumbs: [{ label: 'Tickets' }] });
    await expect.poll(() => routed.length).toBe(2);
    expect(routed[1]).toMatchObject({ title: 'Page', breadcrumbs: [{ label: 'Tickets', url: '/apps/tickets' }] });
  });

  it('do not trust what an extension says its links are', async () => {
    start('ticketing', 'wiki');
    vi.spyOn(host as never as { send: () => Promise<unknown> }, 'send').mockResolvedValue({ links: { ok: '/ok/:id', Bad: '/x', rest: '/x/*', rel: 'x', num: 4, param: '/:-' } });
    expect(await host.findLink({ extension: 'ticketing', type: 'ok', params: { id: '1' } })).toMatchObject({ kind: 'internal' });
    for (const type of ['rest', 'rel', 'num', 'param']) expect(host.resolveExtensionLink({ extension: 'ticketing', type })).toMatchObject({ reason: 'type' });
  });

  it('treat an extension built before links had names as having none, and an older portal as knowing nothing', async () => {
    start('ticketing', 'wiki');
    const wiki = await load('wiki');
    const h = host as never as { send: unknown; route: unknown };
    h.send = () => Promise.reject(new RpcError(-32601, 'Unknown method'));
    expect(await wiki.extension('ticketing').supports.link('ticket')).toBe(false);
    expect(host.resolveExtensionLink({ extension: 'ticketing', type: 'ticket' })).toMatchObject({ reason: 'type' });
    h.route = () => Promise.reject(new RpcError(-32601, 'Unknown method'));
    expect(await wiki.extension('ticketing').exists()).toBe(false);
  });

  it('are checked as they are registered', async () => {
    start('wiki');
    const wiki = await load('wiki');
    const show = () => undefined;
    wiki.route('/a/:id', show, { link: 'a' });
    wiki.route('/a/:id', show, { link: 'a' });
    expect(() => wiki.route('/b/:id', show, { link: 'a' })).toThrow(/already names/);
    expect(() => wiki.route('/b/*', show, { link: 'b' })).toThrow(/ends in "\*"/);
    expect(() => wiki.route('/b', show, { link: 'B' })).toThrow(/not a link name/);
  });

  it('took the place of `resources`, which a manifest may no longer have', () => {
    start();
    const old = { id: 'old', script, resources: { 'a.b': { route: '/x/:id' } } };
    expect(() => host.register(old as never)).toThrow(/"resources" is no longer part of a manifest/);
    expect(parseRegistry({ sdux: 'registry', v: 1, extensions: [old] }).problems).toMatchObject([{ id: 'old', message: /no longer part/ }].map((p) => ({ ...p, message: expect.stringMatching(p.message) })));
  });
});
