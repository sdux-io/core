import { connect, type SduxExtension } from '@sduxio/core/extension';
import { createHost, type HostOptions, type SduxHost } from '@sduxio/core/host';
import { createMemoryConnector } from '@sduxio/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { createDecoder, encodeBinaryMessage, encodeMessage } from '../src';
import { DocLink } from '../src/link';
import { shareDoc, watch } from '../src/extension';
import { bindDoc, type DocBinding } from '../src/portal';

let host: SduxHost;
let ext: SduxExtension;
const held: DocBinding[] = [];
afterEach(() => {
  held.splice(0).forEach((binding) => binding.release());
  host.destroy();
});

async function start(options: Partial<HostOptions> = {}) {
  let started: SduxExtension | undefined;
  host = createHost({
    surfaces: ['main'],
    heartbeat: false,
    rateLimit: false,
    channels: { lingerMs: 20, protocols: ['yjs'] },
    connector: createMemoryConnector(async (transport) => void (started = await connect({ transport }))),
    ...options,
  });
  host.register({ id: 'notes', script: 'https://notes.example.com/extension.js' });
  await host.load('notes');
  await vi.waitFor(() => expect(started).toBeDefined());
  ext = started!;
}
const bind = (ref: Parameters<SduxHost['channel']>[1], options?: { frameLength?: number }) => {
  const binding = bindDoc(host.channel('notes', ref), options);
  held.push(binding);
  return binding;
};
const synced = (binding: DocBinding) => vi.waitFor(() => expect(binding.synced).toBe(true));
const text = (doc: Y.Doc) => doc.getText('body').toString();

