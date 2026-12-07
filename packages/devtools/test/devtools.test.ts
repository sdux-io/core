// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connect, type SduxExtension } from '@sdux/core/extension';
import { createHost, type SduxHost } from '@sdux/core/host';
import { createMemoryConnector } from '@sdux/core/testing';
import { createInspector, mountDevtools, type Devtools } from '../src';

type Boot = (ext: SduxExtension) => void | Promise<void>;

let host: SduxHost;
let devtools: Devtools | undefined;
const extensions: Record<string, SduxExtension> = {};
afterEach(() => {
  devtools?.destroy();
  devtools = undefined;
  host.destroy();
  localStorage.clear();
  vi.restoreAllMocks();
});

function start(boots: Record<string, Boot>, names: Record<string, string> = {}) {
  for (const id of Object.keys(extensions)) delete extensions[id];
  host = createHost({
    surfaces: ['main'],
    components: ['sdux.text'],
    heartbeat: false,
    tokens: { resources: { api: { audience: 'api://portal' } }, default: 'api', acquire: async () => ({ token: 'secret-token-value', expiresAt: Date.now() + 600_000 }) },
    connector: createMemoryConnector(async (transport, manifest) => {
      const ext = await connect({ transport });
      await boots[manifest.id]?.(ext);
      extensions[manifest.id] = ext;
    }),
  });
  host.expose('portal.getUser', () => ({ name: 'Ada' }));
  for (const id of Object.keys(boots)) host.register({ id, entry: `https://${id}.example.com/`, ...(names[id] ? { name: names[id] } : {}) });
}
const load = async (id: string) => {
  await host.load(id);
  await vi.waitFor(() => expect(extensions[id]).toBeDefined());
};
/** Let the panel's queued redraw happen. */
const drawn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const root = () => devtools!.element.shadowRoot!;
const text = (selector: string) => [...root().querySelectorAll(selector)].map((node) => node.textContent ?? '');
const click = async (selector: string, label?: string) => {
  const target = [...root().querySelectorAll<HTMLElement>(selector)].find((node) => label === undefined || node.textContent === label);
  expect(target, `${selector} ${label ?? ''}`).toBeDefined();
  target!.click();
  await drawn();
};

describe('inspector', () => {
  it('records events and the calls that cross the boundary, oldest first', async () => {
    start({ billing: (ext) => ext.render('main', { type: 'sdux.text', id: 'out', props: { text: 'Hi' } }) });
    const inspector = createInspector(host);
    await load('billing');

    const events = inspector.entries().filter((entry) => entry.kind === 'event');
    expect(events.map((entry) => entry.summary)).toEqual(['billing: loading', 'billing: active', 'billing: render → main']);
    const render = inspector.entries().find((entry) => entry.name === 'sdux.render')!;
    expect(render).toMatchObject({ kind: 'message', extensionId: 'billing', direction: 'in', pending: false, level: 'info', summary: 'billing → host: sdux.render' });
    expect(render.detail).toEqual({ params: { surface: 'main', tree: { type: 'sdux.text', id: 'out', props: { text: 'Hi' } } }, result: null });
    expect(render.durationMs).toBeGreaterThanOrEqual(0);

    expect(inspector.extensions()).toEqual([
      expect.objectContaining({ status: 'active', violations: 0, surfaces: [{ surface: 'main', tree: host.getTree('billing', 'main') }] }),
    ]);
    inspector.destroy();
  });

  it('counts what was refused, against the extension that sent it', async () => {
    start({ billing: () => {} });
    const inspector = createInspector(host);
    await load('billing');
    await expect(extensions.billing!.render('nowhere', { type: 'sdux.text' })).rejects.toThrow();

    expect(inspector.problems()).toBe(2); // the violation, and the call that failed
    expect(inspector.extensions()[0]!.violations).toBe(1);
    const violation = inspector.entries().find((entry) => entry.name === 'violation')!;
    expect(violation).toMatchObject({ level: 'error', summary: 'billing: sdux.render refused: Surface "nowhere" is not available' });
    expect(violation.detail).toMatchObject({ error: { code: -32004 } });
    expect(inspector.entries().find((entry) => entry.name === 'sdux.render')).toMatchObject({ level: 'error', summary: expect.stringContaining('✗ Surface "nowhere" is not available') });

    inspector.clear();
    expect(inspector.entries()).toEqual([]);
    expect(inspector.problems()).toBe(0);
    inspector.destroy();
  });

  it('records a flood of the same problem as one line', async () => {
    start({ billing: () => {} });
    const inspector = createInspector(host, { messages: false });
    await load('billing');
    for (let round = 0; round < 20; round++) await extensions.billing!.render('nowhere', { type: 'sdux.text' }).catch(() => {});
    const refused = inspector.entries().filter((entry) => entry.name === 'violation');
    expect(refused).toHaveLength(1);
    expect(refused[0]!.repeats).toBe(20);
    expect(inspector.extensions()[0]!.violations).toBe(20);
    inspector.destroy();
  });

  it('never keeps a token', async () => {
    start({ billing: () => {} });
    const inspector = createInspector(host);
    await load('billing');
    await expect(extensions.billing!.getToken()).resolves.toMatchObject({ token: 'secret-token-value' });
    expect(JSON.stringify(inspector.entries())).not.toContain('secret-token-value');
    expect(inspector.entries().find((entry) => entry.name === 'sdux.getToken')!.detail).toMatchObject({ result: { token: '‹not shown›' } });
    inspector.destroy();
  });

  it('keeps a bounded record, cuts long text short, and stops when paused or destroyed', async () => {
    start({ billing: () => {} });
    const inspector = createInspector(host, { maxEntries: 5 });
    await load('billing');
    const ext = extensions.billing!;
    for (let round = 0; round < 10; round++) await ext.render('main', { type: 'sdux.text', props: { text: 'x'.repeat(5_000) } });
    expect(inspector.entries()).toHaveLength(5);
    const last = inspector.entries().filter((entry) => entry.kind === 'message').at(-1)!;
    expect(JSON.stringify(last.detail).length).toBeLessThan(3_000);

    const seen = inspector.entries();
    inspector.pause();
    await ext.render('main', { type: 'sdux.text', props: { text: 'while paused' } });
    expect(inspector.entries()).toBe(seen);
    inspector.resume();
    inspector.destroy();
    await ext.render('main', { type: 'sdux.text', props: { text: 'after' } });
    expect(inspector.entries()).toBe(seen);
  });

  it('can leave messages out', async () => {
    start({ billing: (ext) => ext.render('main', { type: 'sdux.text' }) });
    const inspector = createInspector(host, { messages: false });
    await load('billing');
    expect(inspector.entries().every((entry) => entry.kind === 'event')).toBe(true);
    inspector.destroy();
  });
});

