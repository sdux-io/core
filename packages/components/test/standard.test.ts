import { ComponentCatalog, ErrorCode, type SduxNode } from '@sduxio/core';
import { connect, type SduxExtension } from '@sduxio/core/extension';
import { createHost, FormController, type SduxHost } from '@sduxio/core/host';
import { createMemoryConnector } from '@sduxio/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { standard, standardDefinitions, STANDARD_COMPONENT_TYPES, ui } from '../src';

describe('the standard vocabulary', () => {
  it('has a definition and a builder for every type', () => {
    expect(STANDARD_COMPONENT_TYPES).toHaveLength(19);
    expect(new Set(STANDARD_COMPONENT_TYPES).size).toBe(19);
    expect(Object.keys(ui).sort()).toEqual(Object.keys(standard).sort());
    for (const type of STANDARD_COMPONENT_TYPES) expect(type.startsWith('sdux.')).toBe(true);
  });

  it('accepts what the builders produce and says what is wrong with what they would not', () => {
    const catalog = new ComponentCatalog(standardDefinitions);
    const action = { $action: 'billing.go' };
    catalog.check(
      ui.stack({ gap: 'md' }, [
        ui.heading({ text: 'Invoices', level: 2 }),
        ui.tabs({ active: 'a', onSelect: action }, [ui.tab({ id: 'a', label: 'A' }, [ui.text({ text: 'hello' })])]),
        ui.form({ id: 'f', onSubmit: action, schema: { type: 'object' } }, [
          ui.textInput({ name: 'name', label: 'Name', visibleWhen: { required: ['plan'] } }),
          ui.select({ name: 'plan', options: [{ value: 'a', label: 'A' }] }),
          ui.checkbox({ name: 'news', label: 'News' }),
          ui.numberInput({ name: 'seats', min: 1 }),
        ]),
        ui.card({ title: 'Totals' }, [ui.table({ columns: [{ key: 'id', label: 'Id' }], rows: [{ id: 1 }], onRowSelect: action })]),
        ui.link({ text: 'More', href: 'more' }),
        ui.alert({ text: 'Saved', level: 'success' }),
        ui.divider(),
        ui.partial({ extension: 'crm', route: '/card' }),
      ]),
    );

    const problem = (node: SduxNode) => {
      try {
        catalog.check(ui.stack({}, [node]));
      } catch (error) {
        expect(error).toMatchObject({ code: ErrorCode.InvalidTree });
        return (error as Error).message;
      }
      return undefined;
    };
    expect(problem({ type: 'sdux.button' })).toBe('sdux.button: prop "label" is required (at $.children[0])');
    expect(problem({ type: 'sdux.heading', props: { text: 'x', level: 4 } })).toMatch(/prop "level" must be one of the allowed values/);
    expect(problem({ type: 'sdux.select', props: { name: 'plan', options: [{ value: 'a' }] } })).toMatch(/prop "options.0.label" is required/);
    expect(problem({ type: 'sdux.text', props: { text: 'x' }, children: [ui.divider()] })).toMatch(/sdux.text: takes no children/);
    expect(problem(ui.tabs({}, [ui.text({ text: 'not a tab' })]))).toMatch(/sdux.tabs: cannot contain "sdux.text"; its children must be sdux.tab/);
    expect(problem({ type: 'sdux.partial', props: { extension: 'crm' } })).toMatch(/sdux.partial: prop "route" is required/);
  });

  it('tells a form where each field keeps its value', () => {
    const components = new ComponentCatalog(standardDefinitions);
    const form = ui.form({}, [
      ui.textInput({ name: 'name', value: 'Ada' }),
      ui.textInput({ name: 'city' }),
      ui.checkbox({ name: 'news', label: 'News', checked: true }),
      ui.checkbox({ name: 'terms', label: 'Terms' }),
    ]);
    // An unticked checkbox is `false`; an empty text input is unset.
    expect(new FormController(form, { components }).getValues()).toEqual({ name: 'Ada', news: true, terms: false });
  });
});

describe('a host offering the standard vocabulary', () => {
  let host: SduxHost;
  afterEach(() => host.destroy());

  it('advertises it and checks what extensions send', async () => {
    let ext: SduxExtension | undefined;
    host = createHost({
      surfaces: ['main'],
      heartbeat: false,
      components: standardDefinitions,
      connector: createMemoryConnector(async (transport) => {
        ext = await connect({ transport });
      }),
    });
    host.register({ id: 'billing', script: 'https://billing.example.com/extension.js' });
    await host.load('billing');
    await vi.waitFor(() => expect(ext).toBeDefined());

    expect(ext!.host.components).toEqual(STANDARD_COMPONENT_TYPES);
    expect(ext!.supports('sdux.table')).toBe(true);
    await ext!.render('main', ui.button({ id: 'go', label: 'Go' }));
    await expect(ext!.update('main', 'go', { variant: 'huge' as never })).rejects.toMatchObject({ code: ErrorCode.InvalidTree });
    expect(host.getTree('billing', 'main')?.props).toEqual({ label: 'Go' });
  });
});
