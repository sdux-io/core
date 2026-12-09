import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, RpcPeer, defineComponent, type ChannelData, type RpcError, type SduxChannel, type Transport } from '../src';
import { connect, type Channel, type SduxExtension } from '../src/extension';
import { createHost, type ExtensionManifest, type HostOptions, type SduxHost } from '../src/host';
import { createMemoryConnector } from '../src/testing';
import { ui } from './ui';

type Boot = (ext: SduxExtension) => void | Promise<void>;

let host: SduxHost;
const extensions: Record<string, SduxExtension> = {};
let violations: { extensionId: string; method: string; error: RpcError }[] = [];
afterEach(() => host.destroy());

const editor = defineComponent<{ content: SduxChannel }>({ type: 'acme.editor', channels: { content: { protocol: 'yjs' } }, children: 'none' });

async function start(boots: Record<string, Boot>, options: Partial<HostOptions> = {}, manifests: Record<string, Partial<ExtensionManifest>> = {}) {
  for (const id of Object.keys(extensions)) delete extensions[id];
  violations = [];
  host = createHost({
    surfaces: ['main'],
    heartbeat: false,
    components: [editor],
    channels: { lingerMs: 20 },
    connector: createMemoryConnector(async (transport, manifest) => {
      const ext = await connect({ transport });
      await boots[manifest.id]?.(ext);
      extensions[manifest.id] = ext;
    }),
    ...options,
  });
  host.on('violation', (violation) => violations.push(violation));
  for (const id of Object.keys(boots)) host.register({ id, script: `https://${id}.example.com/extension.js`, ...manifests[id] });
  for (const id of Object.keys(boots)) {
    await host.load(id);
    await vi.waitFor(() => expect(extensions[id]).toBeDefined());
  }
}
const settle = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

/** An extension with one channel that records everything that happens to it. */
function recording(options: Parameters<SduxExtension['channel']>[0]) {
  const log: string[] = [];
  let channel!: Channel;
  const boot: Boot = (ext) => {
    channel = ext.channel(options);
    channel.onOpen(() => log.push('open'));
    channel.onClose(() => log.push('close'));
    channel.onMessage((data) => log.push(`got ${data}`));
  };
  return { boot, log, channel: () => channel };
}

