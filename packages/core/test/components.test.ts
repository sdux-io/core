import { afterEach, describe, expect, it, vi } from 'vitest';
import { ComponentCatalog, ErrorCode, coreDefinitions, defineComponent, type SduxAction, type SduxNode } from '../src';
import { builder, connect, h, type SduxExtension } from '../src/extension';
import { createHost, FormController, type HostOptions, type SduxHost } from '../src/host';
import { createMemoryConnector } from '../src/testing';

const chart = defineComponent<{ points: number[]; kind?: 'line' | 'bar'; onSelect?: SduxAction }>({
  type: 'acme.chart',
  version: 2,
  props: { type: 'object', required: ['points'], properties: { points: { type: 'array', items: { type: 'number' } }, kind: { enum: ['line', 'bar'] } } },
  events: { onSelect: { type: 'object', properties: { index: { type: 'number' } }, required: ['index'] } },
  children: 'none',
});

// What any provider of components does: declare contracts of its own. Nothing here is from the standard set.
const button = defineComponent<{ label: string; size?: 'small' | 'large'; onPress?: SduxAction }>({
  type: 'acme.button',
  props: { type: 'object', required: ['label'], properties: { label: { type: 'string' }, size: { enum: ['small', 'large'] } } },
  events: { onPress: { type: 'null' } },
  children: 'none',
});
const steps = defineComponent({ type: 'acme.steps', children: ['acme.step'] });
const toggle = defineComponent<{ name: string; on?: boolean }>({
  type: 'acme.toggle',
  props: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, on: { type: 'boolean' } } },
  field: { value: 'on', default: false },
});

describe('component definitions', () => {
  it('refuse a malformed definition when it is declared', () => {
    expect(() => defineComponent({ type: 'chart' })).toThrow(/namespace\.component/);
    expect(() => defineComponent({ type: 'acme.chart', version: 0 })).toThrow(/version/);
    expect(() => defineComponent({ type: 'acme.chart', children: ['tab'] as never })).toThrow(/children/);
    expect(() => defineComponent({ type: 'acme.chart', field: { value: '' } })).toThrow(/field/);
    expect(() => new ComponentCatalog([chart, 'acme.chart'])).toThrow(/more than once/);
  });

  it('accept what their builders produce and say what is wrong with what they would not', () => {
    const catalog = new ComponentCatalog([...coreDefinitions, chart, button, steps]);
    const action = { $action: 'billing.go' };
    catalog.check(
      h('acme.page', {}, [
        builder(button)({ label: 'Go', size: 'large', onPress: action }),
        builder(chart)({ id: 'sales', points: [1, 2], kind: 'bar', onSelect: action }),
        h('acme.steps', {}, [h('acme.step', { title: 'One' })]),
        h('sdux.form', { onSubmit: action }, [h('acme.input', { name: 'n' })]),
        h('sdux.partial', { extension: 'crm', route: '/card' }),
        h('other.thing', { anything: true }), // no definition: left alone
      ]),
    );

    const problem = (node: SduxNode) => {
      try {
        catalog.check(h('acme.page', {}, [node]));
      } catch (error) {
        expect(error).toMatchObject({ code: ErrorCode.InvalidTree });
        return (error as Error).message;
      }
      return undefined;
    };
    expect(problem({ type: 'acme.button' })).toBe('acme.button: prop "label" is required (at $.children[0])');
    expect(problem({ type: 'acme.button', props: { label: 7 } })).toBe('acme.button: prop "label" must be a string (at $.children[0])');
    expect(problem({ type: 'acme.button', props: { label: 'x', size: 'huge' } })).toMatch(/prop "size" must be one of the allowed values/);
    expect(problem({ type: 'acme.button', props: { label: 'x', onPress: 'go' } })).toMatch(/prop "onPress" must be an action/);
    expect(problem({ type: 'acme.button', props: { label: 'x' }, children: [h('acme.icon')] })).toMatch(/acme.button: takes no children/);
    expect(problem(h('acme.steps', {}, [h('acme.button', { label: 'x' })]))).toMatch(/acme.steps: cannot contain "acme.button"; its children must be acme.step/);
    expect(problem({ type: 'acme.chart', props: { points: ['a'] } })).toMatch(/acme.chart: prop "points.0" must be a number/);
    expect(problem({ type: 'sdux.partial', props: { extension: 'crm' } })).toMatch(/sdux.partial: prop "route" is required/);
    // Props a definition does not mention are fine: contracts can grow.
    expect(problem({ type: 'acme.button', props: { label: 'x', icon: 'star' } })).toBeUndefined();
  });

  it('let a component say how it holds a form value', () => {
    const form = h('sdux.form', {}, [
      h('acme.toggle', { name: 'alerts', on: true }),
      h('acme.toggle', { name: 'digest' }),
      h('acme.input', { name: 'email', value: 'a@b.example' }), // no definition: its `value` prop
      h('acme.input', { name: 'phone' }),
    ]);
    const components = new ComponentCatalog([toggle]);
    expect(new FormController(form, { components }).getValues()).toEqual({ alerts: true, digest: false, email: 'a@b.example' });
    // Without the definitions a form only knows about `value`.
    expect(new FormController(form).getValues()).toEqual({ email: 'a@b.example' });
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
    host.register({ id: 'billing', script: 'https://billing.example.com/extension.js' });
    await host.load('billing');
    await vi.waitFor(() => expect(ext).toBeDefined());
    return ext!;
  }

  it('tells extensions which types and versions it offers', async () => {
    const billing = await start({ components: [button, chart, 'acme.legacy'] });
    expect(billing.host.components).toEqual(['acme.button', 'acme.chart', 'acme.legacy']);
    expect(billing.host.componentVersions).toEqual({ 'acme.button': 1, 'acme.chart': 2 });
    expect(billing.supports('acme.chart')).toBe(true);
    expect(billing.supports('acme.chart', 2)).toBe(true);
    expect(billing.supports('acme.chart', 3)).toBe(false);
    expect(billing.supports('acme.legacy')).toBe(true);
    expect(billing.supports('acme.legacy', 2)).toBe(false);
    expect(billing.supports('acme.map')).toBe(false);
  });

  it('refuses a render or update that breaks a contract, and keeps what was on screen', async () => {
    const billing = await start({ components: [button] });
    await billing.render('main', h('acme.button', { id: 'go', label: 'Go' }));
    await expect(billing.render('main', { type: 'acme.button', id: 'go' })).rejects.toMatchObject({
      code: ErrorCode.InvalidTree,
      message: 'acme.button: prop "label" is required (at $)',
    });
    await expect(billing.update('main', 'go', { size: 'huge' })).rejects.toMatchObject({ code: ErrorCode.InvalidTree });
    expect(host.getTree('billing', 'main')?.props).toEqual({ label: 'Go' });
    await billing.update('main', 'go', { size: 'large' });
    expect(host.getTree('billing', 'main')?.props).toEqual({ label: 'Go', size: 'large' });
  });

  it('can report instead of refusing', async () => {
    const billing = await start({ components: [button], invalidComponents: 'warn' });
    const violations: string[] = [];
    host.on('violation', ({ error }) => violations.push(error.message));
    await billing.render('main', { type: 'acme.button', id: 'go' });
    expect(host.getTree('billing', 'main')?.type).toBe('acme.button');
    expect(violations).toEqual(['acme.button: prop "label" is required (at $)']);
  });
});
