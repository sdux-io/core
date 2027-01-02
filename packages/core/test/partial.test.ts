import { afterEach, describe, expect, it } from 'vitest';
import { ErrorCode, findNode, type SduxNode } from '../src';
import { connect, type SduxExtension } from '../src/extension';
import { ui } from './ui';
import { FormController, createHost, type ExtensionManifest, type SduxHost } from '../src/host';
import { createMemoryConnector } from '../src/testing';

type Boot = (ext: SduxExtension) => void | Promise<void>;

let host: SduxHost;
const extensions: Record<string, SduxExtension> = {};
afterEach(() => host.destroy());

function start(boots: Record<string, Boot>, manifests: Partial<Record<string, Partial<ExtensionManifest>>> = {}, options = {}) {
  host = createHost({
    surfaces: ['main'],
    heartbeat: false,
    connector: createMemoryConnector(async (transport, manifest) => {
      const ext = await connect({ transport });
      extensions[manifest.id] = ext;
      await boots[manifest.id]?.(ext);
    }),
    ...options,
  });
  for (const id of Object.keys(boots)) host.register({ id, script: `https://${id}.example.com/extension.js`, ...manifests[id] });
}

/** Resolves with the first render of billing's main surface that satisfies `accept`. */
function rendered(accept: (tree: SduxNode) => boolean): Promise<SduxNode> {
  return new Promise((resolve) => {
    const off = host.on('render', ({ extensionId, surface, tree }) => {
      if (extensionId !== 'billing' || surface !== 'main' || !accept(tree)) return;
      off();
      resolve(tree);
    });
  });
}
const status = (tree: SduxNode, id = 'slot') => findNode(tree, id)?.props?.status;
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

const embedsCrm = {
  billing: { requires: { embed: ['crm:*'] } },
  crm: {
    permits: {
      embed: { '/customers/:id/card': ['billing'], '/fine': ['billing'], '/broken': ['billing'], '/unimplemented': ['billing'], '/secret': ['billing'], '/gone': ['billing'] },
    },
  },
};
const page = (route: string) =>
  ui.stack({ context: { billingSecret: 'b-1' } }, [ui.partial({ id: 'slot', extension: 'crm', route })]);

