import { createTestPortal, type TestPortal } from '@sduxio/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let portal: TestPortal;
beforeEach(() => vi.resetModules());
afterEach(() => {
  expect(portal.violations).toEqual([]);
  portal.close();
});
const wiki = { id: 'wiki', load: () => import('../src/main') };

it('reads well without ticketing', async () => {
  portal = createTestPortal({ extension: wiki });
  await portal.goto('/wiki');
  expect(portal.screen.get({ id: 'raise' }).props.text).toMatch(/support@example.com/);
  // A portal draws such a link as its text. There is nothing to follow.
  expect(await portal.screen.get('TICK-42').follow()).toMatchObject({ kind: 'missing', reason: 'extension' });
  expect(portal.url).toBe('/wiki');
});

it('links into ticketing when it is there, and stops when it goes', async () => {
  portal = createTestPortal({ extension: wiki, others: [{ id: 'ticketing', load: () => import('../../extension-ticketing/src/main') }] });
  await portal.goto('/wiki');
  await portal.screen.find({ id: 'raise', type: 'sdux.link' });
  expect(await portal.screen.get('TICK-42').follow()).toMatchObject({ kind: 'internal', extensionId: 'ticketing' });
  expect(portal.url).toBe('/ticketing/projects/web/tickets/TICK-42?tab=comments');
  expect(portal.screen.has('Fixed by the next release.')).toBe(true);

  await portal.goto('/wiki');
  await portal.screen.get({ id: 'raise' }).follow();
  expect(portal.screen.form().values()).toEqual({ title: 'Problem with the release' });

  await portal.goto('/wiki');
  portal.host.unregister('ticketing');
  await portal.screen.find({ id: 'raise', type: 'sdux.text' });
});
