// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineAsk } from '@sduxio/core';
import { connect, type SduxExtension } from '@sduxio/core/extension';
import { createHost, createProfiles, filterProfiles, parseRegistry, type RegistryDocument, type SduxHost } from '@sduxio/core/host';
import { createMemoryConnector } from '@sduxio/core/testing';
import { createInspector, followRebuilds, isLoopback, mountDevtools, type Devtools, type RebuildStream } from '../src';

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
  for (const id of Object.keys(boots)) host.register({ id, script: `https://${id}.example.com/extension.js`, ...(names[id] ? { name: names[id] } : {}) });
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

  it('says what was asked and whether it was answered, but not the answer', async () => {
    start({ access: () => {} });
    const pick = defineAsk({ name: 'pick', result: { type: 'string' } });
    let answer!: (value: string) => void;
    host.answer(pick, () => new Promise<string>((resolve) => (answer = resolve)));
    const inspector = createInspector(host);
    await load('access');
    const asked = extensions.access!.portal.ask(pick);
    await vi.waitFor(() => expect(inspector.asks()).toMatchObject([{ name: 'pick', askedBy: 'access' }]));
    answer('Ada Lovelace');
    await expect(asked).resolves.toEqual({ dismissed: false, value: 'Ada Lovelace' });
    expect(inspector.entries().filter((entry) => entry.kind === 'event').slice(-2).map((entry) => entry.summary)).toEqual(['access: asks the portal for pick', 'access: pick answered']);
    expect(inspector.entries().find((entry) => entry.name === 'sdux.ask')!.detail).toMatchObject({ result: { dismissed: false, value: '‹not shown›' } });
    expect(JSON.stringify(inspector.entries())).not.toContain('Ada Lovelace');
    inspector.destroy();
  });

  it('does not show what one extension answered another either', async () => {
    const pick = defineAsk({ name: 'pick', result: { type: 'string' } });
    host = createHost({
      surfaces: ['main'],
      heartbeat: false,
      overlays: { dialog: true },
      connector: createMemoryConnector(async (transport, manifest) => {
        const ext = (extensions[manifest.id] = await connect({ transport }));
        if (manifest.id === 'ticketing') ext.answer(pick, ({ answer }) => void answer('TICK-42'));
      }),
    });
    host.register({ id: 'wiki', script: 'https://wiki.example.com/extension.js', requires: { ask: ['ticketing.pick'] } });
    host.register({ id: 'ticketing', script: 'https://ticketing.example.com/extension.js', permits: { ask: { pick: ['wiki'] } } });
    const inspector = createInspector(host);
    await load('wiki');
    await expect(extensions.wiki!.extension('ticketing').ask(pick)).resolves.toEqual({ dismissed: false, value: 'TICK-42' });
    expect(inspector.entries().map((entry) => entry.summary)).toContain('wiki: asks ticketing for pick');
    expect(JSON.stringify(inspector.entries())).not.toContain('TICK-42');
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
    host.register({ id: 'reports', script: 'https://reports.example.com/extension.js', requires: { call: ['missing.thing'] } });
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
    // Icons drawn by the package itself, each button named for what it does.
    const buttons = [...root().querySelectorAll<HTMLElement>('header button.icon')];
    expect(buttons.map((button) => [button.getAttribute('aria-label'), button.querySelector('svg')?.getAttribute('data-icon'), button.getAttribute('aria-pressed')])).toEqual([
      ['Make room for the panel', 'push', 'true'],
      ['Dock to bottom', 'dock-bottom', 'true'],
      ['Dock to right', 'dock-right', 'false'],
      ['Close developer tools', 'close', null],
    ]);
    expect(root().querySelector('img, [src], [href]')).toBeNull();
    await click('header [data-dock="right"]');
    expect(root().querySelector<HTMLElement>('.panel')!.dataset.position).toBe('right');
    expect(root().querySelector('[data-dock="right"]')!.getAttribute('aria-pressed')).toBe('true');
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

  it('resizes along the docked edge only, within the window, and remembers each edge', async () => {
    start({ billing: () => {} });
    devtools = mountDevtools(host, { open: true, size: { bottom: 300 } });
    await drawn();
    const panel = root().querySelector<HTMLElement>('.panel')!;
    const resizer = root().querySelector<HTMLElement>('.resizer')!;
    // jsdom lays nothing out: answer for the panel from the size it was given.
    panel.getBoundingClientRect = () => ({ height: parseFloat(panel.style.height) || 400, width: parseFloat(panel.style.width) || 480 }) as DOMRect;
    const pointer = (type: string, at: { clientX?: number; clientY?: number }) => resizer.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: 0, clientY: 0, ...at }));
    const drag = (from: { clientX?: number; clientY?: number }, to: { clientX?: number; clientY?: number }) => {
      pointer('pointerdown', from);
      pointer('pointermove', to);
      pointer('pointerup', to);
    };
    expect([panel.style.height, panel.style.width, resizer.getAttribute('aria-orientation')]).toEqual(['300px', '', 'horizontal']);

    drag({ clientY: 500 }, { clientY: 420, clientX: 900 }); // up 80: taller; sideways movement means nothing
    expect([panel.style.height, panel.style.width]).toEqual(['380px', '']);
    drag({ clientY: 400 }, { clientY: 5_000 });
    expect(panel.style.height).toBe('120px'); // still large enough to grab
    drag({ clientY: 400 }, { clientY: -5_000 });
    expect(panel.style.height).toBe(`${window.innerHeight - 40}px`); // the page keeps a strip
    resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(panel.style.height).toBe(`${window.innerHeight - 56}px`);
    resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); // not this edge's axis
    expect(panel.style.height).toBe(`${window.innerHeight - 56}px`);

    await click('header [data-dock="right"]');
    expect([panel.style.height, panel.style.width, resizer.getAttribute('aria-orientation')]).toEqual(['', '', 'vertical']);
    drag({ clientX: 600 }, { clientX: 500, clientY: 900 }); // left 100: wider
    expect([panel.style.height, panel.style.width]).toEqual(['', '580px']);
    resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
    expect(panel.style.width).toBe('516px');
    devtools.destroy();

    devtools = mountDevtools(host);
    await drawn();
    const again = root().querySelector<HTMLElement>('.panel')!;
    expect([again.dataset.position, again.style.width]).toEqual(['right', '516px']);
    await click('header [data-dock="bottom"]');
    expect(again.style.height).toBe(`${window.innerHeight - 56}px`);
    root().querySelector<HTMLElement>('.resizer')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(again.style.height).toBe(''); // back to the size it comes with
  });

  it('makes room for itself on the docked edge of the page, and gives it back', async () => {
    start({ billing: () => {} });
    const page = document.documentElement;
    page.style.paddingBottom = '10px'; // the page's own
    devtools = mountDevtools(host, { size: { bottom: 300, right: 500 } });
    const panel = root().querySelector<HTMLElement>('.panel')!;
    // jsdom lays nothing out: answer for the panel from the size it was given.
    panel.getBoundingClientRect = () => ({ height: parseFloat(panel.style.height) || 0, width: parseFloat(panel.style.width) || 0 }) as DOMRect;
    const room = () => [page.style.paddingBottom, page.style.paddingRight, page.style.getPropertyValue('--sdux-devtools-bottom'), page.style.getPropertyValue('--sdux-devtools-right')];
    expect(room()).toEqual(['10px', '', '', '']); // closed: nothing taken

    devtools.open();
    await drawn();
    expect(room()).toEqual(['310px', '', '300px', '']); // added to what the page had
    await click('header [data-dock="right"]');
    expect(room()).toEqual(['10px', '500px', '', '500px']);
    root().querySelector<HTMLElement>('.resizer')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(room()).toEqual(['10px', '516px', '', '516px']); // follows the panel as it is resized

    await click('header [data-push]');
    expect(root().querySelector('[data-push]')!.getAttribute('aria-pressed')).toBe('false');
    expect(room()).toEqual(['10px', '', '', '']); // off: the panel covers the page again
    await click('header [data-push]');
    expect(room()).toEqual(['10px', '516px', '', '516px']);
    devtools.close();
    await drawn();
    expect(room()).toEqual(['10px', '', '', '']);

    devtools.open();
    await drawn();
    devtools.destroy();
    expect(room()).toEqual(['10px', '', '', '']);

    // Off is remembered; and a portal can set it from the start.
    devtools = mountDevtools(host);
    await click('header [data-push]');
    devtools.destroy();
    devtools = mountDevtools(host, { open: true });
    await drawn();
    expect(root().querySelector('[data-push]')!.getAttribute('aria-pressed')).toBe('false');
    devtools.destroy();
    devtools = mountDevtools(host, { open: true, push: true, storageKey: false });
    await drawn();
    expect(root().querySelector('[data-push]')!.getAttribute('aria-pressed')).toBe('true');
    page.style.paddingBottom = '';
  });

  it('has no Profiles tab unless the portal has profiles', async () => {
    start({ billing: () => {} });
    devtools = mountDevtools(host, { open: true });
    expect(text('[role="tab"]')).toEqual(['Extensions', 'Events', 'Messages', 'Surfaces', 'Portal']);
  });

  it('switches an extension between the profiles the registry offered, and no others', async () => {
    const registry: RegistryDocument = {
      sdux: 'registry',
      v: 1,
      extensions: [
        {
          id: 'billing',
          name: 'Billing',
          version: '1.4.0',
          script: 'https://billing.example.com/1.4.0/extension.js',
          profiles: { canary: { script: 'https://billing.example.com/1.5.0/extension.js', version: '1.5.0' }, local: { script: 'http://127.0.0.1:5171/billing/extension.js' } },
        },
        { id: 'reports', script: 'https://reports.example.com/extension.js' },
      ],
    };
    start({});
    const profiles = createProfiles(host, { store: false });
    // This reader is sent the canary and not the local build.
    profiles.apply(parseRegistry(filterProfiles(registry, (_id, profile) => profile === 'canary')));
    devtools = mountDevtools(host, { open: true, tab: 'profiles', profiles });
    await drawn();
    expect(text('[role="tab"]').at(-1)).toBe('Profiles');
    // Only the extension with a choice is listed, with its default first.
    expect(text('.profiles thead th')).toEqual(['Extension', 'Run', 'Profile', 'Version', 'Source', 'State']);
    expect(text('[data-profiles] .extension')).toEqual(['Billingbilling']);
    expect(text('.option .version')).toEqual(['1.4.0', '1.5.0']);
    expect(text('.option .name')).toEqual(['default', 'canary']);
    expect(text('.option .source')).toEqual(['https://billing.example.com/1.4.0/extension.js', 'https://billing.example.com/1.5.0/extension.js']);
    const chosen = () => root().querySelector<HTMLInputElement>('.option input:checked')!.value;
    expect(chosen()).toBe('');

    root().querySelector<HTMLInputElement>('.option[data-profile="canary"] input')!.click();
    await drawn();
    expect(host.list().find(({ manifest }) => manifest.id === 'billing')!.manifest).toMatchObject({ profile: 'canary', script: 'https://billing.example.com/1.5.0/extension.js' });
    expect(chosen()).toBe('canary');
    expect(text('.option[data-active] .name')).toEqual(['canary']);
    expect(text('.option .state')).toEqual(['', 'in useregistered']);
    // The extension's own card says which profile it is.
    await click('[role="tab"]', 'Extensions');
    expect(text('.card[data-id="billing"] .badge')).toEqual(['registered', 'canary']);

    await click('[role="tab"]', 'Profiles');
    await click('[data-action="reset-profiles"]');
    expect(profiles.active('billing')).toBeUndefined();
    expect(chosen()).toBe('');

    // A change made elsewhere shows here too.
    profiles.select('billing', 'canary');
    await drawn();
    expect(chosen()).toBe('canary');
  });

  it('says so where it was chosen when a profile will not start, and tries again when asked', async () => {
    let serving = false;
    const memory = createMemoryConnector(async (transport) => void (await connect({ transport })));
    host = createHost({
      surfaces: ['main'],
      heartbeat: false,
      // As the real connector does when the script cannot be fetched.
      connector: (manifest, options) => (serving ? memory(manifest, options) : Promise.reject(new Error(`Extension "${manifest.id}" could not be started: Failed to fetch`))),
    });
    const profiles = createProfiles(host, { store: false });
    profiles.apply(
      parseRegistry({
        sdux: 'registry',
        v: 1,
        extensions: [{ id: 'billing', script: 'https://billing.example.com/extension.js', profiles: { local: { script: 'http://127.0.0.1:5171/billing/extension.js' } } }],
      }),
    );
    profiles.select('billing', 'local');
    devtools = mountDevtools(host, { open: true, tab: 'profiles', profiles, followRebuilds: false });
    await host.load('billing').catch(() => undefined);
    await drawn();
    expect(text('.option[data-active] .state .badge')).toEqual(['in use', 'failed']);
    expect(text('.option[data-active] .note')[0]).toContain('Is something serving http://127.0.0.1:5171? Start sdux-dev there, then try again.');

    serving = true;
    await click('[data-action="retry-profile"]');
    await vi.waitFor(() => expect(text('.option[data-active] .state .badge')).toEqual(['in use', 'active']));
    expect(text('.option[data-active] .note')).toEqual([]);
    // Trying again did not change which profile runs.
    expect(profiles.active('billing')).toBe('local');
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

describe('following rebuilds', () => {
  const streams: { url: string; closed: boolean; emit(type: string, data?: string): void }[] = [];
  const connectStream = (url: string): RebuildStream => {
    const listeners = new Map<string, ((event: { data?: unknown }) => void)[]>();
    const stream = { url, closed: false, emit: (type: string, data?: string) => listeners.get(type)?.forEach((listener) => listener({ data })) };
    streams.push(stream);
    return {
      addEventListener: (type, listener) => void listeners.set(type, [...(listeners.get(type) ?? []), listener]),
      close: () => void (stream.closed = true),
    };
  };
  const open = () => streams.filter(({ closed }) => !closed).map(({ url }) => url);
  let starts = 0;
  const begin = () => {
    streams.length = 0;
    starts = 0;
    host = createHost({
      surfaces: ['main'],
      heartbeat: false,
      connector: createMemoryConnector(async (transport) => {
        starts++;
        await connect({ transport });
      }),
    });
    const profiles = createProfiles(host, { store: false });
    profiles.apply(
      parseRegistry({
        sdux: 'registry',
        v: 1,
        extensions: [
          { id: 'billing', script: 'https://billing.example.com/extension.js', profiles: { canary: { script: 'https://billing.example.com/next/extension.js' }, local: { script: 'http://127.0.0.1:5171/billing/extension.js' } } },
          // On this machine, but not from a profile: a portal in development. Nothing is asked of it.
          { id: 'reports', script: 'http://localhost:9000/reports/extension.js' },
        ],
      }),
    );
    return profiles;
  };

  it('knows this machine from any other', () => {
    expect(['http://127.0.0.1:5171/a.js', 'https://localhost/a.js', 'http://[::1]:8080/a.js', 'http://dev.localhost/a.js'].map(isLoopback)).toEqual([true, true, true, true]);
    expect(['https://cdn.example.com/a.js', 'https://127.0.0.1.example.com/a.js', 'https://localhost.example.com/a.js', 'not a url'].map(isLoopback)).toEqual([false, false, false, false]);
  });

  it('listens only for an extension running from a profile on this machine, where its script is served', async () => {
    const profiles = begin();
    const changes = vi.fn();
    const follower = followRebuilds(host, { connect: connectStream, onChange: changes });
    expect(open()).toEqual([]);
    profiles.select('billing', 'canary');
    expect(open()).toEqual([]);
    profiles.select('billing', 'local');
    expect(open()).toEqual(['http://127.0.0.1:5171/_sdux/events']);
    expect(follower.following('billing')).toBe(false);
    streams[0]!.emit('open');
    expect(follower.following('billing')).toBe(true);
    expect(changes).toHaveBeenCalledTimes(1);

    // Back to the default: nothing more is heard from the developer's machine.
    profiles.reset();
    expect(open()).toEqual([]);
    expect(follower.following('billing')).toBe(false);
    follower.destroy();
  });

  it('restarts a running extension when its script is rebuilt, and leaves one nobody opened alone', async () => {
    const profiles = begin();
    profiles.select('billing', 'local');
    const follower = followRebuilds(host, { connect: connectStream });
    streams[0]!.emit('open');
    streams[0]!.emit('changed', '{"extensions":["billing"]}');
    expect(starts).toBe(0);

    await host.load('billing');
    expect(starts).toBe(1);
    // Somebody else's rebuild, from the same server.
    streams[0]!.emit('changed', '{"extensions":["customers"]}');
    expect(starts).toBe(1);
    streams[0]!.emit('changed', '{"extensions":["billing"]}');
    await vi.waitFor(() => expect(host.list().find(({ manifest }) => manifest.id === 'billing')!.status).toBe('active'));
    expect(starts).toBe(2);
    expect(open()).toHaveLength(1);
    follower.destroy();
    expect(open()).toEqual([]);
  });

  it('asks a server that offers nothing once, and again only when the extension is next started', async () => {
    const profiles = begin();
    profiles.select('billing', 'local');
    const follower = followRebuilds(host, { connect: connectStream });
    streams[0]!.emit('error');
    expect(open()).toEqual([]);
    // Other things happening in the portal do not start it asking again.
    await host.load('reports');
    expect(streams).toHaveLength(1);
    await host.load('billing');
    expect(streams).toHaveLength(2);
    streams[1]!.emit('open');
    expect(follower.following('billing')).toBe(true);
    follower.destroy();
  });
});
