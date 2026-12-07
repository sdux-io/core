import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, defineMethod, type HandshakeResult } from '../src';
import { connect, type SduxExtension } from '../src/extension';
import { createHost, type ExtensionManifest, type HostEvents, type SduxHost } from '../src/host';
import { createMemoryConnector } from '../src/testing';

const total = defineMethod<{ year: number }, { total: number }>({
  name: 'billing.total',
  version: 2,
  params: { type: 'object', required: ['year'], properties: { year: { type: 'integer' } } },
  result: { type: 'object', required: ['total'], properties: { total: { type: 'number' } } },
});
const ping = defineMethod({ name: 'billing.ping' });
const getUser = defineMethod<undefined, { name: string }>({
  name: 'portal.getUser',
  result: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } },
});
const setTheme = defineMethod<{ theme: 'light' | 'dark' }>({
  name: 'portal.setTheme',
  params: { type: 'object', required: ['theme'], properties: { theme: { enum: ['light', 'dark'] } } },
});

type Boot = (ext: SduxExtension) => void;

const hosts: SduxHost[] = [];
afterEach(() => {
  for (const host of hosts.splice(0)) host.destroy();
  vi.restoreAllMocks();
});

async function start(manifests: (Omit<ExtensionManifest, 'entry'> & { boot?: Boot })[], prepare?: (host: SduxHost) => void) {
  const extensions: Record<string, SduxExtension> = {};
  const booted = new Map<string, () => void>();
  const boots = new Map(manifests.map(({ id, boot }) => [id, boot]));
  const host = createHost({
    surfaces: ['main'],
    heartbeat: false,
    connector: createMemoryConnector(async (transport, manifest) => {
      const ext = await connect({ transport });
      extensions[manifest.id] = ext;
      boots.get(manifest.id)?.(ext);
      booted.get(manifest.id)?.();
    }),
  });
  hosts.push(host);
  prepare?.(host);
  for (const { boot: _boot, ...manifest } of manifests) host.register({ ...manifest, entry: `https://${manifest.id}.example.com/` });
  const violations: HostEvents['violation'][] = [];
  host.on('violation', (violation) => violations.push(violation));
  /** Load an extension and wait until its boot function has run too. */
  const load = async (id: string) => {
    const done = new Promise<void>((resolve) => booted.set(id, resolve));
    await host.load(id);
    await done;
  };
  return { host, extensions, violations, load };
}

/** `billing` offers `total` and `ping` to `reports`; what `total` returns is up to the test. */
const pair = (answer: (params: { year: number }) => unknown, seen: unknown[] = []) =>
  start([
    {
      id: 'billing',
      methods: [total, ping],
      permits: { call: { total: ['reports'], ping: ['reports'], raw: ['reports'] } },
      boot: (ext) => {
        ext.expose(total, (params) => {
          seen.push(params);
          return answer(params) as { total: number };
        });
        ext.expose(ping, () => 'pong' as never);
        ext.expose('raw', (params) => ({ got: params ?? null }));
      },
    },
    { id: 'reports', requires: { call: ['billing.*'] } },
  ]);