describe('a Yjs document shared over a channel', () => {
  it('reaches the portal whole, then stays in step in both directions', async () => {
    await start();
    const doc = new Y.Doc();
    doc.getText('body').insert(0, 'Hello');
    const shared = shareDoc(ext, doc, { name: 'notes/7' });
    expect(shared.ref).toEqual({ $channel: 'notes.$channel/notes/7', protocol: 'yjs', mode: 'write' });
    expect(shareDoc(ext, doc, { name: 'notes/7' })).toBe(shared);
    expect(() => shareDoc(ext, new Y.Doc(), { name: 'notes/7' })).toThrow(/already shares a different document/);

    const portal = bind(shared.ref);
    expect(portal.synced).toBe(false);
    await synced(portal);
    expect(text(portal.doc)).toBe('Hello');

    portal.doc.getText('body').insert(5, ' from the portal'); // the user types
    doc.getText('body').insert(0, '>> '); // someone else's edit arrives from the server
    await vi.waitFor(() => expect(text(doc)).toBe('>> Hello from the portal'));
    await vi.waitFor(() => expect(text(portal.doc)).toBe('>> Hello from the portal'));
  });

  it('merges what each side wrote while they were apart', async () => {
    await start();
    const doc = new Y.Doc();
    const shared = shareDoc(ext, doc, { name: 'draft' });
    const channel = host.channel('notes', shared.ref);

    const first = bindDoc(channel);
    await synced(first);
    first.doc.getMap('fields').set('title', 'Offline title');
    await vi.waitFor(() => expect(doc.getMap('fields').get('title')).toBe('Offline title'));
    first.release(); // the component goes away

    doc.getMap('fields').set('status', 'sent'); // changes while nobody is looking
    const second = bind(shared.ref); // and comes back, with a fresh copy
    await synced(second);
    await vi.waitFor(() => expect(second.doc.getMap('fields').toJSON()).toEqual({ title: 'Offline title', status: 'sent' }));
  });

  it('gives every component showing a channel the same copy, and destroys it with the last', async () => {
    await start();
    const shared = shareDoc(ext, new Y.Doc());
    const channel = host.channel('notes', shared.ref);
    const one = bindDoc(channel);
    const two = bindDoc(channel);
    expect(two.doc).toBe(one.doc);
    let destroyed = false;
    one.doc.on('destroy', () => (destroyed = true));
    one.release();
    one.release(); // twice is harmless
    expect(destroyed).toBe(false);
    two.release();
    expect(destroyed).toBe(true);
    const fresh = bindDoc(channel);
    held.push(fresh);
    expect(fresh.doc).not.toBe(one.doc);
  });

  it('is read-only when shared that way: the portal follows but cannot change it', async () => {
    await start();
    const doc = new Y.Doc();
    doc.getMap('invoice').set('total', 120);
    const shared = shareDoc(ext, doc, { name: 'invoice/7', mode: 'read' });
    const portal = bind(shared.ref);
    await synced(portal);
    expect(portal.mode).toBe('read');
    expect(portal.doc.getMap('invoice').get('total')).toBe(120);

    doc.getMap('invoice').set('total', 150);
    await vi.waitFor(() => expect(portal.doc.getMap('invoice').get('total')).toBe(150));

    portal.doc.getMap('invoice').set('total', 0); // a component that edits anyway
    doc.getMap('invoice').set('paid', true);
    await vi.waitFor(() => expect(portal.doc.getMap('invoice').get('paid')).toBe(true));
    expect(doc.getMap('invoice').toJSON()).toEqual({ total: 150, paid: true });
  });

  it('catches up a reader who comes back before the extension was told it had left', async () => {
    await start({ channels: { lingerMs: 200, protocols: ['yjs'] } });
    const doc = new Y.Doc();
    const shared = shareDoc(ext, doc, { mode: 'read' });
    const first = bind(shared.ref);
    await synced(first);
    first.release();
    doc.getMap('invoice').set('total', 99); // sent to nobody
    const second = bind(shared.ref);
    await vi.waitFor(() => expect(second.doc.getMap('invoice').get('total')).toBe(99));
  });

  it('carries who is here: the portal’s user reaches the others, and theirs reach the portal', async () => {
    await start();
    const doc = new Y.Doc();
    const awareness = new Awareness(doc);
    awareness.setLocalState(null);
    // Another user, as a sync provider would report them.
    const remote = new Y.Doc();
    const theirs = new Awareness(remote);
    theirs.setLocalState({ user: { name: 'Grace' } });
    const { applyAwarenessUpdate, encodeAwarenessUpdate } = await import('y-protocols/awareness');
    applyAwarenessUpdate(awareness, encodeAwarenessUpdate(theirs, [remote.clientID]), 'server');

    const shared = shareDoc(ext, doc, { awareness });
    const portal = bind(shared.ref);
    await synced(portal);
    await vi.waitFor(() => expect(portal.awareness.getStates().get(remote.clientID)).toEqual({ user: { name: 'Grace' } }));

    portal.awareness.setLocalState({ user: { name: 'Ada' } });
    await vi.waitFor(() => expect(awareness.getStates().get(portal.doc.clientID)).toEqual({ user: { name: 'Ada' } }));

    // When the component goes away, the others stop seeing its user.
    const client = portal.doc.clientID;
    portal.release();
    await vi.waitFor(() => expect(awareness.getStates().has(client)).toBe(false));
    expect(awareness.getStates().has(remote.clientID)).toBe(true);
    theirs.destroy();
    awareness.destroy();
  });

  it('splits a large document into frames the portal accepts', async () => {
    await start({ channels: { lingerMs: 20, protocols: ['yjs'], maxMessageLength: 2_000 } });
    const violations: unknown[] = [];
    host.on('violation', (violation) => violations.push(violation));
    const doc = new Y.Doc();
    const body = Array.from({ length: 400 }, (_, index) => `line ${index} of a long document`).join('\n');
    doc.getText('body').insert(0, body);
    const shared = shareDoc(ext, doc, { frameLength: 1_500 });
    const portal = bind(shared.ref, { frameLength: 1_500 });
    await synced(portal);
    expect(text(portal.doc)).toBe(body);
    portal.doc.getText('body').insert(0, body);
    await vi.waitFor(() => expect(text(doc)).toBe(body + body));
    expect(violations).toEqual([]);
  });

  it('sends bytes as they are where the channel takes them, with nothing encoded', async () => {
    await start();
    const frames: unknown[] = [];
    host.on('message', ({ message }) => {
      const { method, params } = message as { method?: string; params?: { data?: unknown } };
      if (method === 'sdux.channelSend' || method === 'sdux.channelMessage') frames.push(params!.data);
    });
    const doc = new Y.Doc();
    doc.getText('body').insert(0, 'hello');
    const portal = bind(shareDoc(ext, doc).ref);
    await synced(portal);
    portal.doc.getText('body').insert(5, ' there');
    await vi.waitFor(() => expect(text(doc)).toBe('hello there'));
    expect(frames.length).toBeGreaterThan(1);
    expect(frames.every((frame) => frame instanceof Uint8Array)).toBe(true);
  });

  it('falls back to text for an end that does not take bytes, and each end reads both', () => {
    const a = new Y.Doc();
    const b = new Y.Doc();
    const sent: (string | Uint8Array)[] = [];
    // `a` may send bytes; `b` is on a channel that takes only text.
    const linkA: DocLink = new DocLink({ doc: a, side: 'extension', mode: 'write', binary: () => true, post: (frame) => (sent.push(frame), linkB.receive(frame)) });
    const linkB: DocLink = new DocLink({ doc: b, side: 'portal', mode: 'write', binary: () => false, post: (frame) => (sent.push(frame), linkA.receive(frame)) });
    a.getText('body').insert(0, 'from a');
    linkA.hello();
    linkB.hello();
    b.getText('body').insert(0, 'from b, ');
    expect(text(a)).toBe('from b, from a');
    expect(text(b)).toBe('from b, from a');
    expect(sent.some((frame) => typeof frame === 'string')).toBe(true);
    expect(sent.some((frame) => frame instanceof Uint8Array)).toBe(true);
    linkA.stop();
    linkB.stop();
  });

  it('stops when the extension stops sharing', async () => {
    await start();
    const doc = new Y.Doc();
    const shared = shareDoc(ext, doc, { name: 'notes' });
    const channel = host.channel('notes', shared.ref);
    const portal = bindDoc(channel);
    held.push(portal);
    await synced(portal);
    shared.stop();
    await vi.waitFor(() => expect(channel.closed).toBe(true));
    doc.getText('body').insert(0, 'after');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(text(portal.doc)).toBe('');
    expect(shareDoc(ext, doc, { name: 'notes' })).not.toBe(shared);
  });
});

