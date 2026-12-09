import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, HostMethod, applyPatch, defineComponent, diffTrees, type PatchOp, type SduxNode } from '../src';
import { connect, type SduxExtension } from '../src/extension';
import { createHost, type HostEvents, type HostOptions, type SduxHost } from '../src/host';
import { createMemoryConnector } from '../src/testing';

const node = (id: string | undefined, text: string, children?: SduxNode[]): SduxNode => ({
  type: 'sdux.text',
  ...(id === undefined ? {} : { id }),
  props: { text },
  ...(children ? { children } : {}),
});
const rows = (count: number, change: Record<number, string> = {}) =>
  node('list', 'Rows', Array.from({ length: count }, (_, at) => node(`row-${at}`, change[at] ?? `Row ${at}`)));

/** The patch for a change, checked to give exactly `after` when applied. */
function patch(before: SduxNode, after: SduxNode): PatchOp[] {
  const ops = diffTrees(before, after);
  expect(ops).toBeDefined();
  if (ops!.length > 0) expect(applyPatch(before, ops)).toEqual(after);
  return ops!;
}

describe('diffTrees', () => {
  it('sends nothing for the same tree, and only the node that changed', () => {
    expect(patch(rows(50), rows(50))).toEqual([]);
    expect(patch(rows(50), rows(50, { 7: 'Changed' }))).toEqual([{ op: 'set', id: 'row-7', props: { text: 'Changed' } }]);
  });

  it('keeps the children that are still there when a list changes', () => {
    const before = rows(4);
    const after = node('list', 'Rows', [node('row-3', 'Row 3'), node('new', 'New'), node('row-0', 'Row 0!')]);
    expect(patch(before, after)).toEqual([
      { op: 'replace', id: 'list', node: { type: 'sdux.text', id: 'list', props: { text: 'Rows' }, children: [{ $keep: 'row-3' }, node('new', 'New'), { $keep: 'row-0' }] } },
      { op: 'set', id: 'row-0', props: { text: 'Row 0!' } },
    ]);
  });

  it('sends a changed node that has no id with its nearest ancestor that has one', () => {
    const before = node('page', 'Page', [node('card', 'Card', [node(undefined, 'old')]), node('other', 'Other')]);
    const after = node('page', 'Page', [node('card', 'Card', [node(undefined, 'new')]), node('other', 'Other')]);
    expect(patch(before, after)).toEqual([{ op: 'replace', id: 'card', node: node('card', 'Card', [node(undefined, 'new')]) }]);
  });

  it('drops props and context that are gone, and children that are gone', () => {
    const before: SduxNode = { type: 'sdux.text', id: 'a', props: { text: 'x' }, context: { k: 1 }, children: [node('b', 'b')] };
    expect(patch(before, { type: 'sdux.text', id: 'a', children: [node('b', 'b')] })).toEqual([{ op: 'set', id: 'a' }]);
    expect(patch(before, { type: 'sdux.text', id: 'a', props: { text: 'x' }, context: { k: 1 } })).toEqual([
      { op: 'replace', id: 'a', node: { type: 'sdux.text', id: 'a', props: { text: 'x' }, context: { k: 1 } } },
    ]);
  });

  it('gives up where a patch cannot say it', () => {
    expect(diffTrees(node('a', 'x'), node('b', 'x'))).toBeUndefined();
    expect(diffTrees(node(undefined, 'x'), node(undefined, 'y'))).toBeUndefined();
    expect(diffTrees(node('a', 'x'), { ...node('a', 'x'), type: 'sdux.heading' })).toBeUndefined();
    expect(diffTrees(node('a', 'x', [node('dup', '1'), node('dup', '2')]), node('a', 'y', [node('dup', '1'), node('dup', '2')]))).toBeUndefined();
  });

  it('turns any tree into any other with the same root, whatever changed', () => {
    let seed = 42;
    const random = (below: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % below;
    const grow = (depth: number, used: Set<string>): SduxNode => {
      let id: string | undefined = random(4) === 0 ? undefined : `n${random(30)}`;
      if (id !== undefined && used.has(id)) id = undefined;
      if (id !== undefined) used.add(id);
      const children = depth < 4 && random(3) > 0 ? Array.from({ length: random(4) }, () => grow(depth + 1, used)) : undefined;
      return {
        type: random(5) === 0 ? 'sdux.heading' : 'sdux.text',
        ...(id === undefined ? {} : { id }),
        ...(random(5) === 0 ? {} : { props: { text: `t${random(3)}` } }),
        ...(random(6) === 0 ? { context: { c: random(2) } } : {}),
        ...(children ? { children } : {}),
      };
    };
    const tree = (): SduxNode => ({ ...grow(1, new Set(['root'])), type: 'sdux.stack', id: 'root' });
    let before = tree();
    for (let round = 0; round < 300; round++) {
      const after = tree();
      const kept = JSON.stringify(before);
      patch(before, after);
      expect(JSON.stringify(before)).toBe(kept); // applying never touches the old tree
      before = after;
    }
  });
});

describe('applyPatch', () => {
  const tree = rows(3);
  const refused = (ops: unknown, message: RegExp) => expect(() => applyPatch(tree, ops)).toThrowError(expect.objectContaining({ code: ErrorCode.InvalidParams, message: expect.stringMatching(message) }));

  it('shares what it does not change', () => {
    const after = applyPatch(tree, [{ op: 'set', id: 'row-1', props: { text: 'x' } }]);
    expect(after.children![0]).toBe(tree.children![0]);
    expect(after.children![1]).not.toBe(tree.children![1]);
    expect(tree.children![1]!.props).toEqual({ text: 'Row 1' });
  });

  it('refuses a patch that does not fit', () => {
    refused([], /something in it/);
    refused('nope', /must be a list/);
    refused([{ op: 'set' }], /needs an "id"/);
    refused([{ op: 'move', id: 'row-1' }], /unknown operation "move"/);
    refused([{ op: 'set', id: 'gone' }], /no node "gone"/);
    refused([{ op: 'replace', id: 'row-1', node: { $keep: 'row-1' } }], /cannot be a kept node/);
    // Only what was under the replaced node can be kept, and only once.
    refused([{ op: 'replace', id: 'row-1', node: { type: 'sdux.text', id: 'row-1', children: [{ $keep: 'row-2' }] } }], /nothing to keep as "row-2"/);
    refused([{ op: 'replace', id: 'list', node: { type: 'sdux.text', id: 'list', children: [{ $keep: 'row-2' }, { $keep: 'row-2' }] } }], /nothing to keep as "row-2"/);
    let deep: unknown = { type: 'sdux.text' };
    for (let level = 0; level < 40; level++) deep = { type: 'sdux.text', children: [deep] };
    refused([{ op: 'replace', id: 'list', node: deep }], /nested too deeply/);
    refused(Array.from({ length: 501 }, () => ({ op: 'set', id: 'row-1' })), /too many operations/);
  });
});

describe('patches from live views', () => {
  let host: SduxHost;
  let ext: SduxExtension;
  let renders: HostEvents['render'][] = [];
  const sent: string[] = [];
  afterEach(() => host.destroy());

  async function start(options: Partial<HostOptions> = {}, tamper?: (method: string, params: unknown) => void) {
    renders = [];
    sent.length = 0;
    let ready: SduxExtension | undefined;
    host = createHost({
      surfaces: ['main'],
      heartbeat: false,
      connector: createMemoryConnector(async (transport) => {
        const original = transport.send.bind(transport);
        // Watch what the extension really puts on the wire.
        transport.send = (message) => {
          const { method, params } = message as { method?: string; params?: unknown };
          if (method?.startsWith('sdux.') && method !== HostMethod.Handshake) sent.push(method);
          if (method) tamper?.(method, params);
          original(message);
        };
        ready = await connect({ transport });
      }),
      ...options,
    });
    host.on('render', (event) => renders.push(event));
    host.register({ id: 'billing', script: 'https://billing.example.com/extension.js' });
    await host.load('billing');
    await vi.waitFor(() => expect(ready).toBeDefined());
    ext = ready!;
  }

  it('sends a small change to a large tree as a patch, and the portal gets the whole tree', async () => {
    await start();
    const changed = ext.state<Record<number, string>>({});
    await ext.view('main', () => rows(200, changed.get()));
    changed.set({ 12: 'Paid' });
    await ext.flush();

    expect(sent).toEqual([HostMethod.Render, HostMethod.Patch]);
    expect(renders[1]).toMatchObject({ extensionId: 'billing', surface: 'main', patchedIds: ['row-12'] });
    expect(renders[1]!.tree).toEqual(rows(200, { 12: 'Paid' }));
    expect(host.getTree('billing', 'main')).toEqual(rows(200, { 12: 'Paid' }));
    // The tree the portal was given before is not changed under it.
    expect(renders[0]!.tree).toEqual(rows(200));
  });

  it('sends the whole tree when a patch would not be much smaller, or cannot be made', async () => {
    await start();
    const label = ext.state('a');
    await ext.view('main', () => node('only', label.get()));
    label.set('b');
    await ext.flush();
    const anonymous = ext.state('a');
    await ext.view('main', () => node(undefined, 'Page', [node(undefined, anonymous.get()), ...rows(50).children!]));
    anonymous.set('b');
    await ext.flush();
    expect(sent).toEqual([HostMethod.Render, HostMethod.Render, HostMethod.Render, HostMethod.Render]);
  });

  it('checks the patched tree as it would a render', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const strict = defineComponent({ type: 'sdux.text', props: { type: 'object', properties: { text: { type: 'string', maxLength: 10 } } } });
    await start({ components: [strict] });
    const extra = ext.state<Record<number, unknown>>({});
    await ext.view('main', () => {
      const tree = rows(100);
      for (const [at, props] of Object.entries(extra.get())) tree.children![Number(at)]!.props = props as never;
      return tree;
    });
    const violations: HostEvents['violation'][] = [];
    host.on('violation', (violation) => violations.push(violation));

    // An action aimed at another extension, a prop the contract refuses, an unsafe link.
    for (const props of [{ text: 'x', onClick: { $action: 'other.steal' } }, { text: 'much too long for this' }, { text: 'x', href: 'javascript:alert(1)' }]) {
      extra.set({ 3: props });
      await ext.flush();
    }
    expect(host.getTree('billing', 'main')).toEqual(rows(100));
    expect(renders).toHaveLength(1);
    // Each was refused once, as a patch: the view does not try the same tree again as a render.
    expect(violations.map((violation) => violation.method)).toEqual([HostMethod.Patch, HostMethod.Patch, HostMethod.Patch]);
    expect(violations.map((violation) => violation.error.code)).toEqual([ErrorCode.InvalidTree, ErrorCode.InvalidTree, ErrorCode.InvalidTree]);
    expect(sent).toEqual([HostMethod.Render, HostMethod.Patch, HostMethod.Patch, HostMethod.Patch]);

    extra.set({ 3: { text: 'fine' } });
    await ext.flush();
    expect(host.getTree('billing', 'main')).toEqual(rows(100, { 3: 'fine' }));
    error.mockRestore();
  });

  it('refuses a patch for a surface with nothing on it, or one that is not the extension\'s', async () => {
    await start();
    await expect(ext.call('sdux.patch', { surface: 'main', ops: [{ op: 'set', id: 'x' }] })).rejects.toMatchObject({ code: ErrorCode.InvalidParams, message: /Nothing is rendered/ });
    await expect(ext.call('sdux.patch', { surface: 'elsewhere', ops: [{ op: 'set', id: 'x' }] })).rejects.toMatchObject({ code: ErrorCode.UnknownSurface });
  });

  it('sends the whole tree after ext.update, whose change the view does not know about', async () => {
    await start();
    const changed = ext.state<Record<number, string>>({});
    await ext.view('main', () => rows(100, changed.get()));
    await ext.update('main', 'row-5', { text: 'Updated' });
    changed.set({ 1: 'One' });
    await ext.flush();
    changed.set({ 1: 'One', 2: 'Two' });
    await ext.flush();
    expect(sent).toEqual([HostMethod.Render, HostMethod.Update, HostMethod.Render, HostMethod.Patch]);
    expect(host.getTree('billing', 'main')).toEqual(rows(100, { 1: 'One', 2: 'Two' }));
  });

  it('recovers with a render when the portal refuses a patch', async () => {
    let breakNext = false;
    await start({}, (method, params) => {
      if (method === HostMethod.Patch && breakNext) {
        breakNext = false;
        (params as { ops: { id: string }[] }).ops[0]!.id = 'nowhere';
      }
    });
    const changed = ext.state<Record<number, string>>({});
    await ext.view('main', () => rows(100, changed.get()));
    breakNext = true;
    changed.set({ 4: 'Four' });
    await ext.flush();
    expect(sent).toEqual([HostMethod.Render, HostMethod.Patch, HostMethod.Render]);
    expect(host.getTree('billing', 'main')).toEqual(rows(100, { 4: 'Four' }));
  });

  it('keeps to renders with a portal that does not take patches', async () => {
    await start({}, (method, params) => {
      if (method === HostMethod.Patch) throw new Error('a patch was sent');
      void params;
    });
    (ext.host as { patch?: boolean }).patch = false;
    const changed = ext.state<Record<number, string>>({});
    await ext.view('main', () => rows(100, changed.get()));
    changed.set({ 4: 'Four' });
    await ext.flush();
    expect(sent).toEqual([HostMethod.Render, HostMethod.Render]);
  });
});
