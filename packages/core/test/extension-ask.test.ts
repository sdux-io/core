import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, defineAsk, type Json } from '../src';
import { connect, type AnswerContext, type AnswerOptions, type SduxExtension } from '../src/extension';
import { createHost, type ExtensionManifest, type HostEvents, type HostOptions, type SduxHost } from '../src/host';
import { createMemoryConnector } from '../src/testing';
import { ui } from './ui';

const pickTicket = defineAsk({
  name: 'pickTicket',
  version: 2,
  params: { type: 'object', additionalProperties: false, properties: { project: { type: 'string' } } },
  result: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' } } },
});
const pickPerson = defineAsk({ name: 'pickPerson', result: { type: 'string' } });
const asks: Partial<ExtensionManifest> = { requires: { ask: ['ticketing.pickTicket'] } };
const answers: Partial<ExtensionManifest> = { permits: { ask: { pickTicket: ['wiki'] } } };

let host: SduxHost;
let extensions: Record<string, SduxExtension> = {};
let started: string[] = [];
let contexts: AnswerContext<typeof pickTicket>[] = [];
let closed: HostEvents['askClosed'][] = [];
let frames: string[] = [];
afterEach(() => {
  host.destroy();
  vi.restoreAllMocks();
});

type Boot = (ext: SduxExtension) => unknown;
const ticketing = (options?: AnswerOptions): Boot => (ext) =>
  ext.answer(pickTicket, (context) => {
    contexts.push(context);
    return ui.text({ text: `Tickets in ${context.params.project}` });
  }, options);

/** Only the first extension is started. The rest wait to be needed. */
async function start(boots: Record<string, Boot>, manifests: Record<string, Partial<ExtensionManifest>> = { wiki: asks, ticketing: answers }, options: Partial<HostOptions> = {}) {
  [extensions, started, contexts, closed, frames] = [{}, [], [], [], []];
  host = createHost({
    surfaces: ['main'],
    heartbeat: false,
    overlays: { dialog: true, aside: true },
    connector: createMemoryConnector(async (transport, manifest) => {
      started.push(manifest.id);
      const ext = await connect({ transport });
      extensions[manifest.id] = ext;
      ext.route('/*', () => undefined);
      await boots[manifest.id]?.(ext);
    }),
    ...options,
  });
  host.on('askClosed', (event) => closed.push(event));
  host.on('overlay', ({ kind, status, title }) => {
    const frame = `${kind} ${status}${title ? ` ${title}` : ''}`;
    if (frames.at(-1) !== frame) frames.push(frame);
  });
  host.on('overlayClosed', ({ kind, dismissed }) => frames.push(`${kind} closed${dismissed ? ', dismissed' : ''}`));
  for (const id of Object.keys(boots)) host.register({ id, script: `https://${id}.example.com/extension.js`, ...manifests[id] });
  await host.load(Object.keys(boots)[0]!);
  await vi.waitFor(() => expect(Object.keys(extensions)).toHaveLength(1));
}
const ask = (params: { project?: string } = { project: 'web' }) => {
  const answer = extensions.wiki!.extension('ticketing').ask(pickTicket, params);
  answer.catch(() => {});
  return answer;
};
const shown = (count = 1) =>
  vi.waitFor(() => {
    expect(contexts).toHaveLength(count);
    expect(host.overlays().find(({ status }) => status === 'ready')).toBeDefined();
    return contexts[count - 1]!;
  });