describe('channels', () => {
  it('carry messages both ways between an extension and the components listening', async () => {
    const notes = recording({ protocol: 'yjs', name: 'notes/7' });
    await start({ billing: notes.boot });
    const ref = notes.channel().ref;
    expect(ref).toEqual({ $channel: 'billing.$channel/notes/7', protocol: 'yjs', mode: 'write' });
    expect(extensions.billing!.host.channels).toEqual(['yjs']);

    // Nobody is listening yet, so there is nowhere to send.
    expect(notes.channel().open).toBe(false);
    expect(notes.channel().send('early')).toBe(false);

    const channel = host.channel('billing', ref);
    expect(host.channel('billing', { ...ref })).toBe(channel); // one object per channel, however many components ask
    const first: string[] = [];
    const second: string[] = [];
    const stopFirst = channel.subscribe((data) => first.push(data as string));
    channel.subscribe((data) => second.push(data as string));
    await vi.waitFor(() => expect(notes.log).toEqual(['open']));

    expect(notes.channel().send('hello')).toBe(true);
    channel.send('from the portal');
    await vi.waitFor(() => expect(notes.log).toEqual(['open', 'got from the portal']));
    expect(first).toEqual(['hello']);
    expect(second).toEqual(['hello']);

    stopFirst();
    notes.channel().send('again');
    await settle();
    expect(first).toEqual(['hello']);
    expect(second).toEqual(['hello', 'again']);
    expect(violations).toEqual([]);
  });

  it('tell the extension when a listener arrives and when the last has gone, but not that while a page is only redrawing', async () => {
    const notes = recording({ protocol: 'yjs' });
    await start({ billing: notes.boot });
    const channel = host.channel('billing', notes.channel().ref);

    const stop = channel.subscribe(() => {});
    await vi.waitFor(() => expect(notes.log).toEqual(['open']));
    stop();
    const again = channel.subscribe(() => {}); // a component replaced by its next render
    await settle(40);
    // No "close", but a second "open": the newcomer missed anything sent in between.
    expect(notes.log).toEqual(['open', 'open']);

    again();
    await vi.waitFor(() => expect(notes.log).toEqual(['open', 'open', 'close']));
    expect(notes.channel().open).toBe(false);

    // Opening again is a fresh start: the extension hears about it and can bring the newcomer up to date.
    const received: string[] = [];
    notes.channel().onOpen(() => notes.channel().send('everything so far'));
    channel.subscribe((data) => received.push(data as string));
    await vi.waitFor(() => expect(received).toEqual(['everything so far']));
  });

  it('are one-way when the extension says so', async () => {
    const prices = recording({ protocol: 'yjs', mode: 'read' });
    await start({ billing: prices.boot });
    const channel = host.channel('billing', prices.channel().ref);
    const received: string[] = [];
    channel.subscribe((data) => received.push(data as string));
    await vi.waitFor(() => expect(prices.channel().open).toBe(true));

    prices.channel().send('42');
    await vi.waitFor(() => expect(received).toEqual(['42']));
    expect(() => channel.send('43')).toThrow(/read-only/);
    await settle();
    expect(prices.log).toEqual(['open']);
  });

  it('belong to one extension: neither the portal nor another extension can cross them', async () => {
    const notes = recording({ protocol: 'yjs', name: 'notes' });
    await start({ billing: notes.boot, crm: () => {} });
    const ref = notes.channel().ref;
    expect(() => host.channel('crm', ref)).toThrow(/does not belong to "crm"/);
    expect(() => host.channel('billing', { $channel: 'billing.x' } as never)).toThrow(/Not a channel reference/);

    const received: string[] = [];
    host.channel('billing', ref).subscribe((data) => received.push(data as string));
    await vi.waitFor(() => expect(notes.channel().open).toBe(true));
    // An extension naming someone else's channel is refused, whatever the SDK would have allowed.
    await expect(extensions.crm!.call('sdux.channelSend', { channel: ref.$channel, data: 'forged' })).rejects.toMatchObject({ code: ErrorCode.Forbidden });
    expect(received).toEqual([]);

    // And it cannot put another extension's channel in its own tree.
    await expect(extensions.crm!.render('main', { type: 'acme.editor', props: { content: ref } })).rejects.toThrow(/Channel must be in the "crm" namespace/);
  });

  it('are checked against the component’s definition when rendered', async () => {
    await start({ billing: () => {} });
    const ext = extensions.billing!;
    const node = (content: unknown) => ({ type: 'acme.editor', props: { content } }) as never;
    await ext.render('main', node(ext.channel({ protocol: 'yjs' }).ref));
    await expect(ext.render('main', node('notes'))).rejects.toThrow('acme.editor: prop "content" must be a channel (at $)');
    await expect(ext.render('main', node(ext.channel({ protocol: 'automerge' }).ref))).rejects.toThrow('acme.editor: prop "content" must be a "yjs" channel, not "automerge" (at $)');
    await expect(ext.render('main', ui.text({ text: 'x', extra: { $channel: 'billing.x', protocol: 'yjs', mode: 'both' } }))).rejects.toThrow(/Channel mode must be "read" or "write"/);
    await expect(ext.render('main', ui.text({ text: 'x', extra: { $channel: 'billing.x', protocol: 'yjs', mode: 'read', more: 1 } }))).rejects.toThrow(/Unexpected channel field "more"/);
  });

  it('refuse a message that is too long, and say so', async () => {
    const notes = recording({ protocol: 'yjs' });
    await start({ billing: notes.boot }, { channels: { maxMessageLength: 10 } });
    const received: string[] = [];
    host.channel('billing', notes.channel().ref).subscribe((data) => received.push(data as string));
    await vi.waitFor(() => expect(notes.channel().open).toBe(true));
    notes.channel().send('short');
    notes.channel().send('much too long for this portal');
    await vi.waitFor(() => expect(violations).toHaveLength(1));
    expect(violations[0]).toMatchObject({ extensionId: 'billing', method: 'sdux.channelSend' });
    expect(violations[0]!.error.message).toMatch(/too long \(29 characters; the limit is 10\)/);
    expect(received).toEqual(['short']);
  });

  it('close for good when the extension closes them or stops running', async () => {
    const notes = recording({ protocol: 'yjs', name: 'notes' });
    await start({ billing: notes.boot });
    const ref = notes.channel().ref;

    const first = host.channel('billing', ref);
    const closed: string[] = [];
    first.subscribe(() => {});
    first.onClose(() => closed.push('first'));
    await vi.waitFor(() => expect(notes.channel().open).toBe(true));
    notes.channel().close();
    await vi.waitFor(() => expect(closed).toEqual(['first']));
    expect(first.closed).toBe(true);
    expect(notes.log).toEqual(['open', 'close']);
    first.send('into the void'); // dropped, not an error

    // The name is free again, and the portal gets a fresh channel for it.
    const reopened = extensions.billing!.channel({ protocol: 'yjs', name: 'notes' });
    expect(reopened).not.toBe(notes.channel());
    const second = host.channel('billing', reopened.ref);
    expect(second).not.toBe(first);
    second.onClose(() => closed.push('second'));
    host.unload('billing');
    expect(closed).toEqual(['first', 'second']);
    expect(host.channel('billing', reopened.ref).closed).toBe(true);
  });

  it('carry bytes both ways as they are, where both ends take them', async () => {
    const notes = recording({ protocol: 'yjs' });
    const fromPortal: ChannelData[] = [];
    await start({ billing: notes.boot }, { channels: { maxMessageLength: 8 } });
    expect(extensions.billing!.host.binary).toBe(true);
    notes.channel().onMessage((data) => fromPortal.push(data));
    const channel = host.channel('billing', notes.channel().ref);
    expect([notes.channel().binary, channel.binary]).toEqual([true, true]);
    const received: ChannelData[] = [];
    channel.subscribe((data) => received.push(data));
    await vi.waitFor(() => expect(notes.channel().open).toBe(true));

    notes.channel().send(new Uint8Array([0, 255, 128, 7]));
    notes.channel().send('text still works');
    await vi.waitFor(() => expect(violations).toHaveLength(1)); // the text was 16 characters
    expect(received).toEqual([new Uint8Array([0, 255, 128, 7])]);
    expect(received[0]).toBeInstanceOf(Uint8Array);

    // The limit counts bytes for bytes.
    notes.channel().send(new Uint8Array(9));
    await vi.waitFor(() => expect(violations).toHaveLength(2));
    expect(violations[1]!.error.message).toMatch(/too long \(9 bytes; the limit is 8\)/);

    channel.send(new Uint8Array([1, 2, 3]));
    await vi.waitFor(() => expect(fromPortal).toEqual([new Uint8Array([1, 2, 3])]));

    expect(() => notes.channel().send(new Uint16Array(2) as never)).toThrow(/strings or Uint8Arrays/);
    expect(() => channel.send({ length: 3 } as never)).toThrow(/strings or Uint8Arrays/);
    host.unload('billing');
    expect(channel.binary).toBe(false);
    channel.send(new Uint8Array(1)); // closed: dropped, not an error
  });

  it('refuse data that is neither text nor bytes, and bytes for an extension that never said it takes them', async () => {
    let raw!: Transport;
    host = createHost({ surfaces: ['main'], heartbeat: false, channels: { protocols: ['feed'], lingerMs: 20 }, connector: createMemoryConnector((transport) => void (raw = transport)) });
    violations = [];
    host.on('violation', (violation) => violations.push(violation));
    host.register({ id: 'old', script: 'https://old.example.com/extension.js' });
    const loading = host.load('old');
    await vi.waitFor(() => expect(raw).toBeDefined());
    // An extension built before bytes: it says nothing about them at handshake.
    const got: unknown[] = [];
    const peer = new RpcPeer(raw, { handler: (method, params) => void got.push([method, params]) });
    await peer.request('sdux.handshake', { protocolVersion: '1.0' });
    await loading;

    const channel = host.channel('old', { $channel: 'old.$channel/feed', protocol: 'feed', mode: 'write' });
    channel.subscribe(() => {});
    expect(channel.binary).toBe(false);
    expect(() => channel.send(new Uint8Array(2))).toThrow(/does not take binary/);
    channel.send('text');
    await vi.waitFor(() => expect(got).toContainEqual(['sdux.channelMessage', { channel: 'old.$channel/feed', data: 'text' }]));

    peer.notify('sdux.channelSend', { channel: 'old.$channel/feed', data: [1, 2, 3] });
    peer.notify('sdux.channelSend', { channel: 'old.$channel/feed', data: { 0: 1, length: 1 } });
    await vi.waitFor(() => expect(violations).toHaveLength(2));
    expect(violations[0]!.error.message).toMatch(/a string or a Uint8Array/);
  });

  it('give the same channel for the same name, and refuse a name reused for something else', async () => {
    await start({ billing: () => {} });
    const ext = extensions.billing!;
    const notes = ext.channel({ protocol: 'yjs', name: 'notes/7' });
    expect(ext.channel({ protocol: 'yjs', name: 'notes/7' })).toBe(notes);
    expect(ext.channel({ protocol: 'yjs' })).not.toBe(ext.channel({ protocol: 'yjs' }));
    expect(() => ext.channel({ protocol: 'yjs', name: 'notes/7', mode: 'read' })).toThrow(/already open as a write "yjs" channel/);
    expect(() => ext.channel({ protocol: 'Yjs!' })).toThrow(/not a channel protocol name/);
    expect(() => ext.channel({ protocol: 'yjs', name: 'has space' })).toThrow(/not a channel name/);
    expect(() => defineComponent({ type: 'acme.bad', channels: { content: { protocol: '' } } })).toThrow(/channel "content" must name its protocol/);
  });
});
