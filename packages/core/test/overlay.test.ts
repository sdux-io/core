import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, findNode } from '../src';
import { connect, type SduxExtension } from '../src/extension';
import { ui } from './ui';
import { createHost, type ExtensionManifest, type HostOptions, type OverlayState, type SduxHost } from '../src/host';
import { createMemoryConnector } from '../src/testing';

type Boot = (ext: SduxExtension) => void | Promise<void>;

let host: SduxHost;
const extensions: Record<string, SduxExtension> = {};
let shown: OverlayState[] = [];
let closed: { id: string; dismissed: boolean }[] = [];
afterEach(() => host.destroy());

async function start(boots: Record<string, Boot>, manifests: Record<string, Partial<ExtensionManifest>> = {}, options: Partial<HostOptions> = {}) {
  for (const id of Object.keys(extensions)) delete extensions[id];
  shown = [];
  closed = [];
  host = createHost({
    surfaces: ['main'],
    heartbeat: false,
    overlays: { dialog: true, aside: true },
    connector: createMemoryConnector(async (transport, manifest) => {
      const ext = await connect({ transport });
      await boots[manifest.id]?.(ext);
      extensions[manifest.id] = ext;
    }),
    ...options,
  });
  host.on('overlay', (state) => shown.push(state));
  host.on('overlayClosed', ({ id, dismissed }) => closed.push({ id, dismissed }));
  for (const id of Object.keys(boots)) host.register({ id, script: `https://${id}.example.com/extension.js`, ...manifests[id] });
  for (const id of Object.keys(boots)) {
    await host.load(id);
    await vi.waitFor(() => expect(extensions[id]).toBeDefined());
  }
}
/** The latest state of the overlay that is ready, once there is one. */
const ready = () => vi.waitFor(() => {
  const state = shown.at(-1);
  expect(state?.status).toBe('ready');
  return state!;
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

const crmGrants = {
  billing: { requires: { embed: ['crm:/customers/:id/card'] } },
  crm: { permits: { embed: { '/customers/:id/card': ['billing'] } } },
};

describe('overlays', () => {
  it('shows inline content in a dialog and returns what the content closes with', async () => {
    await start({ billing: () => {} });
    const ext = extensions.billing!;
    expect(ext.host.overlays).toEqual(['dialog', 'aside']);

    const opened = ext.open<{ confirmed: boolean }>({
      kind: 'dialog',
      title: 'Delete invoice',
      size: 'sm',
      content: ({ overlay, close }) => {
        expect(overlay).toBe('dialog');
        const confirm = (_event: null, _params: null, context: { invoice: number }) => close({ confirmed: context.invoice === 7 });
        return ui.stack({ context: { invoice: 7 } }, [ui.button({ id: 'yes', label: 'Delete', onClick: ext.action(confirm) })]);
      },
    });
    const state = await ready();
    expect(shown[0]).toMatchObject({ kind: 'dialog', status: 'loading', title: 'Delete invoice', size: 'sm' });
    expect(state).toMatchObject({ extensionId: 'billing', openedBy: 'billing', kind: 'dialog' });
    expect(state.id).toMatch(/^overlay:/);
    // The content is an ordinary tree: its actions carry resolved context.
    expect(findNode(state.tree!, 'yes')!.props!.onClick).toMatchObject({ context: { invoice: 7 } });
    expect(host.overlays()).toHaveLength(1);

    await host.invoke('billing', findNode(state.tree!, 'yes')!.props!.onClick as never);
    expect(await opened).toEqual({ dismissed: false, value: { confirmed: true } });
    expect(closed).toEqual([{ id: state.id, dismissed: false }]);
    expect(host.overlays()).toEqual([]);
  });

  it('lets the content update itself, and the portal or the opener close it', async () => {
    const disposed: string[] = [];
    await start({
      billing: (ext) => {
        ext.partial('/notes/:id', ({ params, surface, onDispose }) => {
          const loading = setTimeout(() => void ext.update(surface, 'body', { text: `Note ${params.id}, loaded` }), 20);
          // Closed before the data arrived: there is no longer a surface to update.
          onDispose(() => {
            clearTimeout(loading);
            disposed.push(surface);
          });
          return ui.text({ id: 'body', text: 'Loading…' });
        });
      },
    });
    const ext = extensions.billing!;
    const aside = ext.open({ kind: 'aside', route: '/notes/4' });
    await vi.waitFor(() => expect(findNode(shown.at(-1)!.tree!, 'body')!.props!.text).toBe('Note 4, loaded'));
    const { id } = shown.at(-1)!;

    host.closeOverlay(id); // the user pressed Escape
    expect(await aside).toEqual({ dismissed: true });
    await vi.waitFor(() => expect(disposed).toEqual([id]));
    await expect(ext.update(id, 'body', { text: 'too late' })).rejects.toMatchObject({ code: ErrorCode.UnknownSurface });

    const again = ext.open({ kind: 'aside', route: '/notes/5' });
    await ready();
    await again.close();
    expect(await again).toEqual({ dismissed: false });
    const missing = ext.open({ kind: 'aside', route: '/missing' });
    await vi.waitFor(() => expect(shown.at(-1)!.status).toBe('notFound'));
    await missing.close();
  });

  it('opens another extension’s partial only with a grant, and its own without one', async () => {
    const seen: unknown[] = [];
    await start(
      {
        billing: () => {},
        crm: (ext) => {
          ext.partial('/customers/:id/card', ({ params, embedder, overlay, close }) => {
            seen.push({ id: params.id, embedder, overlay });
            return ui.button({ id: 'pick', label: 'Pick', onClick: ext.action(() => close({ picked: params.id })) });
          });
          ext.partial('/private', () => ui.text({ text: 'crm only' }));
        },
        other: () => {},
      },
      crmGrants,
    );
    const picker = extensions.billing!.open({ kind: 'dialog', extension: 'crm', route: '/customers/42/card' });
    const state = await ready();
    expect(state).toMatchObject({ extensionId: 'crm', openedBy: 'billing' });
    expect(seen).toEqual([{ id: '42', embedder: 'billing', overlay: 'dialog' }]);
    // The button belongs to crm, so the portal invokes it there.
    await host.invoke('crm', findNode(state.tree!, 'pick')!.props!.onClick as never);
    expect(await picker).toEqual({ dismissed: false, value: { picked: '42' } });

    const refused = { code: ErrorCode.Forbidden };
    await expect(extensions.billing!.open({ kind: 'dialog', extension: 'crm', route: '/private' })).rejects.toMatchObject(refused);
    await expect(extensions.other!.open({ kind: 'dialog', extension: 'crm', route: '/customers/1/card' })).rejects.toMatchObject(refused);
    await expect(extensions.other!.open({ kind: 'dialog', extension: 'nobody', route: '/x' })).rejects.toMatchObject(refused);
    // Its own partial, never offered to anyone, is fine.
    const own = extensions.crm!.open({ kind: 'dialog', route: '/private' });
    await ready();
    // Someone unrelated cannot close it.
    await expect(extensions.other!.call('sdux.close', { overlay: shown.at(-1)!.id })).rejects.toMatchObject(refused);
    await own.close();
  });

  it('refuses kinds the portal does not draw and enforces limits', async () => {
    await start({ billing: () => {} }, {}, { overlays: { dialog: { max: 2 } } });
    const ext = extensions.billing!;
    expect(ext.host.overlays).toEqual(['dialog']);
    const content = ui.text({ text: 'hi' });
    await expect(ext.open({ kind: 'aside', content })).rejects.toMatchObject({ code: ErrorCode.Forbidden });
    await expect(ext.open({ kind: 'popup' as never, content })).rejects.toMatchObject({ code: ErrorCode.InvalidParams });
    await expect(ext.open({ kind: 'dialog', route: 'relative' })).rejects.toMatchObject({ code: ErrorCode.InvalidParams });

    const first = ext.open({ kind: 'dialog', content });
    const second = ext.open({ kind: 'dialog', content, title: 'x'.repeat(500) });
    await vi.waitFor(() => expect(host.overlays().map((state) => state.status)).toEqual(['ready', 'ready']));
    expect(host.overlays()[1]!.title).toHaveLength(200);
    await expect(ext.open({ kind: 'dialog', content })).rejects.toMatchObject({ code: ErrorCode.Forbidden, message: /at most 2/ });
    await second.close();
    await ext.open({ kind: 'dialog', content }).close();
    await first.close();
  });

  it('only lets an extension that is on screen open one, and closes overlays on any navigation', async () => {
    await start({ billing: (ext) => ext.route('/', () => {}), crm: (ext) => ext.route('/', () => {}) });
    await host.navigate('/billing');
    const content = ui.text({ text: 'hi' });
    await expect(extensions.crm!.open({ kind: 'dialog', content })).rejects.toMatchObject({ code: ErrorCode.Forbidden, message: /on screen/ });

    const dialog = extensions.billing!.open({ kind: 'dialog', content });
    await ready();
    await host.navigate('/crm');
    expect(await dialog).toEqual({ dismissed: true });
    expect(host.overlays()).toEqual([]);

    // Within the same extension too.
    await host.navigate('/billing');
    const aside = extensions.billing!.open({ kind: 'aside', content });
    await ready();
    await host.navigate('/billing/elsewhere');
    expect(await aside).toEqual({ dismissed: true });
    expect(closed.map((entry) => entry.dismissed)).toEqual([true, true]);
  });

  it('does not time out an action that is waiting on its dialog, but still times out later ones', async () => {
    let stuck = 0;
    await start(
      {
        billing: (ext) => {
          ext.expose('confirm', async () => {
            const { value } = await ext.open<string>({ kind: 'dialog', content: ui.text({ text: 'Sure?' }) });
            return value ?? 'dismissed';
          });
          ext.expose('stuck', () => new Promise<never>(() => void stuck++));
        },
      },
      {},
      { requestTimeoutMs: 40 },
    );
    const confirming = host.call('billing', 'confirm');
    const { id } = await ready();
    // Invoked while the dialog is open: an ordinary request with the ordinary timeout.
    await expect(host.call('billing', 'stuck')).rejects.toMatchObject({ code: ErrorCode.Timeout });
    await new Promise((resolve) => setTimeout(resolve, 80)); // well past the timeout
    await extensions.billing!.call('sdux.close', { overlay: id, value: 'yes' });
    expect(await confirming).toBe('yes');

    // Once the dialog has closed, the clock runs again for whatever was held.
    const slow = host.call('billing', 'confirm');
    await vi.waitFor(() => expect(host.overlays()).toHaveLength(1));
    const hung = host.call('billing', 'stuck').catch((error: unknown) => error);
    void slow.catch(() => {});
    expect(await hung).toMatchObject({ code: ErrorCode.Timeout });
    expect(stuck).toBe(2);
  });

  it('closes what an extension opened when it stops, and recovers content whose owner restarts', async () => {
    await start(
      { billing: () => {}, crm: (ext) => ext.partial('/customers/:id/card', ({ params }) => ui.text({ id: 'name', text: `Customer ${params.id}` })) },
      crmGrants,
    );
    const aside = extensions.billing!.open({ kind: 'aside', extension: 'crm', route: '/customers/9/card' });
    const { id } = await ready();

    host.unload('crm');
    expect(host.overlays()[0]).toMatchObject({ id, status: 'error' });
    expect(host.overlays()[0]!.tree).toBeUndefined();
    await host.load('crm');
    await vi.waitFor(() => expect(host.overlays()[0]).toMatchObject({ id, status: 'ready' }));
    expect(findNode(host.overlays()[0]!.tree!, 'name')!.props!.text).toBe('Customer 9');

    let settled = false;
    void aside.then(() => (settled = true));
    host.unload('billing');
    await settle();
    expect(host.overlays()).toEqual([]);
    expect(closed).toEqual([{ id, dismissed: true }]);
    expect(settled).toBe(false); // the opener is gone; nobody is left to tell
  });
});
