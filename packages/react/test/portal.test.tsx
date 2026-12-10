// @vitest-environment jsdom
import { standardDefinitions, ui } from '@sduxio/components';
import { defineComponent, type AnyComponentDefinition } from '@sduxio/core';
import { connect, type SduxExtension } from '@sduxio/core/extension';
import { createHost, type ExtensionManifest, type SduxHost } from '@sduxio/core/host';
import { createMemoryConnector } from '@sduxio/core/testing';
import { act, useEffect, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SduxOverlayContent,
  SduxProvider,
  SduxSurface,
  standardComponents,
  useSduxChannel,
  useSduxExtensions,
  useSduxOverlays,
  useSduxRoute,
  type SduxComponent,
  type SduxComponents,
} from '../src';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Boot = (ext: SduxExtension) => void | Promise<void>;

let host: SduxHost;
let root: Root;
let page: HTMLElement;
const extensions: Record<string, SduxExtension> = {};

beforeEach(() => {
  page = document.body.appendChild(document.createElement('div'));
  root = createRoot(page);
});
afterEach(() => {
  act(() => root.unmount());
  page.remove();
  host.destroy();
});

async function start(boots: Record<string, Boot>, manifests: Record<string, Partial<ExtensionManifest>> = {}, extra: (string | AnyComponentDefinition)[] = []) {
  for (const id of Object.keys(extensions)) delete extensions[id];
  host = createHost({
    surfaces: ['main'],
    heartbeat: false,
    components: [...standardDefinitions, ...extra],
    overlays: { dialog: true },
    connector: createMemoryConnector(async (transport, manifest) => {
      const ext = await connect({ transport });
      await boots[manifest.id]?.(ext);
      extensions[manifest.id] = ext;
    }),
  });
  for (const id of Object.keys(boots)) host.register({ id, script: `https://${id}.example.com/extension.js`, ...manifests[id] });
  for (const id of Object.keys(boots)) {
    await host.load(id);
    await vi.waitFor(() => expect(extensions[id]).toBeDefined());
  }
}

