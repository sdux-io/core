import { ui } from '@sduxio/components';
import { defineAsk } from '@sduxio/core';
import type { SduxExtension } from '@sduxio/core/extension';
import { afterEach, expect, it } from 'vitest';
import { createTestPortal, type TestPortal } from '../src';

const pickPeople = defineAsk({ name: 'pickPeople', params: { type: 'object', properties: { max: { type: 'integer' } } }, result: { type: 'array', items: { type: 'string' } } });

function start(ext: SduxExtension): void {
  const add = async () => {
    const { dismissed, value } = await ext.portal.ask(pickPeople, { max: 2 });
    await ext.notify(dismissed ? 'Nobody added' : `Added ${value.join(' and ')}`);
  };
  ext.route('/', () => void ext.render('main', ui.button({ id: 'add', label: 'Add people', onClick: ext.action(add) })));
}

let portal: TestPortal;
afterEach(() => portal.close());

it('lets the test answer, or not, what the extension asks the portal', async () => {
  portal = createTestPortal({ extension: { id: 'access', start }, asks: [pickPeople] });
  await portal.goto('/access');
  expect(() => portal.ask()).toThrow(/Nothing is being asked/);

  // The click is not over until the ask is.
  let clicked = portal.screen.get('Add people').click();
  const ask = await portal.waitFor(() => portal.ask());
  expect(ask).toMatchObject({ name: 'pickPeople', askedBy: 'access', params: { max: 2 } });
  expect(() => ask.answer([7])).toThrow(/not an answer to "pickPeople"/);
  ask.answer(['Ada', 'Grace']);
  await clicked;
  expect(portal.notifications.at(-1)?.message).toBe('Added Ada and Grace');
  expect(portal.asks()).toEqual([]);

  clicked = portal.screen.get('Add people').click();
  (await portal.waitFor(() => portal.ask())).dismiss();
  await clicked;
  expect(portal.notifications.at(-1)?.message).toBe('Nobody added');
  expect(portal.violations).toEqual([]);
});
