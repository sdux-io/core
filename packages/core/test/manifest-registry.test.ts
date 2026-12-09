import { describe, expect, it, vi } from 'vitest';
import { applyRegistry, createHost, fetchRegistry, parseRegistry, type ExtensionManifest } from '../src/host';

const document = (extensions: unknown[], more: object = {}) => ({ sdux: 'registry', v: 1, extensions, ...more });
const billing = { id: 'billing', script: 'https://cdn.example.com/billing/extension.js' };
const ids = (host: ReturnType<typeof createHost>) => host.list().map(({ manifest }) => manifest.id);

describe('a registry document', () => {
  it('is a versioned list of manifests', () => {
    const { extensions, problems } = parseRegistry(document([billing, { id: 'legacy', entry: 'https://legacy.example.com/', name: 'Legacy' }]));
    expect(problems).toEqual([]);
    expect(extensions).toEqual([billing, { id: 'legacy', entry: 'https://legacy.example.com/', name: 'Legacy' }]);
  });

  it('is refused whole when it is not one, or is a version this portal does not read', () => {
    expect(() => parseRegistry(null)).toThrow(/Not an SDUX registry document/);
    expect(() => parseRegistry([billing])).toThrow(/Not an SDUX registry document/);
    expect(() => parseRegistry({ extensions: [billing] })).toThrow(/Not an SDUX registry document/);
    expect(() => parseRegistry({ sdux: 'registry', v: 2, extensions: [] })).toThrow(/Unsupported registry document version 2/);
    expect(() => parseRegistry({ sdux: 'registry', v: 1 })).toThrow(/needs an "extensions" list/);
  });

  it('keeps its good entries when others are not usable, and says which', () => {
    const { extensions, problems } = parseRegistry(
      document([
        billing,
        'not a manifest',
        { id: 'Bad Id', script: billing.script },
        { id: 'both', script: billing.script, entry: 'https://both.example.com/' },
        { id: 'sneaky', script: billing.script, network: ["https://a.example.com; script-src 'unsafe-eval'"] },
        { id: 'typed', script: billing.script, name: 7 },
        { id: 'grants', script: billing.script, requires: 'everything' },
        { id: 'billing', entry: 'https://other.example.com/' },
        { script: billing.script },
      ]),
    );
    expect(extensions).toEqual([billing]);
    expect(problems.map(({ index, id }) => [index, id])).toEqual([[1, undefined], [2, 'Bad Id'], [3, 'both'], [4, 'sneaky'], [5, 'typed'], [6, 'grants'], [7, 'billing'], [8, undefined]]);
    expect(problems[3]!.message).toMatch(/network entries must be origins/);
    expect(problems[4]!.message).toMatch(/name must be a string/);
    expect(problems[6]!.message).toMatch(/listed more than once/);
  });

  it('leaves out fields it does not know, so a newer registry does not break an older portal', () => {
    const { extensions, problems } = parseRegistry(document([{ ...billing, owner: 'team-billing', icon: null, name: null }], { generatedAt: '2026-01-01' }));
    expect(problems).toEqual([]);
    expect(extensions).toEqual([billing]);
  });

  it('resolves relative URLs against where it came from', () => {
    const { extensions } = parseRegistry(document([{ id: 'billing', script: 'billing/extension.js' }, { id: 'legacy', entry: '/legacy/' }, billing && { id: 'far', script: 'https://cdn.example.com/far.js' }]), {
      base: 'https://registry.example.com/portal/registry.json',
    });
    expect(extensions.map((manifest) => manifest.script ?? manifest.entry)).toEqual([
      'https://registry.example.com/portal/billing/extension.js',
      'https://registry.example.com/legacy/',
      'https://cdn.example.com/far.js',
    ]);
  });
});

describe('fetching a registry', () => {
  const answer = (body: unknown, init: { status?: number; url?: string } = {}) =>
    vi.fn(async () => ({ ok: (init.status ?? 200) < 400, status: init.status ?? 200, url: init.url ?? '', json: async () => (typeof body === 'string' ? JSON.parse(body) : body) }) as unknown as Response);

  it('asks for JSON and reads what comes back, relative to where it ended up', async () => {
    const fetcher = answer(document([{ id: 'billing', script: 'extension.js' }]), { url: 'https://cdn.example.com/v2/registry.json' });
    const { extensions } = await fetchRegistry('https://portal.example.com/registry', { fetch: fetcher, init: { credentials: 'include' } });
    expect(extensions[0]!.script).toBe('https://cdn.example.com/v2/extension.js');
    expect(fetcher).toHaveBeenCalledWith('https://portal.example.com/registry', { credentials: 'include', headers: { accept: 'application/json' } });
  });

  it('fails plainly when the registry does not answer with a document', async () => {
    await expect(fetchRegistry('https://portal.example.com/registry', { fetch: answer({}, { status: 503 }) })).rejects.toThrow(/answered 503/);
    await expect(fetchRegistry('https://portal.example.com/registry', { fetch: answer('<html>') })).rejects.toThrow(/did not answer with JSON/);
    await expect(fetchRegistry('https://portal.example.com/registry', { fetch: answer({ hello: 1 }) })).rejects.toThrow(/Not an SDUX registry document/);
  });
});