describe('watch', () => {
  it('redraws a live view when the part of the document it reads changes', async () => {
    await start();
    const doc = new Y.Doc();
    const invoice = watch<{ total?: number }>(ext, doc.getMap('invoice'));
    await ext.view('main', () => ({ type: 'sdux.text', id: 'total', props: { text: `Total: ${invoice.get().total ?? 'none'}` } }));
    expect(host.getTree('notes', 'main')?.props?.text).toBe('Total: none');

    doc.getMap('invoice').set('total', 120); // as an update from the server would
    await vi.waitFor(() => expect(host.getTree('notes', 'main')?.props?.text).toBe('Total: 120'));

    invoice.stop();
    doc.getMap('invoice').set('total', 5);
    await ext.flush();
    expect(host.getTree('notes', 'main')?.props?.text).toBe('Total: 120');
  });
});

describe('the wire format', () => {
  it('round-trips a message through any number of frames and drops what is malformed', () => {
    const data = Uint8Array.from({ length: 5_000 }, (_, index) => index % 251);
    const frames = encodeMessage('update', data, 100);
    expect(frames.length).toBeGreaterThan(60);
    expect(frames.every((frame) => frame.length <= 100)).toBe(true);
    const decode = createDecoder();
    const results = frames.map((frame) => decode(frame));
    expect(results.slice(0, -1).every((result) => result === undefined)).toBe(true);
    expect(results.at(-1)).toEqual({ kind: 'update', data });

    // The same message as bytes: no larger than the data plus a marker per frame and one tag.
    const binary = encodeBinaryMessage('update', data, 100);
    expect(binary.every((frame) => frame.length <= 100)).toBe(true);
    expect(binary.reduce((sum, frame) => sum + frame.length, 0)).toBe(data.length + 1 + binary.length);
    expect(frames.join('').length).toBeGreaterThan(data.length * 1.3);
    const fromBytes = binary.map((frame) => decode(frame));
    expect(fromBytes.slice(0, -1).every((result) => result === undefined)).toBe(true);
    expect(fromBytes.at(-1)).toEqual({ kind: 'update', data });
    expect(decode(encodeBinaryMessage('awareness', new Uint8Array(0))[0]!)).toEqual({ kind: 'awareness', data: new Uint8Array(0) });
    // One frame exactly full, and a message that changes from bytes to text midway.
    expect(encodeBinaryMessage('vector', new Uint8Array(98), 100)).toHaveLength(1);
    expect(encodeBinaryMessage('vector', new Uint8Array(99), 100)).toHaveLength(2);
    expect(decode(binary[0]!)).toBeUndefined();
    expect(decode(frames.at(-1)!)).toBeUndefined();
    expect(decode(new Uint8Array([33, 1, 2]))).toBeUndefined();
    expect(decode(new Uint8Array(0))).toBeUndefined();

    expect(decode('.x not a message')).toBeUndefined();
    expect(decode('.u***')).toBeUndefined();
    expect(decode('garbage')).toBeUndefined();
    expect(decode(encodeMessage('vector', new Uint8Array([1, 2]))[0]!)).toEqual({ kind: 'vector', data: new Uint8Array([1, 2]) });
  });
});
