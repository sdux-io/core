import { afterEach, describe, expect, it, vi } from 'vitest';
import { ComponentCatalog, ErrorCode, defineComponent, standard, standardDefinitions, STANDARD_COMPONENT_TYPES, type SduxAction, type SduxNode } from '../src';
import { builder, connect, ui, type SduxExtension } from '../src/extension';
import { createHost, type HostOptions, type SduxHost } from '../src/host';
import { createMemoryConnector } from '../src/testing';

const chart = defineComponent<{ points: number[]; kind?: 'line' | 'bar'; onSelect?: SduxAction }>({
  type: 'acme.chart',
  version: 2,
  props: { type: 'object', required: ['points'], properties: { points: { type: 'array', items: { type: 'number' } }, kind: { enum: ['line', 'bar'] } } },
  events: { onSelect: { type: 'object', properties: { index: { type: 'number' } }, required: ['index'] } },
  children: 'none',
});

describe('component definitions', () => {
  it('cover exactly the standard vocabulary', () => {
    expect(standardDefinitions.map((definition) => definition.type).sort()).toEqual([...STANDARD_COMPONENT_TYPES].sort());
  });

  it('refuse a malformed definition when it is declared', () => {
    expect(() => defineComponent({ type: 'chart' })).toThrow(/namespace\.component/);
    expect(() => defineComponent({ type: 'acme.chart', version: 0 })).toThrow(/version/);
    expect(() => defineComponent({ type: 'acme.chart', children: ['tab'] as never })).toThrow(/children/);
    expect(() => new ComponentCatalog([chart, 'acme.chart'])).toThrow(/more than once/);
  });

  it('accept what the builders produce and say what is wrong with what they would not', () => {
    const catalog = new ComponentCatalog([...standardDefinitions, chart]);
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
        ui.table({ columns: [{ key: 'id', label: 'Id' }], rows: [{ id: 1 }], onRowSelect: action }),
        ui.link({ text: 'More', href: 'more' }),
        ui.alert({ text: 'Saved', level: 'success' }),
        ui.divider(),
        ui.partial({ extension: 'crm', route: '/card' }),
        builder(chart)({ id: 'sales', points: [1, 2], kind: 'bar', onSelect: action }),
        { type: 'other.thing', props: { anything: true } }, // no definition: left alone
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
    expect(problem({ type: 'sdux.button', props: { label: 7 } })).toBe('sdux.button: prop "label" must be a string (at $.children[0])');
    expect(problem({ type: 'sdux.heading', props: { text: 'x', level: 4 } })).toMatch(/prop "level" must be one of the allowed values/);
    expect(problem({ type: 'sdux.button', props: { label: 'x', onClick: 'go' } })).toMatch(/prop "onClick" must be an action/);
    expect(problem({ type: 'sdux.select', props: { name: 'plan', options: [{ value: 'a' }] } })).toMatch(/prop "options.0.label" is required/);
    expect(problem({ type: 'sdux.text', props: { text: 'x' }, children: [ui.divider()] })).toMatch(/sdux.text: takes no children/);
    expect(problem(ui.tabs({}, [ui.text({ text: 'not a tab' })]))).toMatch(/sdux.tabs: cannot contain "sdux.text"; its children must be sdux.tab/);
    expect(problem({ type: 'acme.chart', props: { points: ['a'] } })).toMatch(/acme.chart: prop "points.0" must be a number/);
    // Props a definition does not mention are fine: contracts can grow.
    expect(problem({ type: 'sdux.button', props: { label: 'x', icon: 'star' } })).toBeUndefined();
  });
});

describe('a host with component definitions', () => {
  let host: SduxHost;
  let ext: SduxExtension | undefined;
  afterEach(() => host.destroy());

  async function start(options: Partial<HostOptions>) {
    ext = undefined;
    host = createHost({
      surfaces: ['main'],
      heartbeat: false,
      ...options,
      connector: createMemoryConnector(async (transport) => {
        ext = await connect({ transport });
      }),
    });
    host.register({ id: 'billing', entry: 'https://billing.example.com/' });
    await host.load('billing');
    await vi.waitFor(() => expect(ext).toBeDefined());
    return ext!;
  }

  it('tells extensions which types and versions it offers', async () => {
    const billing = await start({ components: [standard.button, chart, 'acme.legacy'] });
    expect(billing.host.components).toEqual(['sdux.button', 'acme.chart', 'acme.legacy']);
    expect(billing.host.componentVersions).toEqual({ 'sdux.button': 1, 'acme.chart': 2 });
    expect(billing.supports('acme.chart')).toBe(true);
    expect(billing.supports('acme.chart', 2)).toBe(true);
    expect(billing.supports('acme.chart', 3)).toBe(false);
    expect(billing.supports('acme.legacy')).toBe(true);
    expect(billing.supports('acme.legacy', 2)).toBe(false);
    expect(billing.supports('acme.map')).toBe(false);
  });

  it('refuses a render or update that breaks a contract, and keeps what was on screen', async () => {
    const billing = await start({ components: standardDefinitions });
    await billing.render('main', ui.button({ id: 'go', label: 'Go' }));
    await expect(billing.render('main', { type: 'sdux.button', id: 'go' })).rejects.toMatchObject({
      code: ErrorCode.InvalidTree,
      message: 'sdux.button: prop "label" is required (at $)',
    });
    await expect(billing.update('main', 'go', { variant: 'huge' })).rejects.toMatchObject({ code: ErrorCode.InvalidTree });
    expect(host.getTree('billing', 'main')?.props).toEqual({ label: 'Go' });
    await billing.update('main', 'go', { variant: 'primary' });
    expect(host.getTree('billing', 'main')?.props).toEqual({ label: 'Go', variant: 'primary' });
  });

  it('can report instead of refusing', async () => {
    const billing = await start({ components: standardDefinitions, invalidComponents: 'warn' });
    const violations: string[] = [];
    host.on('violation', ({ error }) => violations.push(error.message));
    await billing.render('main', { type: 'sdux.button', id: 'go' });
    expect(host.getTree('billing', 'main')?.type).toBe('sdux.button');
    expect(violations).toEqual(['sdux.button: prop "label" is required (at $)']);
  });
});
