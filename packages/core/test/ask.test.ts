import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, defineAsk } from '../src';
import { connect, type SduxExtension } from '../src/extension';
import { createHost, type AskContext, type HostEvents, type HostOptions, type SduxHost } from '../src/host';
import { createMemoryConnector } from '../src/testing';
import { ui } from './ui';

const lookupIdentities = defineAsk({
  name: 'lookupIdentities',
  version: 2,
  params: { type: 'object', additionalProperties: false, properties: { multiple: { type: 'boolean' } } },
  result: {
    type: 'array',
    items: { type: 'object', additionalProperties: false, required: ['id', 'displayName'], properties: { id: { type: 'string' }, displayName: { type: 'string' } } },
  },
});
const ada = { id: 'u1', displayName: 'Ada Lovelace' };

let host: SduxHost;
const extensions: Record<string, SduxExtension> = {};
afterEach(() => {
  host.destroy();
  vi.restoreAllMocks();
});

interface Shown extends AskContext {
  params: unknown;
  answer: (value: unknown) => void;
  fail: (error: Error) => void;
}
let shown: Shown[] = [];
let closed: HostEvents['askClosed'][] = [];

async function start(boots: Record<string, (ext: SduxExtension) => unknown>, options: Partial<HostOptions> = {}, connectTimeoutMs = 10_000) {
  for (const id of Object.keys(extensions)) delete extensions[id];
  shown = [];
  closed = [];
  host = createHost({
    surfaces: ['main'],
    heartbeat: false,
    overlays: { dialog: true },
    connector: createMemoryConnector(async (transport, manifest) => {
      const ext = await connect({ transport, timeoutMs: connectTimeoutMs });
      await boots[manifest.id]?.(ext);
      extensions[manifest.id] = ext;
    }),
    ...options,
  });
  host.answer(lookupIdentities, (params, context) => new Promise((resolve, reject) => shown.push({ ...context, params, answer: resolve as never, fail: reject })));
  host.on('askClosed', (event) => closed.push(event));
  for (const id of Object.keys(boots)) host.register({ id, script: `https://${id}.example.com/extension.js` });
  for (const id of Object.keys(boots)) {
    await host.load(id);
    await vi.waitFor(() => expect(extensions[id]).toBeDefined());
  }
}
const open = (count = 1) => vi.waitFor(() => {
  expect(shown).toHaveLength(count);
  return shown[count - 1]!;
});
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('asking the portal', () => {
  it('gives the extension the answer and nothing else', async () => {
    await start({ access: () => {} });
    const asked = extensions.access!.portal.ask(lookupIdentities, { multiple: true });
    const picker = await open();
    expect(picker).toMatchObject({ params: { multiple: true }, askedBy: 'access' });
    expect(host.asks()).toEqual([{ id: 'ask:1', name: 'lookupIdentities', askedBy: 'access' }]);
    picker.answer([ada]);
    expect(await asked).toEqual({ dismissed: false, value: [ada] });
    expect(host.asks()).toEqual([]);
    expect(closed).toEqual([{ id: 'ask:1', name: 'lookupIdentities', askedBy: 'access', dismissed: false }]);
    expect(picker.signal.aborted).toBe(false);
  });

  it('tells choosing nobody from not choosing', async () => {
    await start({ access: () => {} });
    const empty = extensions.access!.portal.ask(lookupIdentities, {});
    (await open()).answer([]);
    expect(await empty).toEqual({ dismissed: false, value: [] });
    const cancelled = extensions.access!.portal.ask(lookupIdentities, {});
    (await open(2)).answer(undefined);
    expect(await cancelled).toEqual({ dismissed: true });
  });

  it('waits for as long as the user takes, and so does the action that asked', async () => {
    await start({ access: (ext) => ext.expose('add', async () => ({ ...(await ext.portal.ask(lookupIdentities, {})) }) as never) }, { requestTimeoutMs: 40 }, 40);
    const action = host.call('access', 'add');
    const picker = await open();
    await pause(100);
    picker.answer([ada]);
    expect(await action).toEqual({ dismissed: false, value: [ada] });
  });

  it('refuses what breaks the contract, either way, and keeps the detail of a bad answer to itself', async () => {
    await start({ access: () => {} });
    const violations: HostEvents['violation'][] = [];
    host.on('violation', (event) => violations.push(event));
    await expect(extensions.access!.portal.ask(lookupIdentities, { filter: 'all' } as never)).rejects.toMatchObject({ code: ErrorCode.InvalidParams });
    expect(shown).toEqual([]);

    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const asked = extensions.access!.portal.ask(lookupIdentities, {});
    (await open()).answer([{ ...ada, email: 'ada@example.com' }]);
    const error = await asked.catch((reason) => reason);
    expect(error).toMatchObject({ code: ErrorCode.InvalidResult });
    expect(error.message).not.toMatch(/email/);
    expect(log.mock.calls.join()).toMatch(/email/);
    expect(violations).toHaveLength(1); // the bad params; the bad answer is the portal's own doing
    expect(host.asks()).toEqual([]);
  });

  it('does not pass on why the portal failed', async () => {
    await start({ access: () => {} });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const asked = extensions.access!.portal.ask(lookupIdentities, {});
    (await open()).fail(new Error('directory at 10.0.0.1 is down'));
    await expect(asked).rejects.toMatchObject({ code: ErrorCode.InternalError, message: 'Internal error' });
    expect(log).toHaveBeenCalled();
    expect(closed).toMatchObject([{ dismissed: true }]);
  });

  it('allows one ask per extension, from an extension on screen', async () => {
    await start({ access: (ext) => ext.route('/', () => {}), billing: () => {} });
    await host.navigate('/access');
    await expect(extensions.billing!.portal.ask(lookupIdentities, {})).rejects.toMatchObject({ code: ErrorCode.Forbidden, message: /on screen/ });
    const first = extensions.access!.portal.ask(lookupIdentities, {});
    const picker = await open();
    await expect(extensions.access!.portal.ask(lookupIdentities, {})).rejects.toMatchObject({ code: ErrorCode.Forbidden, message: /already/ });
    picker.answer([ada]);
    await first;
    const again = extensions.access!.portal.ask(lookupIdentities, {});
    (await open(2)).answer([]);
    await again;
  });

  it('allows three across the portal', async () => {
    await start({ a: () => {}, b: () => {}, c: () => {}, d: () => {} });
    const asked = ['a', 'b', 'c'].map((id) => extensions[id]!.portal.ask(lookupIdentities, {}));
    await open(3);
    await expect(extensions.d!.portal.ask(lookupIdentities, {})).rejects.toMatchObject({ code: ErrorCode.Forbidden, message: /at most 3/ });
    for (const picker of shown) picker.answer([]);
    await Promise.all(asked);
  });

  it('is dismissed by any navigation, and the portal is told to close its picker', async () => {
    await start({ access: (ext) => ext.route('/*', () => {}) });
    await host.navigate('/access');
    const asked = extensions.access!.portal.ask(lookupIdentities, {});
    const picker = await open();
    await host.navigate('/access/elsewhere');
    expect(await asked).toEqual({ dismissed: true });
    expect(picker.signal.aborted).toBe(true);
    // An answer that comes anyway goes nowhere.
    picker.answer([ada]);
    await pause(5);
    expect(closed).toHaveLength(1);
  });

  it('closes when the extension that asked stops', async () => {
    await start({ access: () => {} });
    void extensions.access!.portal.ask(lookupIdentities, {}).catch(() => {});
    const picker = await open();
    host.unload('access');
    expect(picker.signal.aborted).toBe(true);
    expect(host.asks()).toEqual([]);
  });

  it('closes when the card it was asked from leaves the page', async () => {
    const grants = { wiki: { requires: { embed: ['access:/card'] } }, access: { permits: { embed: { '/card': ['wiki'] } } } };
    shown = [];
    const boots: Record<string, (ext: SduxExtension) => void> = {
      wiki: (ext) => ext.route('/', () => ext.render('main', { type: 'sdux.partial', id: 'slot', props: { extension: 'access', route: '/card' } }) as never),
      access: (ext) => ext.partial('/card', () => ui.text({ text: 'card' })),
    };
    host = createHost({
      surfaces: ['main'],
      heartbeat: false,
      connector: createMemoryConnector(async (transport, manifest) => {
        const ext = await connect({ transport });
        boots[manifest.id]!(ext);
        extensions[manifest.id] = ext;
      }),
    });
    host.answer(lookupIdentities, (params, context) => new Promise((resolve, reject) => shown.push({ ...context, params, answer: resolve as never, fail: reject })));
    for (const id of ['wiki', 'access'] as const) host.register({ id, script: 'https://x.example.com/e.js', ...grants[id] });
    await host.navigate('/wiki');
    await vi.waitFor(() => expect(extensions.access).toBeDefined());
    const asked = extensions.access!.portal.ask(lookupIdentities, {});
    await open();
    await extensions.wiki!.render('main', ui.text({ text: 'gone' }));
    expect(await asked).toEqual({ dismissed: true });
  });

  it('says what it answers, whenever it is asked', async () => {
    await start({ access: () => {} });
    const { supports } = extensions.access!.portal;
    expect(await supports.ask(lookupIdentities)).toBe(true);
    expect(await supports.ask('lookupIdentities')).toBe(true);
    expect(await supports.ask({ ...lookupIdentities, version: 3 })).toBe(false);
    const pickFile = defineAsk({ name: 'pickFile', result: { type: 'string' } });
    expect(await supports.ask(pickFile)).toBe(false);
    await expect(extensions.access!.portal.ask(pickFile)).rejects.toMatchObject({ code: ErrorCode.MethodNotFound });
    host.answer(pickFile, () => 'a.txt');
    expect(await supports.ask(pickFile)).toBe(true);
    expect(await extensions.access!.portal.ask(pickFile)).toEqual({ dismissed: false, value: 'a.txt' });
    expect(host.describe().asks).toEqual(['lookupIdentities', 'pickFile']);
  });

  it('checks a definition when it is made', () => {
    expect(() => defineAsk({ name: 'look up', result: {} })).toThrow(/name/);
    expect(() => defineAsk({ name: 'x' } as never)).toThrow(/result is required/);
    expect(() => defineAsk({ name: 'x', version: 0, result: {} })).toThrow(/version/);
  });
});
