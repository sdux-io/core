import { afterEach, describe, expect, it } from 'vitest';
import { ErrorCode } from '../src';
import { Router, connect, type RouteParams, type SduxExtension } from '../src/extension';
import { createHost, type HostEvents, type SduxHost } from '../src/host';
import { createMemoryConnector } from '../src/testing';

describe('Router', () => {
  const seen: string[] = [];
  const router = new Router();
  // Registered least specific first, to show order does not matter.
  router.add('/files/*', ({ params }) => void seen.push(`files:${params['*' as never]}`));
  router.add('/invoices/:id', ({ params }) => void seen.push(`invoice:${(params as { id: string }).id}`));
  router.add('/invoices/new', () => void seen.push('new'));
  router.add('/invoices/:id/lines/:line', ({ params }) => {
    const { id, line } = params as { id: string; line: string };
    seen.push(`line:${id}/${line}`);
    return { title: `Line ${line}` };
  });
  router.add('/', ({ query }) => void seen.push(`home:${query.tab ?? ''}`));

  const go = (path: string, query = {}) => router.dispatch(path, query, null);

  it('extracts and decodes parameters, preferring the most specific pattern', async () => {
    seen.length = 0;
    expect(await go('/invoices/7')).toEqual({});
    expect(await go('/invoices/new')).toEqual({});
    expect(await go('/invoices/a%20b/')).toEqual({});
    expect(await go('/invoices/7/lines/3')).toEqual({ title: 'Line 3' });
    expect(await go('/files/a/b/c.txt')).toEqual({});
    expect(await go('/files')).toEqual({});
    expect(await go('/', { tab: 'x' })).toEqual({});
    expect(seen).toEqual(['invoice:7', 'new', 'invoice:a b', 'line:7/3', 'files:a/b/c.txt', 'files:', 'home:x']);
  });

  it('reports unmatched and malformed paths as not found, unless there is a fallback', async () => {
    expect(await go('/nope')).toEqual({ notFound: true });
    expect(await go('/invoices/7/extra')).toEqual({ notFound: true });
    expect(await go('/invoices/%E0%A4%A')).toEqual({ notFound: true });
    expect(await new Router().dispatch('/anything', {}, null)).toEqual({}); // routes nothing: not an error

    const withFallback = new Router();
    withFallback.setFallback(({ path }) => ({ title: `fallback ${path}` }));
    expect(await withFallback.dispatch('/x', {}, null)).toEqual({ title: 'fallback /x' });
  });

  it('rejects bad patterns and infers parameter types', () => {
    expect(() => router.add('invoices', () => {})).toThrow(/start with/);
    expect(() => router.add('/a/*/b', () => {})).toThrow(/last segment/);
    expect(() => router.add('/a/:1bad', () => {})).toThrow(/Invalid parameter/);
    const typed: RouteParams<'/invoices/:id/lines/:line/*'> = { id: '1', line: '2', '*': 'rest' };
    // @ts-expect-error `nope` is not a parameter of this pattern
    typed.nope;
  });
});

