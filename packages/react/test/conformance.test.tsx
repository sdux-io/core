// @vitest-environment jsdom
import { optional, standardDefinitions } from '@sduxio/components';
import { identityInputConformance, standardConformance } from '@sduxio/components/conformance';
import { conformance, type RendererAdapter } from '@sduxio/core/testing';
import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import { describe, expect, it } from 'vitest';
import { createIdentityInput, SduxChildren, SduxProvider, SduxSurface, standardComponents, useSduxAction, useSduxForm, type SduxComponent, type SduxComponents } from '../src';

/** The whole of what a React portal writes to have its components checked. */
const adapterFor = (components?: SduxComponents): RendererAdapter => ({
  mount(host, extensionId) {
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    root.render(
      <SduxProvider host={host} {...(components ? { components } : {})}>
        <SduxSurface extension={extensionId} />
      </SduxProvider>,
    );
    return {
      container,
      unmount() {
        root.unmount();
        container.remove();
      },
    };
  },
});

describe('standardComponents honour the standard contracts', () => {
  for (const check of conformance(adapterFor(), standardConformance, { components: standardDefinitions })) it(check.name, check.run);
});

const people = [
  { id: 'u-1', displayName: 'Ada Lovelace', kind: 'user', detail: 'ada@example.com' },
  { id: 'u-2', displayName: 'Grace Hopper', kind: 'user', detail: 'grace@example.com' },
] as const;
const identities = [
  { id: 'u-1', displayName: 'Ada Lovelace', kind: 'user' },
  { id: 'u-2', displayName: 'Grace Hopper', kind: 'user' },
] as const;
const identityCases = identityInputConformance({ identities });
const withIdentities = { components: [...standardDefinitions, optional.identityInput] };
const IdentityInput = createIdentityInput({
  search: async (text) => people.filter((each) => each.displayName.includes(text)),
  lookup: async (ids) => people.filter((each) => ids.includes(each.id)),
});

describe('createIdentityInput honours the optional contract', () => {
  for (const check of conformance(adapterFor({ ...standardComponents, 'sdux.identity-input': IdentityInput }), identityCases, withIdentities)) it(check.name, check.run);

  it('and one that fills in the names of ids it was given is caught', async () => {
    // Writes what the directory says back into the form, which would let an extension look people up by guessing ids.
    const Leaky: SduxComponent = function Leaky({ node, root }) {
      const form = useSduxForm();
      useEffect(() => form?.setValue('owners', [identities[0]]), []);
      return <IdentityInput node={node} root={root} disabled={false}>{null}</IdentityInput>;
    };
    const caught = identityCases.filter((test) => test.name.includes('does not tell the extension the name'));
    expect(caught).toHaveLength(1);
    const [check] = conformance(adapterFor({ ...standardComponents, 'sdux.identity-input': Leaky }), caught, withIdentities);
    await expect(check!.run()).rejects.toThrow(/should go back as they came/);
  });
});

// The suite is only worth having if it fails when a renderer gets a contract
// wrong. Each of these breaks one thing and names the case that must object.
describe('the standard cases notice a component that breaks its contract', () => {
  const broken: [fault: string, type: string, component: SduxComponent, caught: string, saying: RegExp][] = [
    [
      'text put on the page as HTML',
      'sdux.text',
      ({ node, root }) => <p {...root} dangerouslySetInnerHTML={{ __html: String(node.props?.text) }} />,
      'text from an extension is shown as text, never as markup',
      /did not show .* as written/,
    ],
    [
      'a click event with the wrong payload',
      'sdux.button',
      function Button({ node, root }) {
        const invoke = useSduxAction();
        return (
          <button type="button" {...root} onClick={() => void invoke(node.props?.onClick, { clicked: true })}>
            {String(node.props?.label)}
          </button>
        );
      },
      'sdux.button reports a click with a null event',
      /should be null/,
    ],
    [
      'a disabled button that still fires',
      'sdux.button',
      function Button({ node, root }) {
        const invoke = useSduxAction();
        return (
          <button type="button" {...root} onClick={() => void invoke(node.props?.onClick, null)}>
            {String(node.props?.label)}
          </button>
        );
      },
      'sdux.button does nothing while disabled',
      /should not be usable/,
    ],
    [
      'tabs that switch by themselves',
      'sdux.tabs',
      function Tabs({ node, root }) {
        const invoke = useSduxAction();
        const tabs = node.children ?? [];
        const [active, setActive] = useState(node.props?.active ?? tabs[0]?.id);
        const shown = tabs.find((tab) => tab.id === active);
        return (
          <div {...root}>
            {tabs.map((tab) => (
              <button key={tab.id} type="button" role="tab" disabled={tab.props?.disabled === true} onClick={() => (setActive(tab.id), void invoke(node.props?.onSelect, { tab: tab.id! }))}>
                {String(tab.props?.label)}
              </button>
            ))}
            {shown && <SduxChildren node={shown} />}
          </div>
        );
      },
      'sdux.tabs reports the tab chosen and waits to be told before switching',
      /must not switch until/,
    ],
    [
      'a row event that leaves out the row',
      'sdux.table',
      function Table({ node, root }) {
        const invoke = useSduxAction();
        const rows = (node.props?.rows ?? []) as Record<string, string | number>[];
        const columns = (node.props?.columns ?? []) as { key: string; label: string }[];
        return (
          <table {...root}>
            <tbody>
              <tr>
                {columns.map((column) => (
                  <th key={column.key}>{column.label}</th>
                ))}
              </tr>
              {rows.map((row, index) => (
                <tr key={index} onClick={() => void invoke(node.props?.onRowSelect, { index: String(index) })}>
                  {Object.values(row).map((cell, at) => (
                    <td key={at}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        );
      },
      'sdux.table reports the row chosen',
      /the event should be \{"index":1,/,
    ],
    [
      'a partial drawn as if it were the page’s own',
      'sdux.partial',
      ({ root, children }) => <div {...root}>{children}</div>,
      'sdux.partial shows the other extension’s content and sends its actions to that extension',
      /expected "noted" to have fired once/,
    ],
  ];

  for (const [fault, type, component, caught, saying] of broken) {
    it(`${fault} fails “${caught}”`, async () => {
      const cases = standardConformance.filter((test) => test.name === caught);
      expect(cases).toHaveLength(1);
      const [check] = conformance(adapterFor({ ...standardComponents, [type]: component }), cases, { components: standardDefinitions });
      await expect(check!.run()).rejects.toThrow(saying);
    });
  }

  it('an event its definition does not allow is reported even when the case did not look at it', async () => {
    const Checkbox: SduxComponent = function Checkbox({ node, root }) {
      const invoke = useSduxAction();
      return (
        <label {...root}>
          <input type="checkbox" defaultChecked={node.props?.checked === true} onChange={(event) => void invoke(node.props?.onChange, { value: event.target.checked })} />
          {String(node.props?.label)}
        </label>
      );
    };
    const [check] = conformance(
      adapterFor({ ...standardComponents, 'sdux.checkbox': Checkbox }),
      [
        {
          name: 'a case that only waits for the event',
          async run(t) {
            await t.render({ type: 'sdux.checkbox', id: 'box', props: { name: 'box', label: 'Box', onChange: t.action('changed') } });
            await t.driver.toggle(t.node('box'));
            await t.fired('changed');
          },
        },
      ],
      { components: standardDefinitions },
    );
    await expect(check!.run()).rejects.toThrow(/sdux\.checkbox sent \{"value":true\} for onChange, which its definition does not allow/);
  });
});
