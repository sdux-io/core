// @vitest-environment jsdom
import { optional, standardDefinitions, ui } from '@sduxio/components';
import { connect, type SduxExtension } from '@sduxio/core/extension';
import { createHost, type SduxHost } from '@sduxio/core/host';
import { createMemoryConnector } from '@sduxio/core/testing';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createIdentityInput, SduxProvider, SduxSurface, standardComponents, type DirectoryIdentity, type IdentityDirectory } from '../src';

// What its contract asks of it is in conformance.test.tsx. This is how it uses the directory, and the keyboard.

const people: DirectoryIdentity[] = [
  { id: 'u-1', displayName: 'Ada Lovelace', kind: 'user', detail: 'ada@example.com' },
  { id: 'u-2', displayName: 'Adam Smith', kind: 'user', detail: 'adam@example.com' },
  { id: 'g-1', displayName: 'Auditors', kind: 'group' },
];
const search = vi.fn<IdentityDirectory['search']>();
const lookup = vi.fn<IdentityDirectory['lookup']>();
const changed = vi.fn();
const submitted = vi.fn();

let host: SduxHost;
let root: Root;
let page: HTMLElement;
let ext: SduxExtension;

beforeEach(async () => {
  for (const mock of [changed, submitted]) mock.mockReset();
  search.mockReset().mockImplementation(async (text, { kinds }) => people.filter((each) => each.displayName.startsWith(text) && (kinds ?? [each.kind]).includes(each.kind)));
  lookup.mockReset().mockImplementation(async (ids) => people.filter((each) => ids.includes(each.id)));
  page = document.body.appendChild(document.createElement('div'));
  root = createRoot(page);
  host = createHost({
    surfaces: ['main'],
    heartbeat: false,
    components: [...standardDefinitions, optional.identityInput],
    connector: createMemoryConnector(async (transport) => void (ext = await connect({ transport }))),
  });
  host.register({ id: 'wiki', script: 'https://wiki.example.com/extension.js' });
  await host.load('wiki');
  root.render(
    <SduxProvider host={host} components={{ ...standardComponents, 'sdux.identity-input': createIdentityInput({ search, lookup }) }}>
      <SduxSurface extension="wiki" />
    </SduxProvider>,
  );
});
afterEach(() => {
  root.unmount();
  host.destroy();
  page.remove();
});

const show = async (props: Partial<Parameters<typeof ui.identityInput>[0]> = {}) => {
  await ext.render(
    'main',
    ui.form({ id: 'form', onSubmit: ext.action((event) => void submitted(event)) }, [ui.identityInput({ name: 'owners', label: 'Owners', onChange: ext.action((event) => void changed(event)), ...props })]),
  );
  return vi.waitFor(() => {
    const input = page.querySelector<HTMLInputElement>('[role="combobox"]');
    expect(input).not.toBeNull();
    return input!;
  });
};
const type = (input: HTMLInputElement, text: string) => {
  input.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const press = (input: HTMLInputElement, key: string) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  input.dispatchEvent(event);
  return event;
};
const offered = () => [...page.querySelectorAll('[role="option"]')].map((option) => option.textContent);

it('searches once the user pauses, for the kinds asked for, and tells the extension nothing of it', async () => {
  const input = await show({ kinds: ['user'] });
  type(input, 'A');
  type(input, 'Ada');
  await vi.waitFor(() => expect(offered()).toEqual(['Ada Lovelace ada@example.com', 'Adam Smith adam@example.com']));
  expect(search.mock.calls.map(([text, { kinds }]) => [text, kinds])).toEqual([['Ada', ['user']]]);
  expect(changed).not.toHaveBeenCalled();
});

it('can be used from the keyboard, where Enter chooses and does not submit, and Escape closes only the list', async () => {
  const input = await show();
  type(input, 'Ada');
  await vi.waitFor(() => expect(offered()).toHaveLength(2));
  press(input, 'ArrowDown');
  await vi.waitFor(() => expect(page.querySelector('[aria-selected="true"]')?.textContent).toMatch(/^Adam/));
  expect(press(input, 'Enter').defaultPrevented).toBe(true);
  await vi.waitFor(() => expect(changed).toHaveBeenCalledWith({ value: [{ id: 'u-2', displayName: 'Adam Smith', kind: 'user' }] }));
  expect(submitted).not.toHaveBeenCalled();

  type(input, 'Au');
  await vi.waitFor(() => expect(offered()).toEqual(['Auditors ']));
  expect(press(input, 'Escape').defaultPrevented).toBe(true);
  await vi.waitFor(() => expect(input.getAttribute('aria-expanded')).toBe('false'));
  expect(press(input, 'Escape').defaultPrevented).toBe(false); // now it is for the dialog around it
});

it('says so when the directory fails, and shows an id it cannot name as the id', async () => {
  search.mockRejectedValue(new Error('down'));
  lookup.mockRejectedValue(new Error('down'));
  const input = await show({ value: [{ id: 'u-1', displayName: 'The boss' }] });
  await vi.waitFor(() => expect(page.querySelector('[data-identity="u-1"]')?.textContent).toMatch(/^u-1/));
  type(input, 'Ada');
  await vi.waitFor(() => expect(page.textContent).toContain('The directory could not be searched.'));
  expect(lookup).toHaveBeenCalledTimes(1);
});