describe('the panel', () => {
  it('starts as a button, and opens to the extensions with their status', async () => {
    start({ billing: () => {}, reports: () => {} }, { billing: 'Billing' });
    devtools = mountDevtools(host);
    expect(document.body.contains(devtools.element)).toBe(true);
    expect(root().querySelector<HTMLElement>('.panel')!.hidden).toBe(true);

    await click('.launcher');
    expect(devtools.isOpen).toBe(true);
    expect(root().querySelector<HTMLElement>('.launcher')!.hidden).toBe(true);
    expect(text('.card h3')).toEqual(['Billingbillingregistered', 'reportsreportsregistered']);

    await load('billing');
    await drawn();
    expect(text('.card[data-id="billing"] .badge')).toEqual(['active']);
  });

  it('loads, unloads and reloads an extension from its card', async () => {
    start({ billing: () => {} });
    devtools = mountDevtools(host, { open: true });
    await click('.card button', 'Load');
    await vi.waitFor(() => expect(host.status('billing')).toBe('active'));
    await drawn();
    await click('.card button', 'Unload');
    expect(host.status('billing')).not.toBe('active');
    expect(text('.card dd').join(' ')).toContain('devtools'); // the reason given
    await click('.card button', 'Reload');
    await vi.waitFor(() => expect(host.status('billing')).toBe('active'));
  });

  it('lists events newest first, opens one to its payload, and filters', async () => {
    start({ billing: (ext) => ext.render('main', { type: 'sdux.text', id: 'out', props: { text: 'Hi' } }), reports: () => {} });
    devtools = mountDevtools(host, { open: true, tab: 'events' });
    await load('billing');
    await load('reports');
    await drawn();
    expect(text('ol.log .what')).toEqual(['reports: active', 'reports: loading', 'billing: render → main', 'billing: active', 'billing: loading']);

    await click('ol.log .row .what', 'billing: render → main');
    expect(text('ol.log pre')[0]).toContain('"surface": "main"');

    const search = root().querySelector<HTMLInputElement>('input[type="search"]')!;
    search.value = 'render';
    search.dispatchEvent(new Event('input'));
    await drawn();
    expect(text('ol.log .what')).toEqual(['billing: render → main']);
    // The box being typed in is the same one after the redraw.
    expect(root().querySelector('input[type="search"]')).toBe(search);

    search.value = '';
    search.dispatchEvent(new Event('input'));
    const who = root().querySelector<HTMLSelectElement>('select')!;
    who.value = 'reports';
    who.dispatchEvent(new Event('change'));
    await drawn();
    expect(text('ol.log .what')).toEqual(['reports: active', 'reports: loading']);
  });

  it('counts problems on the button and shows only them when asked', async () => {
    start({ billing: () => {} });
    devtools = mountDevtools(host);
    await load('billing');
    await expect(extensions.billing!.render('nowhere', { type: 'sdux.text' })).rejects.toThrow();
    await drawn();
    expect(text('.launcher .count')).toEqual(['2']);

    devtools.open('events');
    await drawn();
    const problems = [...root().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')][0]!;
    problems.checked = true;
    problems.dispatchEvent(new Event('change'));
    await drawn();
    expect(text('ol.log .what')).toEqual(['billing: sdux.render refused: Surface "nowhere" is not available']);
    expect(root().querySelector('ol.log li')!.getAttribute('data-level')).toBe('error');

    await click('.toolbar button', 'Clear');
    expect(text('ol.log .what')).toEqual([]);
  });

  it('shows messages with how long they took, and the tree on each surface', async () => {
    start({ billing: (ext) => ext.render('main', { type: 'sdux.stack', id: 'page', children: [{ type: 'sdux.text', id: 'out', props: { text: 'Hi' } }] }) });
    devtools = mountDevtools(host, { open: true, tab: 'messages' });
    await load('billing');
    await drawn();
    expect(text('ol.log .what')).toContain('billing → host: sdux.render');
    expect(text('ol.log .took').every((took) => /^\d+ ms$/.test(took))).toBe(true);

    await click('[role="tab"]', 'Surfaces');
    expect(text('details.top > summary')).toEqual(['billing on main']);
    expect(text('details.top summary .type')).toEqual(['sdux.stack', 'sdux.text']);
    expect(text('details.top pre')[0]).toContain('"text": "Hi"');
  });

  it('says what the portal offers', async () => {
    start({ billing: () => {} });
    host.register({ id: 'reports', entry: 'https://reports.example.com/', requires: { call: ['missing.thing'] } });
    devtools = mountDevtools(host, { open: true, tab: 'portal' });
    expect(text('.chip')).toEqual(expect.arrayContaining(['main', 'sdux.text', 'portal.getUser']));
    expect(text('.note')).toEqual(['reports requires call "missing.thing": unknown-extension']);
  });

  it('shows what extensions send as text, never as markup', async () => {
    const nasty = '<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>';
    start({ billing: (ext) => ext.render('main', { type: 'sdux.text', id: nasty, props: { text: nasty } }) }, { billing: nasty });
    devtools = mountDevtools(host, { open: true });
    await load('billing');
    await extensions.billing!.notify(nasty);
    await drawn();
    expect(text('.card h3')[0]).toContain(nasty);
    for (const tab of ['Extensions', 'Events', 'Messages', 'Surfaces', 'Portal']) {
      await click('[role="tab"]', tab);
      for (const row of root().querySelectorAll<HTMLElement>('ol.log .row')) row.click();
      await drawn();
      expect(root().querySelector('img, script')).toBeNull();
    }
    expect((window as { pwned?: number }).pwned).toBeUndefined();
  });

  it('remembers how it was left, moves between edges, and toggles from the keyboard', async () => {
    start({ billing: () => {} });
    devtools = mountDevtools(host);
    devtools.open('portal');
    await drawn();
    await click('header button', 'Dock right');
    expect(root().querySelector<HTMLElement>('.panel')!.dataset.position).toBe('right');
    devtools.destroy();

    devtools = mountDevtools(host);
    expect(devtools.isOpen).toBe(true);
    expect(root().querySelector('[role="tab"][aria-selected="true"]')!.textContent).toBe('Portal');
    expect(root().querySelector<HTMLElement>('.panel')!.dataset.position).toBe('right');

    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyD', altKey: true, shiftKey: true }));
    expect(devtools.isOpen).toBe(false);
    devtools.destroy();

    devtools = mountDevtools(host, { storageKey: false, hotkey: false, launcher: false });
    expect(devtools.isOpen).toBe(false);
    expect(root().querySelector<HTMLElement>('.launcher')!.hidden).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyD', altKey: true, shiftKey: true }));
    expect(devtools.isOpen).toBe(false);
  });

  it('leaves nothing behind when destroyed', async () => {
    start({ billing: () => {} });
    devtools = mountDevtools(host, { open: true });
    const { element, inspector } = devtools;
    // Reachable from the browser console and from browser tests while mounted.
    expect((globalThis as { __SDUX_DEVTOOLS__?: unknown }).__SDUX_DEVTOOLS__).toBe(devtools);
    devtools.destroy();
    expect((globalThis as { __SDUX_DEVTOOLS__?: unknown }).__SDUX_DEVTOOLS__).toBeUndefined();
    expect(document.body.contains(element)).toBe(false);
    await load('billing');
    expect(inspector.entries()).toEqual([]);
  });
});
