import { ui } from '@sduxio/components';
import { defineMethod } from '@sduxio/core';
import { connect, type SduxExtension } from '@sduxio/core/extension';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestPortal, type TestPortal } from '../src';

// A small extension, written the way the harness asks: everything hangs off `start`.
const accounts = [
  { id: 'media', tier: 'Hot' },
  { id: 'logs', tier: 'Cool' },
];
const total = defineMethod({ name: 'storage.total', result: { type: 'object', required: ['count'], properties: { count: { type: 'integer' } } } });

function start(ext: SduxExtension): void {
  let saved = 0;
  ext.expose(total, () => ({ count: accounts.length }));
  ext.route('/', () => {
    void ext.render(
      'main',
      ui.stack({}, [
        ui.heading({ text: 'Storage accounts', level: 1 }),
        ui.table({ id: 'list', columns: [{ key: 'id', label: 'Name' }, { key: 'tier', label: 'Tier' }], rows: accounts }),
        ui.link({ id: 'first', text: 'Open media', href: '/storage/instances/media' }),
        ui.link({ id: 'docs', text: 'Documentation', href: 'https://docs.example.com/storage' }),
        ui.button({ id: 'who', label: 'Who am I?', onClick: ext.action(async () => void ext.notify(`Hello ${((await ext.call('portal.getUser')) as { name: string }).name}`)) }),
        ui.button({ id: 'go', label: 'Go to logs', onClick: ext.action(() => void ext.navigate('instances/logs')) }),
        ui.button({ id: 'ask', label: 'Delete…', onClick: ext.action(() => void ext.open({ kind: 'dialog', title: 'Delete?', content: ui.button({ label: 'Yes, delete', onClick: ext.action(() => ext.notify('Deleted')) }) })) }),
        ui.button({ id: 'off', label: 'Not now', disabled: true, onClick: ext.action(() => ext.notify('never')) }),
      ]),
    );
    return { title: 'Storage accounts' };
  });
  ext.route('/instances/:id', ({ params }) => {
    const account = accounts.find((item) => item.id === params.id);
    if (!account) return { status: 'notFound', message: `There is no account called ${params.id}.` };
    void ext.render(
      'main',
      ui.stack({}, [
        ui.heading({ text: account.id, level: 1 }),
        ui.text({ id: 'saved', text: `Saved ${saved} times` }),
        ui.form(
          {
            id: 'settings',
            schema: { type: 'object', required: ['tier'], properties: { tier: { enum: ['Hot', 'Cool'] }, contact: { type: 'string', format: 'email' } } },
            onSubmit: ext.action(({ values }: { values: { tier: string; contact?: string } }) => {
              if (values.contact?.endsWith('@example.com')) return { errors: { contact: 'Use a real address' } };
              account.tier = values.tier;
              saved++;
              void ext.update('main', 'saved', { text: `Saved ${saved} times` });
              return { ok: true };
            }),
          },
          [ui.select({ name: 'tier', label: 'Tier', value: account.tier, options: [{ value: 'Hot', label: 'Hot' }, { value: 'Cool', label: 'Cool' }] }), ui.textInput({ name: 'contact', label: 'Contact' })],
        ),
      ]),
    );
    return { title: account.id, breadcrumbs: [{ label: account.id }] };
  });
  ext.partial('/instances/:id/card', ({ params }) => (params.id === 'secret' ? { status: 'forbidden', message: 'Not yours.' } : ui.text({ text: `Card for ${params.id}` })));
}

const manifest = { mount: '/storage', methods: [total], permits: { embed: { '/instances/:id/card': ['billing'] } } };

let portal: TestPortal;
const make = (more: Partial<Parameters<typeof createTestPortal>[0]> = {}) =>
  (portal = createTestPortal({ extension: { id: 'storage', manifest, start }, methods: { 'portal.getUser': () => ({ name: 'Ada' }) }, ...more }));
afterEach(() => portal?.close());

