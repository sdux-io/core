import { afterEach, describe, expect, it, vi } from 'vitest';
import { findNode, type SduxNode } from '../src';
import { connect, ui, type SduxExtension } from '../src/extension';
import { createHost, type ExtensionManifest, type SduxHost } from '../src/host';
import { createMemoryConnector } from '../src/testing';

type Boot = (ext: SduxExtension) => void | Promise<void>;

let host: SduxHost;
const extensions: Record<string, SduxExtension> = {};
/** Every render the portal was given, as `extension/surface`. */
let renders: string[] = [];
afterEach(() => host.destroy());

async function start(boots: Record<string, Boot>, manifests: Record<string, Partial<ExtensionManifest>> = {}) {
  for (const id of Object.keys(extensions)) delete extensions[id];
  renders = [];
  host = createHost({
    surfaces: ['main', 'side'],
    heartbeat: false,
    overlays: { aside: true },
    connector: createMemoryConnector(async (transport, manifest) => {
      const ext = await connect({ transport });
      await boots[manifest.id]?.(ext);
      extensions[manifest.id] = ext;
    }),
  });
  host.on('render', ({ extensionId, surface }) => renders.push(`${extensionId}/${surface}`));
  for (const id of Object.keys(boots)) host.register({ id, entry: `https://${id}.example.com/`, ...manifests[id] });
  for (const id of Object.keys(boots)) {
    await host.load(id);
    await vi.waitFor(() => expect(extensions[id]).toBeDefined());
  }
}
const text = (tree: SduxNode | undefined, id: string) => findNode(tree!, id)?.props?.text;

describe('live views', () => {
  it('renders a view again when state it read changes, once per batch, and not when nothing changed', async () => {
    await start({ billing: () => {} });
    const ext = extensions.billing!;
    const count = ext.state(0);
    const label = ext.state('Count');
    const unrelated = ext.state('x');
    let built = 0;
    await ext.view('main', () => {
      built++;
      return ui.text({ id: 'out', text: `${label.get()}: ${count.get()}` });
    });
    expect(text(host.getTree('billing', 'main'), 'out')).toBe('Count: 0');

    count.set(1);
    count.update((n) => n + 1);
    label.set('Total');
    await ext.flush();
    expect(text(host.getTree('billing', 'main'), 'out')).toBe('Total: 2');
    expect(built).toBe(2); // three changes, one rebuild
    expect(renders).toEqual(['billing/main', 'billing/main']);

    unrelated.set('y'); // never read by the view
    count.set(2); // same value
    await ext.flush();
    expect(built).toBe(2);

    count.set(5);
    count.set(2); // rebuilt, but the tree is the one already on screen
    await ext.flush();
    expect(built).toBe(3);
    expect(renders).toHaveLength(2);
  });

  it('redraws without being asked, and stops when the surface is rendered another way', async () => {
    await start({ billing: () => {} });
    const ext = extensions.billing!;
    const name = ext.state('Ada');
    const view = await ext.view('main', () => ui.text({ id: 'out', text: name.get() }));

    name.set('Grace'); // no flush: it happens by itself
    await vi.waitFor(() => expect(text(host.getTree('billing', 'main'), 'out')).toBe('Grace'));

    // Data kept somewhere else: say so by hand.
    let external = 'one';
    await ext.view('side', () => ui.text({ id: 'out', text: external }));
    external = 'two';
    (await ext.view('side', () => ui.text({ id: 'out', text: external }))).refresh();
    await ext.flush();
    expect(text(host.getTree('billing', 'side'), 'out')).toBe('two');

    await ext.render('main', ui.text({ id: 'out', text: 'static' }));
    name.set('Lin');
    await ext.flush();
    expect(text(host.getTree('billing', 'main'), 'out')).toBe('static');
    view.dispose(); // harmless after the fact

    // A view that cannot be rendered fails at the call, and does not linger.
    await expect(ext.view('nowhere', () => ui.text({ text: name.get() }))).rejects.toMatchObject({ message: /not available/ });
    name.set('Sam');
    await ext.flush();
  });

  it('keeps every place a live partial is shown in step, including an overlay', async () => {
    const disposed: string[] = [];
    await start(
      {
        billing: (ext) =>
          ext.render('main', ui.stack({}, [ui.partial({ id: 'a', extension: 'crm', route: '/customers/7/card' }), ui.partial({ id: 'b', extension: 'crm', route: '/customers/8/card' })])),
        crm: (ext) => {
          const notes = ext.state<Record<string, number>>({});
          const add = (_event: null, _params: null, context: { customer: string }) =>
            notes.update((all) => ({ ...all, [context.customer]: (all[context.customer] ?? 0) + 1 }));
          ext.partial('/customers/:id/card', ({ params, onDispose, surface }) => {
            onDispose(() => disposed.push(surface));
            // Returning a function makes the partial live.
            return () =>
              ui.stack({ context: { customer: params.id } }, [
                ui.text({ id: 'notes', text: `Notes: ${notes.get()[params.id] ?? 0}` }),
                ui.button({ id: 'add', label: 'Add', onClick: ext.action(add) }),
              ]);
          });
        },
      },
      { billing: { requires: { embed: ['crm:*'] } }, crm: { permits: { embed: { '/customers/:id/card': ['billing'] } } } },
    );
    const slot = (id: string) => findNode(host.getTree('billing', 'main')!, id)!;
    await vi.waitFor(() => expect(text(slot('b'), 'notes')).toBe('Notes: 0'));
    void extensions.billing!.open({ kind: 'aside', extension: 'crm', route: '/customers/7/card' });
    await vi.waitFor(() => expect(host.overlays()[0]?.status).toBe('ready'));

    // Clicked in the aside: the card in the page follows, the other customer's does not change.
    await host.invoke('crm', findNode(host.overlays()[0]!.tree!, 'add')!.props!.onClick as never);
    await vi.waitFor(() => expect(text(slot('a'), 'notes')).toBe('Notes: 1'));
    await vi.waitFor(() => expect(text(host.overlays()[0]!.tree, 'notes')).toBe('Notes: 1'));
    expect(text(slot('b'), 'notes')).toBe('Notes: 0');

    // Closed: that copy stops being drawn; the one in the page carries on.
    host.closeOverlay(host.overlays()[0]!.id);
    await vi.waitFor(() => expect(disposed).toHaveLength(1));
    await host.invoke('crm', findNode(slot('a'), 'add')!.props!.onClick as never);
    await vi.waitFor(() => expect(text(slot('a'), 'notes')).toBe('Notes: 2'));
  });
});