function show(children: ReactNode, components?: SduxComponents) {
  act(() =>
    root.render(
      <SduxProvider host={host} {...(components ? { components } : {})}>
        {children}
      </SduxProvider>,
    ),
  );
}
/** Let the host, the extension and React all settle. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
const find = <T extends HTMLElement = HTMLElement>(selector: string) => page.querySelector<T>(selector)!;
const click = (selector: string) => act(() => find(selector).click());
function type(selector: string, value: string) {
  const input = find<HTMLInputElement>(selector);
  // React tracks the value it last set, so go through the element's own setter as a real keystroke would.
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
  act(() => void input.dispatchEvent(new Event('input', { bubbles: true })));
}

describe('a React portal', () => {
  it('draws a surface, sends actions back and follows updates without losing the page', async () => {
    await start({
      billing: async (ext) => {
        let count = 0;
        const add = async (_event: null, params: { by: number }) => {
          count += params.by;
          await ext.update('main', 'count', { text: `Count: ${count}` });
        };
        await ext.render(
          'main',
          ui.stack({ id: 'page' }, [ui.text({ id: 'count', text: 'Count: 0' }), ui.button({ id: 'add', label: 'Add two', onClick: ext.action(add, { by: 2 }) })]),
        );
      },
    });
    show(<SduxSurface extension="billing" empty={<p>nothing</p>} />);
    expect(find('[data-sdux-id="count"]').textContent).toBe('Count: 0');
    const stack = find('[data-sdux-id="page"]');
    const button = find('[data-sdux-id="add"]');

    click('[data-sdux-id="add"]');
    await settle();
    expect(find('[data-sdux-id="count"]').textContent).toBe('Count: 2');
    // The same elements, updated in place: focus and scroll position survive.
    expect(find('[data-sdux-id="page"]')).toBe(stack);
    expect(find('[data-sdux-id="add"]')).toBe(button);

    await act(() => extensions.billing!.dispose('main'));
    expect(page.textContent).toBe('nothing');
  });

  it('validates a form in the portal, keeps what was typed across re-renders and shows the extension’s errors', async () => {
    const submitted: unknown[] = [];
    await start({
      billing: async (ext) => {
        const save = ext.action(async (event: { values: { name: string } }) => {
          submitted.push(event.values);
          await ext.render('main', form('Saved once'));
          return event.values.name === 'admin' ? { errors: { name: 'That name is taken' } } : { ok: true };
        });
        const form = (note: string) =>
          ui.stack({}, [
            ui.text({ id: 'note', text: note }),
            ui.form(
              {
                id: 'settings',
                submitLabel: 'Save',
                onSubmit: save,
                schema: { type: 'object', required: ['name'], properties: { name: { type: 'string', minLength: 2 }, plan: { type: 'string' } } },
              },
              [
                ui.textInput({ name: 'name', label: 'Name' }),
                ui.select({ name: 'plan', label: 'Plan', options: [{ value: 'solo', label: 'Solo' }, { value: 'team', label: 'Team' }] }),
                ui.numberInput({ id: 'seats', name: 'seats', label: 'Seats', visibleWhen: { properties: { plan: { const: 'team' } }, required: ['plan'] } }),
              ],
            ),
          ]);
        await ext.render('main', form('Not saved'));
      },
    });
    show(<SduxSurface extension="billing" />);
    await settle();
    expect(find('[data-sdux-id="seats"]')).toBeNull(); // hidden until the plan is "team"

    click('button[type="submit"]');
    expect(find('.field-error:not([hidden])').textContent).toBe('This field is required');
    expect(find('[name="name"]').getAttribute('aria-invalid')).toBe('true');
    expect(submitted).toEqual([]); // an invalid submit never reaches the extension

    type('[name="name"]', 'admin');
    const select = find<HTMLSelectElement>('[name="plan"]');
    select.value = 'team';
    act(() => void select.dispatchEvent(new Event('change', { bubbles: true })));
    type('[name="seats"]', '5');

    click('button[type="submit"]');
    await settle();
    expect(submitted).toEqual([{ name: 'admin', plan: 'team', seats: 5 }]);
    // The extension rendered the whole surface again; the input is as the user left it.
    expect(find('[data-sdux-id="note"]').textContent).toBe('Saved once');
    expect(find<HTMLInputElement>('[name="name"]').value).toBe('admin');
    expect(find<HTMLInputElement>('[name="seats"]').value).toBe('5');
    expect(find('.field-error:not([hidden])').textContent).toBe('That name is taken');
  });

  it('gives a partial to its owner: actions inside it go to the extension that drew it', async () => {
    const heard: string[] = [];
    await start(
      {
        billing: (ext) => ext.render('main', ui.stack({}, [ui.partial({ id: 'slot', extension: 'crm', route: '/card' })])),
        crm: (ext) => {
          const note = ext.action(() => void heard.push('crm'));
          ext.partial('/card', () => ui.button({ id: 'note', label: 'Add note', onClick: note }));
        },
      },
      { billing: { requires: { embed: ['crm:*'] } }, crm: { permits: { embed: { '/card': ['billing'] } } } },
    );
    show(<SduxSurface extension="billing" />);
    await settle();
    expect(find('[data-sdux-id="slot"]').dataset.sduxOwner).toBe('crm');
    click('[data-sdux-id="note"]');
    await settle();
    expect(heard).toEqual(['crm']);
  });

  it('uses the portal’s own components, and contains unknown types and ones that throw', async () => {
    await start(
      {
        billing: (ext) =>
          ext.render(
            'main',
            ui.stack({}, [
              ui.button({ id: 'go', label: 'Go' }),
              { type: 'acme.chart', id: 'chart', props: { points: 3 } },
              { type: 'acme.broken', id: 'broken' },
              { type: 'acme.unknown', id: 'unknown' },
            ]),
          ),
      },
      {},
      ['acme.chart', 'acme.broken'],
    );
    const Fancy: SduxComponent = ({ node, root }) => (
      <button className="fancy" {...root}>
        ★ {String(node.props?.label)}
      </button>
    );
    const Chart: SduxComponent = ({ node, root }) => <figure {...root}>{String(node.props?.points)} points</figure>;
    const Broken: SduxComponent = () => {
      throw new Error('boom');
    };
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    show(<SduxSurface extension="billing" />, { ...standardComponents, 'sdux.button': Fancy, 'acme.chart': Chart, 'acme.broken': Broken });
    quiet.mockRestore();

    expect(find('[data-sdux-id="go"]').className).toBe('fancy');
    expect(find('[data-sdux-id="chart"]').textContent).toBe('3 points');
    expect(page.textContent).toContain('Failed to render: acme.broken');
    expect(find('[data-sdux-id="unknown"]').textContent).toBe('Unsupported component: acme.unknown');
  });

  it('gives a component its end of a channel, for the extension that owns the node', async () => {
    const heard: string[] = [];
    await start(
      {
        billing: (ext) => ext.render('main', ui.stack({}, [ui.partial({ id: 'slot', extension: 'crm', route: '/notes' })])),
        crm: (ext) => {
          const notes = ext.channel({ protocol: 'text', name: 'notes' });
          notes.onOpen(() => notes.send('first line'));
          notes.onMessage((data) => heard.push(data as string));
          ext.partial('/notes', () => ({ type: 'acme.notes', id: 'notes', props: { content: notes.ref } }));
        },
      },
      { billing: { requires: { embed: ['crm:*'] } }, crm: { permits: { embed: { '/notes': ['billing'] } } } },
      [defineComponent({ type: 'acme.notes', channels: { content: { protocol: 'text' } } })],
    );
    const Notes: SduxComponent = ({ node, root }) => {
      const channel = useSduxChannel(node.props?.content);
      const [lines, setLines] = useState<string[]>([]);
      useEffect(() => channel?.subscribe((line) => setLines((all) => [...all, line as string])), [channel]);
      return (
        <button {...root} onClick={() => channel?.send('typed in the portal')}>
          {lines.join('|')}
        </button>
      );
    };
    show(<SduxSurface extension="billing" />, { ...standardComponents, 'acme.notes': Notes });
    await settle();
    expect(find('[data-sdux-id="notes"]').textContent).toBe('first line');
    click('[data-sdux-id="notes"]');
    await settle();
    expect(heard).toEqual(['typed in the portal']);
  });

  it('keeps the portal’s own UI up to date: extensions, the route, and overlays', async () => {
    await start(
      {
        billing: (ext) => {
          ext.route('/', async () => {
            await ext.render('main', ui.button({ id: 'ask', label: 'Ask', onClick: ext.action(() => void ext.open({ kind: 'dialog', title: 'Sure?', content: ui.text({ id: 'question', text: 'Really?' }) })) }));
            return { title: 'Billing' };
          });
        },
      },
      { billing: { mount: '/billing', name: 'Billing' } },
    );
    function Chrome() {
      const extensions = useSduxExtensions();
      const route = useSduxRoute();
      const overlays = useSduxOverlays();
      return (
        <>
          <nav>{extensions.map(({ manifest, status }) => `${manifest.name}: ${status}`).join(', ')}</nav>
          <h1>{route.title ?? (route.pending ? 'Loading' : 'Nowhere')}</h1>
          <main>
            <SduxSurface extension={route.extensionId} />
          </main>
          {overlays.map((overlay) => (
            <section key={overlay.id} data-overlay={overlay.kind} aria-label={overlay.title}>
              <SduxOverlayContent overlay={overlay} />
            </section>
          ))}
        </>
      );
    }
    show(<Chrome />);
    expect(find('nav').textContent).toBe('Billing: active');
    expect(find('h1').textContent).toBe('Nowhere');

    await act(() => host.navigate('/billing'));
    expect(find('h1').textContent).toBe('Billing');

    click('[data-sdux-id="ask"]');
    await settle();
    expect(find('[data-overlay="dialog"]').getAttribute('aria-label')).toBe('Sure?');
    expect(find('[data-sdux-id="question"]').textContent).toBe('Really?');

    act(() => host.closeOverlay(host.overlays()[0]!.id));
    expect(find('[data-overlay]')).toBeNull();

    act(() => host.unload('billing'));
    expect(find('nav').textContent).not.toBe('Billing: active');
  });
});