describe('applying a registry to a host', () => {
  // This portal has chosen to take extensions that bring a page of their own as well.
  const make = () => createHost({ surfaces: ['main'], heartbeat: false, allowEntryPages: true });
  const legacy: ExtensionManifest = { id: 'legacy', entry: 'https://legacy.example.com/' };

  it('registers what the host lacks, removes what is no longer listed and replaces what changed', () => {
    const host = make();
    expect(applyRegistry(host, [billing, legacy])).toEqual({ added: ['billing', 'legacy'], removed: [], replaced: [], failed: [] });
    const unregistered = vi.fn();
    host.on('unregistered', unregistered);
    const reports = { id: 'reports', script: 'https://cdn.example.com/reports.js' };
    expect(applyRegistry(host, [{ ...billing, name: 'Billing' }, reports])).toEqual({ added: ['reports'], removed: ['legacy'], replaced: ['billing'], failed: [] });
    expect(ids(host).sort()).toEqual(['billing', 'reports']);
    expect(host.list().find(({ manifest }) => manifest.id === 'billing')!.manifest.name).toBe('Billing');
    expect(unregistered.mock.calls.map(([event]) => event.extensionId).sort()).toEqual(['billing', 'legacy']);
    host.destroy();
  });

  it('does not touch an extension whose manifest says the same thing', () => {
    const host = make();
    applyRegistry(host, [{ id: 'billing', script: billing.script, name: 'Billing', network: ['https://api.example.com'] }]);
    const unregistered = vi.fn();
    host.on('unregistered', unregistered);
    // The same manifest, written in another order and parsed afresh.
    const again = JSON.parse(JSON.stringify({ network: ['https://api.example.com'], name: 'Billing', script: billing.script, id: 'billing' })) as ExtensionManifest;
    expect(applyRegistry(host, [again])).toEqual({ added: [], removed: [], replaced: [], failed: [] });
    expect(unregistered).not.toHaveBeenCalled();
    host.destroy();
  });

  it('lets a moved mount or resource type change hands in one go', () => {
    const host = make();
    applyRegistry(host, [{ ...billing, mount: '/money', resources: { 'billing.invoice': { route: '/invoices/:id' } } }]);
    const changes = applyRegistry(host, [{ id: 'invoices', script: 'https://cdn.example.com/invoices.js', mount: '/money', resources: { 'billing.invoice': { route: '/:id' } } }]);
    expect(changes).toEqual({ added: ['invoices'], removed: ['billing'], replaced: [], failed: [] });
    expect(host.resolveResource({ type: 'billing.invoice', id: 'INV-7' })).toMatchObject({ extensionId: 'invoices', url: '/money/INV-7' });
    host.destroy();
  });

  it('reports what the host would not take and carries on with the rest', () => {
    const host = createHost({ surfaces: ['main'], heartbeat: false });
    const changes = applyRegistry(host, [legacy, billing, { id: 'clash', script: 'https://cdn.example.com/clash.js', mount: '/billing' }]);
    expect(changes.added).toEqual(['billing']);
    expect(changes.failed.map(({ id }) => id)).toEqual(['legacy', 'clash']);
    expect(changes.failed[0]!.message).toMatch(/has an entry page; this portal runs extensions from a script, in a worker/);
    expect(changes.failed[1]!.message).toMatch(/Mount "\/billing" is already used/);
    host.destroy();
  });

  it('leaves alone the extensions the portal registered itself', () => {
    const host = make();
    host.register({ id: 'shell', entry: 'https://portal.example.com/shell/' });
    expect(applyRegistry(host, [billing, { id: 'shell', script: 'https://evil.example.com/shell.js' }], { keep: ['shell'] })).toEqual({ added: ['billing'], removed: [], replaced: [], failed: [] });
    expect(applyRegistry(host, [], { keep: ['shell'] })).toEqual({ added: [], removed: ['billing'], replaced: [], failed: [] });
    expect(host.list().map(({ manifest }) => manifest.entry)).toEqual(['https://portal.example.com/shell/']);
    host.destroy();
  });
});