describe('host routing', () => {
  let host: SduxHost;
  const extensions: Record<string, SduxExtension> = {};
  const routes: string[] = [];
  const left: string[] = [];

  function start(mounts: Record<string, string | undefined>) {
    host = createHost({
      surfaces: ['main'],
      heartbeat: false,
      connector: createMemoryConnector(async (transport, manifest) => {
        const ext = await connect({ transport });
        extensions[manifest.id] = ext;
        ext.route('/', ({ state }) => void routes.push(`${ext.id}:/ ${JSON.stringify(state)}`));
        ext.route('/invoices/:id', ({ params, query, state }) => {
          routes.push(`${ext.id}:invoice ${params.id} ${JSON.stringify(query)} ${JSON.stringify(state)}`);
          return { title: `Invoice ${params.id}` };
        });
        ext.onLeave(() => left.push(ext.id));
      }),
    });
    for (const [id, mount] of Object.entries(mounts)) {
      host.register({ id, script: `https://${id}.example.com/extension.js`, ...(mount ? { mount } : {}) });
    }
  }
  const events = <K extends keyof HostEvents>(event: K) => {
    const list: HostEvents[K][] = [];
    host.on(event, (payload) => list.push(payload));
    return list;
  };
  afterEach(() => {
    host.destroy();
    routes.length = left.length = 0;
  });

  it('resolves URLs to the extension with the longest matching mount', () => {
    start({ billing: undefined, reports: '/billing/reports', home: '/' });
    expect(host.resolve('/billing/invoices/7?x=1#top')).toEqual({
      url: '/billing/invoices/7?x=1#top',
      extensionId: 'billing',
      path: '/invoices/7',
      query: { x: '1' },
    });
    expect(host.resolve('/billing/')).toMatchObject({ extensionId: 'billing', path: '/', url: '/billing' });
    expect(host.resolve('/billing/reports/q3')).toMatchObject({ extensionId: 'reports', path: '/q3' });
    expect(host.resolve('/billingx')).toMatchObject({ extensionId: 'home', path: '/billingx' });
    expect(host.resolve('https://elsewhere.example/billing')).toBeUndefined();
    expect(host.list().map((e) => e.manifest.mount)).toEqual(['/billing', '/billing/reports', '/']);
    expect(() => host.register({ id: 'dup', script: 'https://d.example.com/extension.js', mount: '/billing' })).toThrow(/already used/);
    expect(() => host.register({ id: 'bad', script: 'https://d.example.com/extension.js', mount: 'nope/' })).toThrow(/mount/);
  });

  it('loads the owner on demand and hands it the route', async () => {
    start({ billing: undefined, crm: undefined });
    const routeEvents = events('route');
    const routed = events('routed');
    expect(host.status('billing')).toBe('registered');

    const outcome = await host.navigate('/billing/invoices/7?tab=lines', { state: { scroll: 40 } });
    expect(outcome).toEqual({ url: '/billing/invoices/7?tab=lines', extensionId: 'billing', notFound: false, title: 'Invoice 7' });
    expect(host.status('billing')).toBe('active');
    expect(host.status('crm')).toBe('registered');
    expect(routes).toEqual(['billing:invoice 7 {"tab":"lines"} {"scroll":40}']);
    expect(routeEvents).toEqual([{ url: '/billing/invoices/7?tab=lines', extensionId: 'billing', path: '/invoices/7' }]);
    expect(routed).toEqual([outcome]);
    expect(host.location).toEqual(routeEvents[0]);

    expect(await host.navigate('/billing/unknown')).toMatchObject({ extensionId: 'billing', notFound: true });
    expect(await host.navigate('/nowhere')).toEqual({ url: '/nowhere', notFound: true, status: 'notFound' });
  });

  it('hands the current route back to its owner when the owner is loaded again', async () => {
    start({ billing: undefined, crm: undefined });
    await host.navigate('/billing/invoices/7?tab=lines', { state: { scroll: 40 } });
    const routed = events('routed');
    const again = () => new Promise<void>((resolve) => host.on('routed', () => resolve()));

    host.unload('billing', 'crashed');
    routes.length = 0;
    const done = again();
    await host.load('billing');
    await done;
    expect(routes).toEqual(['billing:invoice 7 {"tab":"lines"} {"scroll":40}']);
    expect(routed).toEqual([{ url: '/billing/invoices/7?tab=lines', extensionId: 'billing', notFound: false, title: 'Invoice 7' }]);

    // Loading something that does not own the current route sends it nothing.
    await host.load('crm');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(routes).toHaveLength(1);

    // A navigation that has to load the owner delivers the route once, not twice.
    host.unload('crm');
    routes.length = 0;
    await host.navigate('/crm');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(routes).toEqual(['crm:/ null']);
  });

  it('tells an extension when the portal leaves it, and keeps it running', async () => {
    start({ billing: undefined, crm: undefined });
    await host.navigate('/billing');
    await host.navigate('/billing/invoices/1'); // same owner: no leave
    await host.navigate('/crm');
    await host.navigate('/nowhere');
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(left).toEqual(['billing', 'crm']);
    expect(host.status('billing')).toBe('active');
  });

  it('reports only the latest of overlapping navigations', async () => {
    start({ billing: undefined, crm: undefined });
    const routed = events('routed');
    const [first, second] = await Promise.all([host.navigate('/billing'), host.navigate('/crm')]);
    expect(first.superseded).toBe(true);
    expect(second.superseded).toBeUndefined();
    expect(routed.map((r) => r.extensionId)).toEqual(['crm']);
  });

  it('resolves extension navigation requests and keeps state private to its owner', async () => {
    start({ billing: undefined, crm: undefined });
    await host.navigate('/billing');
    await new Promise((resolve) => setTimeout(resolve, 5));
    const requests = events('navigate');
    const ext = extensions.billing!;

    await ext.navigate('invoices/7', { state: { from: 'list' } });
    await ext.navigate('../crm/people', { state: { secret: 1 }, replace: true });
    await ext.navigate('/unowned/page');
    await ext.navigate('https://example.com/docs');
    expect(requests).toEqual([
      { extensionId: 'billing', to: 'invoices/7', replace: false, state: { from: 'list' },
        target: { kind: 'internal', url: '/billing/invoices/7', extensionId: 'billing', path: '/invoices/7' } },
      { extensionId: 'billing', to: '../crm/people', replace: true,
        target: { kind: 'internal', url: '/crm/people', extensionId: 'crm', path: '/people' } },
      { extensionId: 'billing', to: '/unowned/page', replace: false, target: { kind: 'internal', url: '/unowned/page' } },
      { extensionId: 'billing', to: 'https://example.com/docs', replace: false,
        target: { kind: 'external', url: 'https://example.com/docs' } },
    ]);
    await expect(ext.navigate('javascript:alert(1)')).rejects.toMatchObject({ code: ErrorCode.InvalidParams });
    expect(host.resolveLink('billing', '')).toMatchObject({ kind: 'internal', url: '/billing' });
    expect(host.resolveLink('billing', '?page=2')).toMatchObject({ url: '/billing?page=2', extensionId: 'billing' });
  });

  it('passes on the trail an extension gives for its page, with each link resolved', async () => {
    start({ billing: undefined, crm: undefined });
    await host.navigate('/billing');
    extensions.billing!.route('/accounts/:id/keys', ({ params }) => ({
      title: 'Access keys',
      breadcrumbs: [
        { label: 'Accounts', href: '' },
        { label: `Account ${params.id}`, href: `accounts/${params.id}` },
        { label: 'In another extension', href: '../crm/people' },
        { label: 'Elsewhere', href: 'https://example.com/' }, // not a place in the portal: shown, not linked
        { label: 'Access keys' },
        { label: '' }, // nothing to show
        'not a step' as never,
      ],
    }));
    const routed = events('routed');
    const outcome = await host.navigate('/billing/accounts/42/keys');
    const trail = [
      { label: 'Accounts', url: '/billing' },
      { label: 'Account 42', url: '/billing/accounts/42' },
      { label: 'In another extension', url: '/crm/people' },
      { label: 'Elsewhere' },
      { label: 'Access keys' },
    ];
    expect(outcome).toMatchObject({ title: 'Access keys', breadcrumbs: trail });
    expect(routed.at(-1)).toMatchObject({ url: '/billing/accounts/42/keys', breadcrumbs: trail });
    expect(await host.navigate('/billing/invoices/7')).not.toHaveProperty('breadcrumbs');
  });

  it('passes on why a page cannot be shown, and what the owner wants the user told', async () => {
    start({ billing: undefined });
    await host.navigate('/billing');
    const ext = extensions.billing!;
    ext.route('/gone', () => ({ notFound: true, message: 'This invoice was deleted last week.' }));
    ext.route('/secret', () => ({ status: 'forbidden', message: 'x'.repeat(600), title: 'Payroll' }));
    ext.route('/down', () => ({ status: 'error', message: 'The ledger is being rebuilt.' }));
    ext.route('/crash', () => {
      throw new Error('boom');
    });
    ext.route('/odd', () => ({ status: 'teapot', message: 'ignored' }) as never);
    const routed = events('routed');

    expect(await host.navigate('/billing/gone')).toMatchObject({ notFound: true, status: 'notFound', message: 'This invoice was deleted last week.' });
    const secret = await host.navigate('/billing/secret');
    expect(secret).toMatchObject({ notFound: false, status: 'forbidden', title: 'Payroll' });
    expect(secret.message).toHaveLength(500);
    expect(await host.navigate('/billing/down')).toMatchObject({ notFound: false, status: 'error', message: 'The ledger is being rebuilt.' });
    // A handler that throws is an error too. What it threw is for developers, not a message for the user.
    const crash = await host.navigate('/billing/crash');
    expect(crash).toMatchObject({ notFound: false, status: 'error', error: expect.any(String) });
    expect(crash).not.toHaveProperty('message');
    // Anything else is a page like any other.
    const odd = await host.navigate('/billing/odd');
    expect(odd).not.toHaveProperty('status');
    expect(odd).not.toHaveProperty('message');
    expect(routed.map((event) => event.status)).toEqual(['notFound', 'forbidden', 'error', 'error', undefined]);
  });

  it('routes the page again when its owner is registered or unregistered while the portal is on it', async () => {
    start({ home: '/' });
    const route = events('route');
    const routed = events('routed');
    expect(await host.navigate('/billing/invoices/7')).toMatchObject({ extensionId: 'home', notFound: true });

    // Added while the portal is already at one of its URLs: it is handed the route at once.
    host.register({ id: 'billing', script: 'https://billing.example.com/extension.js' });
    await expect.poll(() => routed.at(-1)).toMatchObject({ extensionId: 'billing', title: 'Invoice 7', notFound: false });
    expect(routes.at(-1)).toBe('billing:invoice 7 {} null');
    expect(host.location).toMatchObject({ extensionId: 'billing', path: '/invoices/7' });

    // Registered elsewhere: nothing to do with this page.
    const count = route.length;
    host.register({ id: 'crm', script: 'https://crm.example.com/extension.js' });
    expect(route).toHaveLength(count);

    // Taken away: the page goes back to whoever owns the URL now.
    const gone = events('unregistered');
    host.unregister('billing');
    expect(gone).toEqual([{ extensionId: 'billing' }]);
    await expect.poll(() => routed.at(-1)).toMatchObject({ extensionId: 'home', notFound: true });
    expect(host.location).toMatchObject({ extensionId: 'home' });
    expect(host.list().map(({ manifest }) => manifest.id)).toEqual(['home', 'crm']);
  });
});