describe('partials', () => {
  it('splices another extension’s tree into the slot and routes its actions to it', async () => {
    const calls: unknown[] = [];
    const disposed: string[] = [];
    start(
      {
        billing: (ext) => ext.render('main', page('/customers/42/card?compact=1')),
        crm: (ext) => {
          const note = (event: unknown, _params: unknown, context: unknown) => {
            calls.push({ event, context });
            return ext.update(surfaceOf42, 'name', { text: 'Contoso (noted)' });
          };
          let surfaceOf42 = '';
          ext.partial('/customers/:id/card', ({ params, query, surface, embedder, onDispose }) => {
            surfaceOf42 = surface;
            onDispose(() => disposed.push(params.id));
            return ui.card({ context: { customer: params.id, embedder, compact: query.compact } }, [
              ui.text({ id: 'name', text: 'Contoso' }),
              ui.button({ id: 'note', label: 'Note', onClick: ext.action(note) }),
            ]);
          });
        },
      },
      embedsCrm,
    );
    expect(host.status('crm')).toBe('registered');
    const loading = rendered((tree) => status(tree) === 'loading');
    const ready = rendered((tree) => status(tree) === 'ready');
    await host.load('billing');

    expect(findNode(await loading, 'slot')!.children).toEqual([]);
    const tree = await ready;
    expect(host.status('crm')).toBe('active'); // loaded on demand
    const slot = findNode(tree, 'slot')!;
    expect(slot.props).toEqual({ extension: 'crm', route: '/customers/42/card?compact=1', status: 'ready' });
    expect(findNode(tree, 'name')!.props!.text).toBe('Contoso');

    // The action belongs to crm and carries crm's context only: billing's did not cross the boundary.
    const onClick = findNode(tree, 'note')!.props!.onClick as { $action: string; context: unknown };
    expect(onClick.$action.startsWith('crm.')).toBe(true);
    expect(onClick.context).toEqual({ customer: '42', embedder: 'billing', compact: '1' });
    await expect(host.invoke('billing', onClick as never)).rejects.toMatchObject({ code: ErrorCode.Forbidden });

    const updated = rendered((next) => findNode(next, 'name')?.props?.text === 'Contoso (noted)');
    await host.invoke('crm', onClick as never, null);
    await updated; // crm updated its partial; billing's page was re-emitted
    expect(calls).toEqual([{ event: null, context: { customer: '42', embedder: 'billing', compact: '1' } }]);

    // The embedder cannot reach inside the slot.
    await expect(extensions.billing!.update('main', 'name', { text: 'hijacked' })).rejects.toMatchObject({
      code: ErrorCode.InvalidParams,
    });

    // Removing the slot tells crm, and its surface stops existing.
    await extensions.billing!.render('main', ui.text({ text: 'gone' }));
    await settle();
    expect(disposed).toEqual(['42']);
    await expect(extensions.crm!.update(surfaceOf(tree), 'name', { text: 'late' })).rejects.toMatchObject({
      code: ErrorCode.UnknownSurface,
    });
  });

  // crm's private surface id is not exposed in the tree; the first one issued is predictable in a test.
  const surfaceOf = (_tree: SduxNode) => 'partial:1';

  it('keeps a slot across re-renders and remounts it when the route changes', async () => {
    const served: string[] = [];
    start(
      {
        billing: (ext) => ext.render('main', page('/customers/1/card')),
        crm: (ext) => {
          ext.partial('/customers/:id/card', ({ params }) => {
            served.push(params.id);
            return ui.text({ id: 'who', text: `customer ${params.id}` });
          });
        },
      },
      embedsCrm,
    );
    const first = rendered((tree) => status(tree) === 'ready');
    await host.load('billing');
    await first;

    const again = rendered((tree) => status(tree) === 'ready');
    await extensions.billing!.render('main', page('/customers/1/card'));
    expect(findNode(await again, 'who')!.props!.text).toBe('customer 1');
    expect(served).toEqual(['1']); // not asked again

    const switched = rendered((tree) => findNode(tree, 'who')?.props?.text === 'customer 2');
    await extensions.billing!.update('main', 'slot', { route: '/customers/2/card' });
    await switched;
    expect(served).toEqual(['1', '2']);
  });

  it('needs both sides to agree, per partial', async () => {
    start(
      { billing: () => {}, crm: () => {}, nosy: () => {}, picky: () => {} },
      {
        billing: { requires: { embed: ['crm:/customers/:id/card', 'crm:/customers/admin/card', 'crm:/public'] } },
        nosy: { requires: { embed: ['crm:*'] } },
        picky: {}, // permitted by crm, but never asked
        crm: {
          permits: {
            embed: {
              '/customers/:id/card': ['billing', 'picky'],
              '/customers/admin/card': ['picky'], // more specific, and not for billing
              '/public': '*',
            },
          },
        },
      },
    );
    await Promise.all([host.load('billing'), host.load('nosy'), host.load('picky')]);
    await settle();
    const embed = (who: string, route: string) =>
      extensions[who]!.render('main', { type: 'sdux.partial', props: { extension: 'crm', route } });
    const refused = (message: string) => ({ code: ErrorCode.Forbidden, message });

    await expect(embed('billing', '/customers/7/card')).resolves.toBeUndefined();
    await expect(embed('billing', '/public')).resolves.toBeUndefined();
    await expect(embed('nosy', '/public')).resolves.toBeUndefined(); // "*" admits anyone who requires it
    // The most specific pattern decides, so a general grant does not open a narrower partial.
    await expect(embed('billing', '/customers/admin/card')).rejects.toMatchObject(
      refused('"crm" does not permit "billing" to embed "/customers/admin/card"'),
    );
    await expect(embed('nosy', '/customers/7/card')).rejects.toMatchObject(
      refused('"crm" does not permit "nosy" to embed "/customers/:id/card"'),
    );
    await expect(embed('picky', '/customers/7/card')).rejects.toMatchObject(
      refused('"picky" does not require "crm:/customers/:id/card"'),
    );
    await expect(embed('billing', '/secret')).rejects.toMatchObject(refused('"crm" offers no partial at "/secret"'));
  });

  it('reports requirements nobody satisfies', () => {
    start(
      { billing: () => {}, crm: () => {} },
      {
        billing: {
          requires: {
            embed: ['crm:/card', 'crm:/private', 'crm:/nope', 'ghost:*'],
            call: ['crm.lookup', 'crm.purge', 'crm.missing', 'ghost.thing'],
          },
        },
        crm: { permits: { embed: { '/card': ['billing'], '/private': ['other'] }, call: { lookup: '*', purge: [] } } },
      },
    );
    expect(host.unmetRequirements()).toEqual([
      { extensionId: 'billing', kind: 'embed', requirement: 'crm:/private', reason: 'not-permitted' },
      { extensionId: 'billing', kind: 'embed', requirement: 'crm:/nope', reason: 'not-offered' },
      { extensionId: 'billing', kind: 'embed', requirement: 'ghost:*', reason: 'unknown-extension' },
      { extensionId: 'billing', kind: 'call', requirement: 'crm.purge', reason: 'not-permitted' },
      { extensionId: 'billing', kind: 'call', requirement: 'crm.missing', reason: 'not-offered' },
      { extensionId: 'billing', kind: 'call', requirement: 'ghost.thing', reason: 'unknown-extension' },
    ]);
    const script = 'https://x.example.com/extension.js';
    expect(() => host.register({ id: 'a', script, requires: { embed: ['crm/card'] } })).toThrow(/<extension>:<pattern>/);
    expect(() => host.register({ id: 'a', script, requires: { call: ['crm'] } })).toThrow(/<extension>.<method>/);
    expect(() => host.register({ id: 'a', script, permits: { embed: { card: '*' } } })).toThrow(/start with/);
    expect(() => host.register({ id: 'a', script, permits: { call: { x: 'everyone' as never } } })).toThrow(/list of extension ids/);
  });

  it('refuses malformed, self-referencing and unknown targets', async () => {
    start({ billing: () => {}, crm: () => {}, nosy: () => {} }, embedsCrm);
    await Promise.all([host.load('billing'), host.load('nosy')]);
    await settle();
    const attempt = (who: string, props: Record<string, unknown>) =>
      extensions[who]!.render('main', { type: 'sdux.partial', props: props as never });

    await expect(attempt('nosy', { extension: 'crm', route: '/fine' })).rejects.toMatchObject({ code: ErrorCode.Forbidden });
    await expect(attempt('billing', { extension: 'ghost', route: '/x' })).rejects.toMatchObject({ code: ErrorCode.Forbidden });
    await expect(attempt('billing', { extension: 'billing', route: '/x' })).rejects.toMatchObject({ code: ErrorCode.InvalidTree });
    await expect(attempt('billing', { extension: 'crm', route: 'relative' })).rejects.toMatchObject({ code: ErrorCode.InvalidTree });
    await expect(attempt('billing', { extension: 'crm' })).rejects.toMatchObject({ code: ErrorCode.InvalidTree });
    expect(host.getTree('billing', 'main')).toBeUndefined();
    expect(host.status('crm')).toBe('registered'); // a refused embed never starts the target
  });

  it('costs the slot and not the page when the other extension is missing, and fills it once it arrives', async () => {
    const crm = { id: 'crm', script: 'https://crm.example.com/extension.js', ...embedsCrm.crm };
    const card = (ext: SduxExtension) => void ext.partial('/fine', () => ui.text({ id: 'in', text: 'From crm' }));
    const boots: Record<string, Boot> = {
      billing: (ext) => ext.render('main', ui.stack({}, [ui.text({ id: 'own', text: 'Mine' }), ui.partial({ id: 'slot', extension: 'crm', route: '/fine' })])),
    };
    start(boots, embedsCrm);
    const violations: unknown[] = [];
    host.on('violation', (violation) => violations.push(violation));
    const first = rendered(() => true);
    await host.load('billing');
    const tree = await first;
    expect(findNode(tree, 'own')).toBeDefined();
    expect(findNode(tree, 'slot')!.props).toMatchObject({ status: 'notFound', error: 'Extension "crm" is not in this portal' });

    boots.crm = card;
    const filled = rendered((next) => status(next) === 'ready');
    host.register(crm);
    expect(findNode(await filled, 'in')?.props?.text).toBe('From crm');

    // Gone again, and back as a version that no longer permits it.
    const gone = rendered((next) => status(next) === 'notFound');
    host.unregister('crm');
    expect(findNode(await gone, 'own')).toBeDefined();
    const refused = rendered((next) => status(next) === 'forbidden');
    host.register({ ...crm, permits: {} });
    expect(findNode(await refused, 'in')).toBeUndefined();
    expect(violations).toEqual([]);
  });

  it('still refuses a missing extension that the manifest does not require', async () => {
    start({ billing: () => {} }, { billing: { requires: { embed: ['crm:/fine', 'other:*'] } } });
    await host.load('billing');
    await expect.poll(() => extensions.billing).toBeDefined();
    const ext = extensions.billing!;
    await settle();
    await expect(ext.render('main', page('/secret'))).rejects.toMatchObject({ code: ErrorCode.Forbidden });
    await expect(ext.render('main', page('/fine'))).resolves.toBeUndefined();
  });

  it('contains failures to the slot', async () => {
    start(
      {
        billing: (ext) =>
          ext.render(
            'main',
            ui.stack({}, [
              ui.text({ id: 'own', text: 'billing content' }),
              // Permitted in the manifest, but crm's code never registered it.
              ui.partial({ id: 'missing', extension: 'crm', route: '/unimplemented' }),
              ui.partial({ id: 'broken', extension: 'crm', route: '/broken' }),
              ui.partial({ id: 'fine', extension: 'crm', route: '/fine' }),
              ui.partial({ id: 'secret', extension: 'crm', route: '/secret' }),
              ui.partial({ id: 'gone', extension: 'crm', route: '/gone' }),
            ]),
          ),
        crm: (ext) => {
          ext.partial('/fine', () => ui.text({ text: 'ok' }));
          ext.partial('/broken', () => {
            throw new Error('boom');
          });
          // It can say why there is nothing to show, and what to tell the user.
          ext.partial('/secret', () => ({ status: 'forbidden', message: 'Ask an owner for access.' }));
          ext.partial('/gone', () => ({ notFound: true, message: 'This customer was merged into another.' }));
        },
      },
      embedsCrm,
    );
    const done = rendered((tree) => ['missing', 'broken', 'fine', 'secret', 'gone'].every((id) => status(tree, id) !== 'loading'));
    await host.load('billing');
    const tree = await done;
    expect([status(tree, 'missing'), status(tree, 'broken'), status(tree, 'fine')]).toEqual(['notFound', 'error', 'ready']);
    expect(findNode(tree, 'secret')!.props).toMatchObject({ status: 'forbidden', message: 'Ask an owner for access.' });
    expect(findNode(tree, 'gone')!.props).toMatchObject({ status: 'notFound', message: 'This customer was merged into another.' });
    expect(findNode(tree, 'missing')!.props).not.toHaveProperty('message');
    expect(findNode(tree, 'own')!.props!.text).toBe('billing content');

    // The serving extension dies: its slots fail in place and the page survives.
    const failed = rendered((next) => status(next, 'fine') === 'error');
    host.unload('crm');
    const after = await failed;
    expect(findNode(after, 'fine')!.children).toEqual([]);
    expect(findNode(after, 'own')!.props!.text).toBe('billing content');
    expect(host.status('billing')).toBe('active');

    // It comes back: the slots are requested again without the embedder doing anything.
    const recovered = rendered((next) => status(next, 'fine') === 'ready' && status(next, 'broken') === 'error');
    await host.load('crm');
    expect(findNode(await recovered, 'fine')!.children![0]!.props!.text).toBe('ok');
  });

  it('allows nesting up to a limit', async () => {
    const nest = (target: string) => (ext: SduxExtension) => {
      ext.partial('/p', () => ui.stack({}, [ui.text({ text: ext.id }), ui.partial({ id: `to-${target}`, extension: target, route: '/p' })]));
    };
    start(
      {
        billing: (ext) => ext.render('main', ui.partial({ id: 'slot', extension: 'a', route: '/p' })),
        a: nest('b'),
        b: nest('a'), // a cycle, stopped by the depth limit
      },
      {
        billing: { requires: { embed: ['a:/p'] } },
        a: { requires: { embed: ['b:/p'] }, permits: { embed: { '/p': ['billing', 'b'] } } },
        b: { requires: { embed: ['a:/p'] }, permits: { embed: { '/p': ['a'] } } },
      },
      { maxPartialDepth: 2 },
    );
    // billing → a (depth 1) → b (depth 2) → a would be depth 3: b's render is refused, so that slot errors.
    const done = rendered((tree) => status(tree, 'to-b') === 'error');
    await host.load('billing');
    const tree = await done;
    expect(status(tree)).toBe('ready');
    expect(findNode(tree, 'to-b')!.props!.error).toMatch(/nested too deeply/);
  });

  it('is a form boundary', () => {
    const form = ui.form({ id: 'f' }, [
      ui.textInput({ name: 'mine' }),
      { type: 'sdux.partial', props: { extension: 'crm', route: '/x', status: 'ready' }, children: [ui.textInput({ name: 'theirs' })] },
    ]);
    expect(new FormController(form).fieldNames).toEqual(['mine']);
  });
});
