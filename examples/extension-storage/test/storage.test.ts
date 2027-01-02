// How an extension's owner tests it: against a real host, in this process.
// No browser and no portal; this runs wherever `vitest` does.
//
// The extension is run from its entry file, exactly as a portal would start
// it. The manifests are the ones the registry would hand a portal.
import { createTestPortal, type TestManifest, type TestPortal } from '@sduxio/testing';
import { lookupIdentities } from '../../portal-shared/asks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const storage: TestManifest = { requires: { embed: ['access:/resources/:type/:id/assignments'] } };
const access: TestManifest = { permits: { embed: { '/resources/:type/:id/assignments': ['storage'] } } };

let portal: TestPortal;
// Each test gets the extension from scratch: its entry file runs again, with its data as it starts out.
beforeEach(() => vi.resetModules());
afterEach(() => {
  expect(portal.violations).toEqual([]);
  portal.close();
});

const alone = () => (portal = createTestPortal({ extension: { id: 'storage', manifest: storage, load: () => import('../src/main') } }));
const withAccess = () =>
  (portal = createTestPortal({
    extension: { id: 'storage', manifest: storage, load: () => import('../src/main') },
    asks: [lookupIdentities],
    others: [{ id: 'access', manifest: access, load: () => import('../../extension-access/src/main') }],
  }));

describe('the storage extension', () => {
  it('lists the accounts, and opens one when its row is chosen', async () => {
    alone();
    expect(await portal.goto('/storage')).toMatchObject({ title: 'Storage accounts' });
    const table = portal.screen.get({ id: 'instances' });
    expect((table.props.rows as { name: string }[]).map((row) => row.name)).toEqual(['media', 'backups', 'logs', 'payroll', 'archive']);

    await table.fire('onRowSelect', { row: { name: 'backups' } });
    expect(portal.url).toBe('/storage/instances/backups');
    expect(portal.outcome).toMatchObject({ title: 'backups', breadcrumbs: [{ label: 'backups' }] });
    expect(portal.screen.has('Replication: ZRS')).toBe(true);
  });

  it('gives every section of an account its own address', async () => {
    alone();
    await portal.goto('/storage/instances/media');
    const page = portal.screen.get({ type: 'sdux.page' });
    expect(page.props).toMatchObject({ title: 'media', subtitle: 'Storage account · West Europe', menu: { active: 'overview' } });
    expect((page.props.menu as { items: { href: string }[] }).items.map((item) => item.href)).toEqual(['instances/media', 'instances/media/configuration', 'instances/media/access']);

    expect(await portal.goto('/storage/instances/media/configuration')).toMatchObject({ title: 'Configuration · media', breadcrumbs: [{ label: 'media' }, { label: 'Configuration' }] });
    // Others get to an account by the name this extension gave its pages.
    expect(await portal.host.findLink({ extension: 'storage', type: 'account.access', params: { id: 'media' } })).toMatchObject({ url: '/storage/instances/media/access' });
  });

  it('saves a configuration, and refuses one that breaks its own rule', async () => {
    alone();
    await portal.goto('/storage/instances/backups/configuration');
    const form = portal.screen.form();
    expect(form.values()).toEqual({ replication: 'ZRS', tier: 'cool', minimumTls: '1.3', publicAccess: false });

    // A rule only the extension knows: the portal sends the values, and the extension answers for a field.
    expect(await form.fill({ publicAccess: true, minimumTls: '1.2' }).submit()).toMatchObject({ sent: true, accepted: false });
    expect(form.errors()).toEqual({ minimumTls: 'Public accounts need TLS 1.3' });
    expect(portal.notifications).toEqual([]);

    expect(await form.fill({ minimumTls: '1.3', replication: 'GRS' }).submit()).toMatchObject({ sent: true, accepted: true });
    expect(portal.notifications).toMatchObject([{ message: 'Saved configuration for backups', level: 'success' }]);
    await portal.goto('/storage/instances/backups');
    expect(portal.screen.has('Replication: GRS')).toBe(true);
    expect(portal.screen.has('Public access: allowed')).toBe(true);
  });

  it('says why a page cannot be shown, and leaves the portal to draw that', async () => {
    alone();
    expect(await portal.goto('/storage/instances/nope')).toMatchObject({ status: 'notFound', message: 'There is no storage account called “nope”. It may have been deleted.' });
    expect(await portal.goto('/storage/instances/payroll')).toMatchObject({ status: 'forbidden', message: 'Only the finance team can open “payroll”.' });
    // A backend that does not answer the first time, and does the second.
    expect(await portal.goto('/storage/instances/archive')).toMatchObject({ status: 'error', message: 'The Southeast Asia region did not answer in time.' });
    expect(await portal.goto('/storage/instances/archive')).toMatchObject({ title: 'archive' });
    expect((await portal.goto('/storage/instances/archive')).status).toBeUndefined();
  });

  it('stands on its own when the access application is not in the portal', async () => {
    alone();
    await portal.goto('/storage/instances/media/access');
    expect(portal.screen.get({ id: 'no-access' }).props).toMatchObject({ kind: 'notFound', title: 'Access control is not available' });
    expect(portal.screen.has({ type: 'sdux.partial' })).toBe(false);
  });

  it('follows the access application as it goes', async () => {
    withAccess();
    await portal.goto('/storage/instances/media/access');
    expect(portal.screen.has({ type: 'sdux.partial' })).toBe(true);
    portal.host.unregister('access');
    await portal.screen.find({ id: 'no-access' });
    expect(portal.screen.has({ type: 'sdux.partial' })).toBe(false);
  });

  it('shows the access application’s card when it is there, and never sees inside it', async () => {
    withAccess();
    await portal.goto('/storage/instances/media/access');
    const slot = portal.screen.get({ type: 'sdux.partial' });
    expect(slot.owner).toBe('storage');
    // What is in the slot is the other extension's: its text, its table, its button.
    const add = await slot.within.find('Add people');
    expect(add.owner).toBe('access');
    expect(slot.within.has('For account “media”, shown inside “storage”.')).toBe(true);
    const rows = () => slot.within.get({ id: 'assignments' }).props.rows as { who: string; role: string }[];
    expect(rows()).toMatchObject([{ who: 'Ada Lovelace', role: 'Owner' }]);

    // It asks the portal for people. Here the test stands in for the user, and then changes its mind.
    const cancelled = add.click();
    (await portal.waitFor(() => portal.ask())).dismiss();
    await cancelled;
    expect(rows()).toHaveLength(1);

    const clicked = add.click();
    const ask = await portal.waitFor(() => portal.ask());
    expect(ask).toMatchObject({ name: 'lookupIdentities', askedBy: 'access', params: { multiple: true, kinds: ['user', 'group'], reason: 'Choose who can read account media' } });
    ask.answer([
      { id: 'u-ada', displayName: 'Ada Lovelace', kind: 'user' }, // has access already
      { id: 'u-grace', displayName: 'Grace Hopper', kind: 'user' },
    ]);
    await clicked;
    await portal.waitFor(() => expect(rows()).toMatchObject([{ who: 'Ada Lovelace', role: 'Owner' }, { who: 'Grace Hopper', role: 'Reader' }]));

    // What the other extension will not show is its to say, and the page still stands.
    await portal.goto('/storage/instances/logs/access');
    await portal.waitFor(() => expect(portal.screen.get({ type: 'sdux.partial' }).props).toMatchObject({ status: 'forbidden', message: 'Only an owner can see who has access to “logs”.' }));
  });
});