describe('a test portal', () => {
  it('routes a URL to the extension and shows what it drew', async () => {
    make();
    const outcome = await portal.goto('/storage');
    expect(outcome).toMatchObject({ notFound: false, extensionId: 'storage', title: 'Storage accounts' });
    expect(outcome.status).toBeUndefined();
    expect(portal.url).toBe('/storage');
    expect(portal.screen.get({ type: 'sdux.heading' }).props.text).toBe('Storage accounts');
    // Text is found wherever a node holds it: here in a table's rows.
    expect(portal.screen.get('Cool').id).toBe('list');
    expect(portal.screen.has(/^Open/)).toBe(true);
    expect(portal.screen.query('Nope')).toBeUndefined();
    expect(portal.violations).toEqual([]);
  });

  it('says what is on screen when a query finds nothing, or too much', async () => {
    make();
    await portal.goto('/storage');
    expect(() => portal.screen.get('Missing')).toThrow(/Nothing matches "Missing"\. On screen:\nsdux\.stack\n  sdux\.heading text="Storage accounts" level=1/);
    expect(() => portal.screen.get({ type: 'sdux.button' })).toThrow(/4 nodes match/);
    expect(portal.screen.print()).toContain('sdux.button#who label="Who am I?" onClick=<action>');
  });

  it('reports how a route ended when there is no page', async () => {
    make();
    expect(await portal.goto('/storage/instances/nope')).toMatchObject({ notFound: true, status: 'notFound', message: 'There is no account called nope.' });
    expect(await portal.goto('/elsewhere')).toMatchObject({ notFound: true, status: 'notFound' });
    expect(portal.history).toEqual(['/storage/instances/nope', '/elsewhere']);
  });

  it('fires actions, and lets the extension call the portal and notify the user', async () => {
    make();
    await portal.goto('/storage');
    await portal.screen.get('Who am I?').click();
    expect(portal.notifications).toMatchObject([{ extensionId: 'storage', message: 'Hello Ada' }]);
    await expect(portal.screen.get('Not now').click()).rejects.toThrow(/is disabled/);
    await expect(portal.screen.get({ type: 'sdux.heading' }).fire('onClick')).rejects.toThrow(/has no action in "onClick"/);
  });

  it('goes where the extension asks, and where links lead', async () => {
    make();
    await portal.goto('/storage');
    await portal.screen.get('Go to logs').click();
    expect(portal.url).toBe('/storage/instances/logs');
    expect(portal.outcome).toMatchObject({ title: 'logs', breadcrumbs: [{ label: 'logs' }] });
    await portal.goto('/storage');
    expect(await portal.screen.get('Open media').follow()).toMatchObject({ kind: 'internal', url: '/storage/instances/media' });
    expect(portal.screen.get({ type: 'sdux.heading' }).props.text).toBe('media');
    // A link out of the portal is recorded, not followed.
    await portal.goto('/storage');
    expect((await portal.screen.get('Documentation').follow()).kind).toBe('external');
    expect(portal.external).toEqual([{ extensionId: 'storage', url: 'https://docs.example.com/storage' }]);
    expect(portal.url).toBe('/storage');
  });

  it('drives a form the way a portal does: checked first, then sent', async () => {
    make();
    await portal.goto('/storage/instances/media');
    const form = portal.screen.form();
    expect(form.fields).toEqual(['tier', 'contact']);
    expect(form.values()).toEqual({ tier: 'Hot' });
    expect(form.isRequired('tier')).toBe(true);
    // The portal's own check stops this one; the extension never hears of it.
    expect(await form.fill({ tier: 'Cool', contact: 'not an address' }).submit()).toEqual({ sent: false, accepted: false });
    expect(Object.keys(form.errors())).toEqual(['contact']);
    expect(portal.screen.get({ id: 'saved' }).props.text).toBe('Saved 0 times');
    // This one is sent, and the extension refuses it with a message for the field.
    expect(await form.set('contact', 'ada@example.com').submit()).toMatchObject({ sent: true, accepted: false });
    expect(form.error('contact')).toBe('Use a real address');
    // And this one it takes.
    expect(await form.set('contact', 'ada@lovelace.org').submit()).toMatchObject({ sent: true, accepted: true, result: { ok: true } });
    expect(portal.screen.get({ id: 'saved' }).props.text).toBe('Saved 1 times');
    expect(() => form.set('nope', 1)).toThrow(/has no field "nope"\. It has: tier, contact/);
  });

  it('shows overlays the extension opens', async () => {
    make();
    await portal.goto('/storage');
    await portal.screen.get('Delete…').click();
    const dialog = portal.overlay();
    expect(dialog).toMatchObject({ kind: 'dialog', title: 'Delete?', extensionId: 'storage' });
    await (await dialog.screen.find('Yes, delete')).click();
    expect(portal.notifications.at(-1)?.message).toBe('Deleted');
    dialog.dismiss();
    expect(portal.overlays()).toEqual([]);
    expect(() => portal.overlay()).toThrow(/No overlay is open/);
  });

  it('calls the extension’s methods as the portal, under their contracts', async () => {
    make();
    expect(await portal.call(total)).toEqual({ count: 2 });
    expect(await portal.call('storage.total')).toEqual({ count: 2 });
  });

  it('embeds a partial as another extension would, grants included', async () => {
    make();
    const card = await portal.embed('/instances/media/card', { as: 'billing' });
    expect(card.tree?.props).toMatchObject({ status: 'ready', extension: 'storage' });
    expect(card.get('Card for media').owner).toBe('storage');
    expect((await portal.embed('/instances/secret/card', { as: 'billing' })).tree?.props).toMatchObject({ status: 'forbidden', message: 'Not yours.' });
    // Nobody else was permitted, so for them the host refuses before the extension is asked.
    await expect(portal.embed('/instances/media/card', { as: 'stranger' })).rejects.toThrow();
    await expect(portal.embed('/instances/media/card', { as: 'storage' })).rejects.toThrow(/one of the test's own extensions/);
  });

  it('records what the host refused', async () => {
    make({
      extension: {
        id: 'storage',
        start(ext) {
          ext.route('/', async () => {
            await ext.render('main', { type: 'sdux.button', props: { label: 7 } }).catch(() => undefined);
          });
        },
      },
    });
    await portal.goto('/storage');
    expect(portal.violations).toHaveLength(1);
    expect(portal.violations[0]).toMatchObject({ extensionId: 'storage', method: 'sdux.render' });
    expect(portal.screen.tree).toBeUndefined();
    expect(portal.screen.print()).toBe('(nothing)');
  });

  it('runs stand-ins for the extensions it works with', async () => {
    make({
      extension: {
        id: 'storage',
        manifest: { requires: { embed: ['access:/for/:id'], call: ['access.roles'] } },
        start(ext) {
          ext.route('/', async () => {
            const roles = (await ext.call('access.roles')) as string[];
            await ext.render('main', ui.stack({}, [ui.text({ text: `Roles: ${roles.join(', ')}` }), ui.partial({ id: 'slot', extension: 'access', route: '/for/media' })]));
          });
        },
      },
      others: [
        {
          id: 'access',
          manifest: { permits: { embed: { '/for/:id': ['storage'] }, call: { roles: ['storage'] } } },
          start(ext) {
            ext.expose('roles', () => ['Owner', 'Reader']);
            ext.partial('/for/:id', ({ params }) => ui.button({ label: `Grant on ${params.id}`, onClick: ext.action(() => ext.notify('Granted')) }));
          },
        },
      ],
    });
    await portal.goto('/storage');
    expect(portal.screen.has('Roles: Owner, Reader')).toBe(true);
    const grant = await portal.screen.find('Grant on media');
    // Inside the slot, things belong to the extension that filled it.
    expect(grant.owner).toBe('access');
    await grant.click();
    expect(portal.notifications).toMatchObject([{ extensionId: 'access', message: 'Granted' }]);
  });

  it('runs an entry file as it is, handing its connect() the channel', async () => {
    const entry = vi.fn(async () => {
      // What an extension's main file does.
      const ext = await connect();
      ext.route('/', () => void ext.render('main', ui.text({ text: `I am ${ext.id}` })));
    });
    make({ extension: { id: 'whole', load: () => void entry() } });
    await portal.goto('/whole');
    expect(portal.screen.has('I am whole')).toBe(true);
    // The channel was for that one connect() only.
    await expect(connect({ timeoutMs: 10 })).rejects.toThrow(/no parent window/);
  });

  it('fails the test when the extension fails to start', async () => {
    make({ extension: { id: 'broken', start: () => Promise.reject(new Error('could not reach the database')) } });
    await expect(portal.load()).rejects.toThrow(/could not reach the database/);
    make({ extension: { id: 'silent', load: () => undefined } });
    await expect(portal.load()).rejects.toThrow(/did not call connect\(\) while it loaded/);
    expect(() => make({ extension: { id: 'neither' } })).toThrow(/needs a start function or a load function/);
  });

  it('waits for what has not happened yet', async () => {
    make({
      extension: {
        id: 'slow',
        start(ext) {
          ext.route('/', () => {
            void ext.render('main', ui.text({ id: 'state', text: 'Loading' }));
            setTimeout(() => void ext.update('main', 'state', { text: 'Ready' }), 30);
          });
        },
      },
    });
    await portal.goto('/slow');
    expect(portal.screen.has('Loading')).toBe(true);
    expect((await portal.screen.find('Ready')).id).toBe('state');
    await expect(portal.screen.find('Never', { timeoutMs: 20 })).rejects.toThrow(/Nothing matches "Never"/);
  });
});