describe('method contracts', () => {
  it('checks what one extension sends another before the provider sees it', async () => {
    const seen: unknown[] = [];
    const { extensions, violations, load } = await pair(({ year }) => ({ total: year * 2 }), seen);
    await load('reports');
    const reports = extensions.reports!;

    await expect(reports.call(total, { year: 2026 })).resolves.toEqual({ total: 4052 });
    await expect(reports.call('billing.total', { year: '2026' })).rejects.toMatchObject({
      code: ErrorCode.InvalidParams,
      message: '"billing.total": params "year" must be an integer',
    });
    await expect(reports.call('billing.total')).rejects.toMatchObject({ code: ErrorCode.InvalidParams });
    await expect(reports.call('billing.total', {})).rejects.toMatchObject({ message: '"billing.total": params "year" is required' });
    expect(seen).toEqual([{ year: 2026 }]);
    // The caller broke the contract, so the caller is reported.
    expect(violations.map((violation) => violation.extensionId)).toEqual(['reports', 'reports', 'reports']);
  });

  it('checks what the provider returns, and blames the provider', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { extensions, violations, load } = await pair(() => ({ total: 'lots', secret: 'do not leak' }));
    await load('reports');

    const failure = await extensions.reports!.call(total, { year: 2026 }).catch((reason) => reason);
    expect(failure).toMatchObject({ code: ErrorCode.InvalidResult, message: '"billing.total" returned a result that does not match its contract' });
    expect(JSON.stringify(failure)).not.toContain('lots');
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({ extensionId: 'billing', method: 'billing.total' });
    expect(error.mock.calls[0]![0]).toContain('result "total" must be a number');
  });

  it('takes no params and returns nothing where the contract names neither', async () => {
    const { extensions, load } = await pair(() => ({ total: 1 }));
    await load('reports');
    await expect(extensions.reports!.call(ping)).resolves.toBeNull();
    await expect(extensions.reports!.call('billing.ping', { anything: true })).rejects.toMatchObject({
      code: ErrorCode.InvalidParams,
      message: '"billing.ping" takes no params',
    });
    // A method with no contract is passed through as before.
    await expect(extensions.reports!.call('billing.raw', { anything: true })).resolves.toEqual({ got: { anything: true } });
  });

  it('checks calls the portal makes to an extension the same way', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let answer: unknown = { total: 7 };
    const { host, violations, load } = await pair(() => answer);
    await load('billing');

    await expect(host.call(total, { year: 2026 })).resolves.toEqual({ total: 7 });
    await expect(host.call('billing', 'total', { year: 2026 })).resolves.toEqual({ total: 7 });
    await expect(host.call('billing', 'total', { year: 1.5 })).rejects.toMatchObject({ code: ErrorCode.InvalidParams });
    expect(violations).toEqual([]);
    answer = null;
    await expect(host.call(total, { year: 2026 })).rejects.toMatchObject({ code: ErrorCode.InvalidResult });
    expect(violations.map((violation) => violation.extensionId)).toEqual(['billing']);
  });

  it('checks portal methods exposed with a definition', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const themes: string[] = [];
    let user: unknown = { name: 'Ada' };
    const { extensions, violations, load } = await start([{ id: 'billing' }], (portal) => {
      portal.expose(getUser, () => user as { name: string });
      portal.expose(setTheme, ({ theme }) => void themes.push(theme));
    });
    await load('billing');
    const billing = extensions.billing!;

    await expect(billing.call(getUser)).resolves.toEqual({ name: 'Ada' });
    await billing.call(setTheme, { theme: 'dark' });
    await expect(billing.call('portal.setTheme', { theme: 'neon' })).rejects.toMatchObject({ code: ErrorCode.InvalidParams });
    expect(themes).toEqual(['dark']);
    expect(violations.map((violation) => violation.extensionId)).toEqual(['billing']);

    // The portal breaking its own contract is not the extension's fault.
    user = { name: 7 };
    await expect(billing.call(getUser)).rejects.toMatchObject({ code: ErrorCode.InvalidResult });
    expect(violations).toHaveLength(1);
  });

  it('tells an extension what it can call, and at which version', async () => {
    const { extensions, load } = await start(
      [
        { id: 'billing', methods: [total], permits: { call: { total: ['reports'], raw: '*', hidden: ['other'] } } },
        { id: 'reports', requires: { call: ['billing.*', 'missing.thing'] } },
        { id: 'other', requires: { call: ['billing.hidden'] } },
      ],
      (portal) => {
        portal.expose(getUser, () => ({ name: 'Ada' }));
        portal.expose('portal.legacy', () => null);
      },
    );
    await load('reports');
    await load('billing');
    const reports = extensions.reports!;

    expect((reports.host as HandshakeResult).methods).toEqual({ 'portal.getUser': 1, 'portal.legacy': 1, 'billing.total': 2, 'billing.raw': 1 });
    expect(reports.canCall(total)).toBe(true);
    expect(reports.canCall('billing.total', 3)).toBe(false);
    expect(reports.canCall('billing.hidden')).toBe(false);
    expect(reports.canCall(getUser)).toBe(true);
    expect(extensions.billing!.canCall('billing.total')).toBe(false);
  });

  it('refuses contracts that are malformed or not the extension\'s own', async () => {
    const { host } = await start([]);
    expect(() => host.register({ id: 'crm', entry: 'https://crm.example.com/', methods: [total] })).toThrow(/must be named "crm\.<method>"/);
    expect(() => host.register({ id: 'billing', entry: 'https://b.example.com/', methods: [total, total] })).toThrow(/more than once/);
    expect(() => defineMethod({ name: 'nodot' })).toThrow(/namespace\.method/);
    expect(() => defineMethod({ name: 'a.b', version: 0 })).toThrow(/version/);
    expect(() => defineMethod({ name: 'a.b', params: { pattern: '(' } })).toThrow(/params schema/);
    expect(() => host.expose(total, () => ({ total: 1 }))).not.toThrow(); // `billing` is not registered here
    host.register({ id: 'crm', entry: 'https://crm.example.com/' });
    expect(() => host.expose(defineMethod({ name: 'crm.fake' }), () => undefined)).toThrow(/not available/);
  });

  it('forgets an extension\'s contracts when it is unregistered', async () => {
    const { host } = await pair(() => 'anything');
    host.unregister('billing');
    host.register({ id: 'billing', entry: 'https://billing.example.com/', permits: { call: { total: ['reports'] } } });
    // No contract now, so nothing is checked. Nothing runs `billing` in this test, so the call cannot be made; what matters is that it is not refused as invalid.
    await expect(host.call('billing', 'total', { year: 'x' })).rejects.toMatchObject({ code: ErrorCode.Unavailable });
  });
});