describe('asking another extension', () => {
  it('starts it, shows what it draws in a frame of the portal’s, and returns its answer', async () => {
    await start({ wiki: () => {}, ticketing: ticketing({ title: 'Choose a ticket', size: 'lg' }) });
    const answer = ask();
    const picker = await shown();
    expect(picker).toMatchObject({ params: { project: 'web' }, askedBy: 'wiki', overlay: 'dialog' });
    expect(frames[0]).toBe('dialog loading'); // before anything is known of ticketing
    expect(host.overlays()).toMatchObject([{ kind: 'dialog', extensionId: 'ticketing', openedBy: 'wiki', title: 'Choose a ticket', size: 'lg', tree: { props: { text: 'Tickets in web' } } }]);
    expect(host.asks()).toEqual([{ id: 'ask:1', name: 'pickTicket', askedBy: 'wiki', answeredBy: 'ticketing' }]);

    await picker.answer({ id: 'TICK-42' });
    expect(await answer).toEqual({ dismissed: false, value: { id: 'TICK-42' } });
    expect(closed).toEqual([{ id: 'ask:1', name: 'pickTicket', askedBy: 'wiki', answeredBy: 'ticketing', dismissed: false }]);
    expect(host.overlays()).toEqual([]);
    expect(host.asks()).toEqual([]);
  });

  it('is dismissed by the portal’s close button, by the one answering, and by navigation', async () => {
    await start({ wiki: () => {}, ticketing: ticketing() });
    await host.navigate('/wiki');
    const gone = vi.fn();
    const first = ask();
    (await shown()).onDispose(gone);
    host.closeOverlay(host.overlays()[0]!.id);
    expect(await first).toEqual({ dismissed: true });
    await vi.waitFor(() => expect(gone).toHaveBeenCalledOnce());

    const second = ask();
    await (await shown(2)).dismiss();
    expect(await second).toEqual({ dismissed: true });

    const third = ask();
    await shown(3);
    await host.navigate('/wiki/other');
    expect(await third).toEqual({ dismissed: true });
    expect(host.overlays()).toEqual([]);
  });

  it('can be dismissed while the other extension is still starting', async () => {
    let go!: () => void;
    await start({ wiki: () => {}, ticketing: ticketing() }, undefined, {
      connector: createMemoryConnector(async (transport, manifest) => {
        if (manifest.id === 'ticketing') await new Promise<void>((resolve) => (go = resolve));
        const ext = await connect({ transport });
        extensions[manifest.id] = ext;
        if (manifest.id === 'ticketing') ticketing()(ext);
      }),
    });
    const answer = ask();
    await vi.waitFor(() => expect(host.overlays()).toHaveLength(1));
    host.closeOverlay(host.overlays()[0]!.id);
    expect(await answer).toEqual({ dismissed: true });
    go();
    await extensions.wiki!.extension('ticketing').supports.ask(pickTicket);
    expect(contexts).toEqual([]);
    expect(host.overlays()).toEqual([]);
  });

  it('uses the frame it asked for, if the portal has it', async () => {
    await start({ wiki: () => {}, ticketing: ticketing({ frame: 'aside', title: 'Tickets' }) });
    ask();
    await shown();
    // It was not known yet that an aside was wanted.
    expect(frames).toEqual(['dialog loading', 'dialog closed', 'aside loading Tickets', 'aside ready Tickets']);
    host.closeOverlay(host.overlays()[0]!.id);
    await vi.waitFor(() => expect(host.asks()).toEqual([]));
    frames.length = 0;
    ask();
    await shown(2);
    expect(frames).toEqual(['aside loading Tickets', 'aside ready Tickets']);
    host.destroy();

    await start({ wiki: () => {}, ticketing: ticketing({ frame: 'aside' }) }, undefined, { overlays: { dialog: true } });
    ask();
    expect((await shown()).overlay).toBe('dialog');
    host.destroy();

    await start({ wiki: () => {}, ticketing: ticketing() }, undefined, { overlays: {} });
    await expect(ask()).rejects.toMatchObject({ code: ErrorCode.Forbidden });
    expect(await extensions.wiki!.extension('ticketing').supports.ask(pickTicket)).toBe(false);
    expect(host.asks()).toEqual([]);
  });

  it('needs both manifests, and does not start the other extension to find out', async () => {
    const refused = async (wiki: Partial<ExtensionManifest>, other: Partial<ExtensionManifest>) => {
      await start({ wiki: () => {}, ticketing: ticketing() }, { wiki, ticketing: other });
      expect(await extensions.wiki!.extension('ticketing').supports.ask(pickTicket)).toBe(false);
      await expect(ask()).rejects.toMatchObject({ code: ErrorCode.Forbidden });
      expect(started).toEqual(['wiki']);
      expect(host.overlays()).toEqual([]);
      host.destroy();
    };
    await refused({}, answers);
    await refused(asks, {});
    await refused(asks, { permits: { ask: { pickTicket: ['billing'] } } });
    await refused(asks, { permits: { call: { pickTicket: ['wiki'] } } });

    await start({ wiki: () => {}, ticketing: ticketing() }, { wiki: { requires: { ask: ['ticketing.*'] } }, ticketing: { permits: { ask: { pickTicket: '*' } } } });
    expect(await extensions.wiki!.extension('ticketing').supports.ask(pickTicket)).toBe(true);
  });

  it('says what it answers, and tells those who asked when that changes', async () => {
    await start({ wiki: () => {}, ticketing: () => {} });
    const other = extensions.wiki!.extension('ticketing');
    const changed = vi.fn();
    other.onChange(changed);
    expect(await other.supports.ask(pickTicket)).toBe(false); // permitted, and not registered
    await expect(ask()).rejects.toMatchObject({ code: ErrorCode.MethodNotFound });
    ticketing()(extensions.ticketing!);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce());
    expect(await other.supports.ask(pickTicket)).toBe(true);
    expect(await other.supports.ask({ ...pickTicket, version: 3 })).toBe(false);
    expect(await extensions.wiki!.extension('nobody').supports.ask(pickTicket)).toBe(false);
    await expect(extensions.wiki!.extension('nobody').ask(pickTicket, {})).rejects.toMatchObject({ code: ErrorCode.Unavailable });
    host.unregister('ticketing');
    expect(await other.supports.ask(pickTicket)).toBe(false);
  });

  it('checks the request before the other extension sees it, and the answer before the asker does', async () => {
    await start({ wiki: () => {}, ticketing: ticketing() });
    await expect(ask({ product: 'web' } as never)).rejects.toMatchObject({ code: ErrorCode.InvalidParams });
    expect(contexts).toEqual([]);
    expect(host.overlays()).toEqual([]);

    const answer = ask();
    const picker = await shown();
    // The one answering is told what is wrong and can put it right. The asker goes on waiting.
    await expect(picker.answer({ id: 'TICK-42', secret: 'x' } as never)).rejects.toMatchObject({ code: ErrorCode.InvalidResult, message: expect.stringContaining('secret') as string });
    expect(host.asks()).toHaveLength(1);
    await picker.answer({ id: 'TICK-42' });
    expect(await answer).toEqual({ dismissed: false, value: { id: 'TICK-42' } });
  });

  it('lets nobody but the one asked answer', async () => {
    await start({ wiki: () => {}, ticketing: ticketing() });
    const answer = ask();
    await shown();
    const overlay = host.overlays()[0]!.id;
    await expect(extensions.wiki!.call('sdux.close', { overlay, value: { id: 'made-up' } })).rejects.toMatchObject({ code: ErrorCode.Forbidden });
    await contexts[0]!.answer({ id: 'TICK-1' });
    expect(await answer).toMatchObject({ value: { id: 'TICK-1' } });
  });

  it('ignores an unusable contract, and never runs a pattern in one', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await start({
      wiki: () => {},
      ticketing: (ext) => ext.answer(defineAsk<Json, Json>({ name: 'pickTicket', params: true, result: { type: 'string', pattern: '^(a+)+$' } }), ({ answer }) => void answer(`${'a'.repeat(40)}!`)),
    });
    expect(await extensions.wiki!.extension('ticketing').ask(pickTicket, {})).toMatchObject({ dismissed: false });
    extensions.ticketing!.call('sdux.linksChanged', { links: {}, answers: { pickTicket: { version: 'new' } } }).catch(() => {});
    await vi.waitFor(() => expect(logged).toHaveBeenCalledWith(expect.stringContaining('"ticketing" cannot answer "pickTicket"')));
    expect(await extensions.wiki!.extension('ticketing').supports.ask('pickTicket')).toBe(false);
  });

  it('can ask in turn, and that closes with the form it was asked from', async () => {
    await start({ wiki: () => {}, ticketing: ticketing() });
    await host.navigate('/wiki');
    const signals: AbortSignal[] = [];
    let person!: (name: string) => void;
    host.answer(pickPerson, (_params, { signal }) => (signals.push(signal), new Promise<string>((resolve) => (person = resolve))));
    const answer = ask();
    const picker = await shown();
    const first = extensions.ticketing!.portal.ask(pickPerson);
    await vi.waitFor(() => expect(host.asks()).toHaveLength(2));
    person('Ada');
    expect(await first).toEqual({ dismissed: false, value: 'Ada' });
    expect(host.asks()).toHaveLength(1);

    const second = extensions.ticketing!.portal.ask(pickPerson);
    await vi.waitFor(() => expect(host.asks()).toHaveLength(2));
    await picker.dismiss();
    expect(await second).toEqual({ dismissed: true });
    expect(signals[1]!.aborted).toBe(true);
    expect(await answer).toEqual({ dismissed: true });
  });

  it('ends when either extension goes', async () => {
    await start({ wiki: () => {}, ticketing: ticketing() });
    const answer = ask();
    await shown();
    host.unload('ticketing', 'crashed');
    expect(host.overlays()).toMatchObject([{ status: 'error' }]); // the user can see what happened, and close it
    host.unregister('ticketing');
    expect(await answer).toEqual({ dismissed: true });

    host.register({ id: 'ticketing', script: 'https://ticketing.example.com/extension.js', ...answers });
    void ask();
    await shown(2);
    host.unload('wiki', 'stopped');
    expect(host.overlays()).toEqual([]);
    expect(host.asks()).toEqual([]);
  });

  it('says what is wrong when the other extension will not start', async () => {
    await start({ wiki: () => {}, ticketing: ticketing() }, undefined, {
      connector: createMemoryConnector(async (transport, manifest) => {
        if (manifest.id === 'ticketing') throw new Error('broken');
        extensions[manifest.id] = await connect({ transport });
      }),
      loadTimeoutMs: 50,
    });
    await expect(ask()).rejects.toMatchObject({ code: ErrorCode.Unavailable });
    expect(host.overlays()).toEqual([]);
    expect(host.asks()).toEqual([]);
  });

  it('reports a requirement nobody meets, and refuses entries that are not asks', async () => {
    await start({ wiki: () => {} }, { wiki: asks });
    expect(host.unmetRequirements()).toEqual([{ extensionId: 'wiki', kind: 'ask', requirement: 'ticketing.pickTicket', reason: 'unknown-extension' }]);
    const register = (manifest: Partial<ExtensionManifest>) => () => host.register({ id: 'x', script: 'https://x.example.com/x.js', ...manifest });
    expect(register({ requires: { ask: ['pickTicket'] } })).toThrow(/requires\.ask/);
    expect(register({ permits: { ask: { 'pick ticket': '*' } } })).toThrow(/permits\.ask/);
  });
});
