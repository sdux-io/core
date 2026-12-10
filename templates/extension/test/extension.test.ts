// The extension against a real host, in this process: no browser, no portal.
import { createTestPortal, type TestPortal } from '@sduxio/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { start } from '../src/extension';

let portal: TestPortal;
beforeEach(() => {
  portal = createTestPortal({ extension: { id: 'projects', start } });
});
afterEach(() => {
  // Nothing the extension sent had to be refused.
  expect(portal.violations).toEqual([]);
  portal.close();
});

describe('projects', () => {
  it('lists the projects and opens one', async () => {
    expect(await portal.goto('/projects')).toMatchObject({ title: 'Projects' });
    const table = portal.screen.get({ id: 'projects' });
    expect(table.props.rows).toEqual([
      { id: 'apollo', name: 'Apollo', owner: 'Ada' },
      { id: 'hermes', name: 'Hermes', owner: 'Grace' },
    ]);

    await table.fire('onRowSelect', { row: { id: 'hermes' } });
    expect(portal.url).toBe('/projects/hermes');
    expect(portal.outcome).toMatchObject({ title: 'Hermes', breadcrumbs: [{ label: 'Hermes' }] });

    await portal.screen.get('All projects').follow();
    expect(portal.url).toBe('/projects');
  });

  it('saves a change, and answers for a rule only it knows', async () => {
    await portal.goto('/projects/hermes');
    const form = portal.screen.form();
    expect(form.values()).toEqual({ name: 'Hermes', owner: 'Grace' });

    // Too short: the portal stops this one itself, from the schema.
    expect(await form.fill({ name: 'H' }).submit()).toMatchObject({ sent: false });

    // Taken: only the extension can know.
    expect(await form.fill({ name: 'apollo' }).submit()).toMatchObject({ sent: true, accepted: false });
    expect(form.errors()).toEqual({ name: 'Another project has this name' });

    expect(await form.fill({ name: 'Hermes II' }).submit()).toMatchObject({ accepted: true });
    expect(portal.notifications).toMatchObject([{ message: 'Saved Hermes II', level: 'success' }]);
  });

  it('says so when a project does not exist', async () => {
    expect(await portal.goto('/projects/nope')).toMatchObject({ notFound: true, message: 'There is no project called “nope”.' });
  });
});
