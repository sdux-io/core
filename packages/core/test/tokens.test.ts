import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '../src';
import { connect, type SduxExtension } from '../src/extension';
import { createHost, type ExtensionManifest, type HostEvents, type SduxHost, type TokenOptions, type TokenRequest } from '../src/host';
import { createMemoryConnector } from '../src/testing';

let host: SduxHost;
const extensions: Record<string, SduxExtension> = {};
afterEach(() => {
  host.destroy();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const HOUR = 3_600_000;
const requests: TokenRequest[] = [];
/** A portal whose identity provider hands out a recognisable, numbered token. */
const issue: TokenOptions['acquire'] = (request) => {
  requests.push(request);
  return { token: `${request.extensionId}>${request.audience}#${requests.length}`, expiresAt: Date.now() + HOUR };
};

async function start(tokens: TokenOptions | undefined, manifests: Record<string, Partial<ExtensionManifest>>) {
  requests.length = 0;
  for (const id of Object.keys(extensions)) delete extensions[id];
  host = createHost({
    surfaces: ['main'],
    heartbeat: false,
    ...(tokens ? { tokens } : {}),
    connector: createMemoryConnector(async (transport, manifest) => {
      extensions[manifest.id] = await connect({ transport });
    }),
  });
  for (const [id, manifest] of Object.entries(manifests)) host.register({ id, script: `https://${id}.example.com/extension.js`, ...manifest });
  for (const id of Object.keys(manifests)) {
    await host.load(id);
    await vi.waitFor(() => expect(extensions[id]?.id).toBe(id));
  }
}

const resources = {
  arm: { audience: 'https://management.example.com', origins: ['https://management.example.com'] },
  graph: { audience: 'https://graph.example.com', scopes: ['user.read'] },
  storage: { audience: 'https://storage.example.com' },
};

describe('tokens', () => {
  it('issues self, the default and required resources, and nothing else', async () => {
    await start(
      { resources, default: 'arm', acquire: issue },
      {
        files: { tokens: { self: { audience: 'api://files', origins: ['https://files.example.com'] } }, requires: { tokens: ['graph'] } },
        plain: {},
      },
    );
    const { files, plain } = extensions as { files: SduxExtension; plain: SduxExtension };
    expect(files.host.tokens).toEqual({
      default: 'arm',
      resources: { self: { origins: ['https://files.example.com'] }, arm: { origins: ['https://management.example.com'] }, graph: {} },
    });
    expect(plain.host.tokens).toEqual({ default: 'arm', resources: { arm: { origins: ['https://management.example.com'] } } });

    expect(await files.getToken('self')).toMatchObject({ token: 'files>api://files#1', tokenType: 'Bearer', scopes: [] });
    expect((await files.getToken()).token).toBe('files>https://management.example.com#2');
    expect((await files.getToken('graph')).scopes).toEqual(['user.read']);
    expect((await files.getToken('graph', { scopes: ['mail.read'] })).token).toMatch(/#4$/);
    expect(requests.at(-1)).toEqual({
      extensionId: 'files',
      resource: 'graph',
      audience: 'https://graph.example.com',
      scopes: ['mail.read'],
      forceRefresh: false,
    });

    // Defined by the portal but not required by the manifest; not defined at all; no self audience.
    const violations: HostEvents['violation'][] = [];
    host.on('violation', (violation) => violations.push(violation));
    await expect(files.getToken('storage')).rejects.toMatchObject({ code: ErrorCode.Forbidden });
    await expect(files.getToken('nope')).rejects.toMatchObject({ code: ErrorCode.Forbidden });
    await expect(plain.getToken('self')).rejects.toMatchObject({ code: ErrorCode.Forbidden });
    await expect(plain.getToken('graph')).rejects.toMatchObject({ code: ErrorCode.Forbidden });
    await expect(files.call('sdux.getToken', { resource: 'graph', scopes: 'all' })).rejects.toMatchObject({ code: ErrorCode.InvalidParams });
    expect(violations).toHaveLength(5);
    expect(requests).toHaveLength(4);
  });

  it('issues nothing when the portal has no token support or no default', async () => {
    await start(undefined, { files: { tokens: { self: { audience: 'api://files' } } } });
    expect(extensions.files!.host.tokens).toEqual({ resources: {} });
    await expect(extensions.files!.getToken('self')).rejects.toMatchObject({ code: ErrorCode.Forbidden });
    host.destroy();

    await start({ acquire: issue }, { files: { tokens: { self: { audience: 'api://files' } } } });
    await expect(extensions.files!.getToken()).rejects.toMatchObject({ code: ErrorCode.InvalidParams });
    expect((await extensions.files!.getToken('self')).token).toBe('files>api://files#1');
  });

  it('tells the issuer which registry profile the extension is running from', async () => {
    await start({ acquire: issue }, { files: { tokens: { self: { audience: 'api://files' } } }, drafts: { profile: 'local', tokens: { self: { audience: 'api://drafts' } } } });
    await extensions.files!.getToken('self');
    await extensions.drafts!.getToken('self');
    expect(requests.map(({ extensionId, profile }) => [extensionId, profile])).toEqual([['files', undefined], ['drafts', 'local']]);
    expect('profile' in requests[0]!).toBe(false);
  });

  it('caches in the SDK until shortly before expiry and shares concurrent requests', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let lifetime = HOUR;
    await start(
      {
        acquire: async (request) => {
          await gate;
          requests.push(request);
          return { token: `t${requests.length}`, expiresAt: Date.now() + lifetime };
        },
      },
      { files: { tokens: { self: { audience: 'api://files' } } } },
    );
    const ext = extensions.files!;
    const both = Promise.all([ext.getToken('self'), ext.getToken('self'), ext.call('sdux.getToken', { resource: 'self' })]);
    release();
    expect((await both).map((result) => (result as { token: string }).token)).toEqual(['t1', 't1', 't1']);
    expect((await ext.getToken('self')).token).toBe('t1');
    expect(requests).toHaveLength(1);

    lifetime = 10_000; // inside the expiry margin, so never served from the cache
    expect((await ext.getToken('self', { forceRefresh: true })).token).toBe('t2');
    expect(requests[1]!.forceRefresh).toBe(true);
    expect((await ext.getToken('self')).token).toBe('t3');
  });

  it('hides why the portal could not get a token', async () => {
    const outcomes: unknown[] = [new Error('client secret xyz rejected'), { token: '', expiresAt: 1 }, { token: 'old', expiresAt: Date.now() - 1 }];
    await start(
      {
        timeoutMs: 20,
        acquire: () => {
          const next = outcomes.shift();
          if (next instanceof Error) throw next;
          return (next ?? new Promise(() => {})) as never;
        },
      },
      { files: { tokens: { self: { audience: 'api://files' } } } },
    );
    const violations: unknown[] = [];
    host.on('violation', (violation) => violations.push(violation));
    for (let attempt = 0; attempt < 4; attempt++) {
      const error = await extensions.files!.getToken('self').catch((caught: unknown) => caught);
      expect(error).toMatchObject({ code: ErrorCode.TokenUnavailable, message: 'Could not get a token for "self"' });
    }
    expect(violations).toEqual([]);
  });

  it('validates token configuration and reports resources nobody defines', async () => {
    expect(() => createHost({ surfaces: [], tokens: { default: 'arm', acquire: issue } })).toThrow(/not defined/);
    expect(() => createHost({ surfaces: [], tokens: { resources: { self: { audience: 'x' } }, acquire: issue } })).toThrow(/not valid/);
    expect(() => createHost({ surfaces: [], tokens: { resources: { arm: { audience: '' } }, acquire: issue } })).toThrow(/audience/);
    await start({ resources, acquire: issue }, {});
    const script = 'https://x.example.com/extension.js';
    expect(() => host.register({ id: 'a', script, tokens: { self: { audience: 'api://a', origins: ['https://a.example.com/api'] } } })).toThrow(/origin/);
    expect(() => host.register({ id: 'a', script, requires: { tokens: ['self'] } })).toThrow(/resource name/);
    host.register({ id: 'a', script, requires: { tokens: ['graph', 'billing'] } });
    expect(host.unmetRequirements()).toEqual([{ extensionId: 'a', kind: 'token', requirement: 'billing', reason: 'not-offered' }]);
  });

  it('attaches the token in ext.fetch, keeps it to its origins and retries one 401', async () => {
    await start(
      { resources, default: 'arm', acquire: issue },
      { files: { tokens: { self: { audience: 'api://files', origins: ['https://files.example.com'] } }, requires: { tokens: ['graph'] } } },
    );
    const ext = extensions.files!;
    const calls: { url: string; authorization: string | null; extra: string | null }[] = [];
    const statuses = [200, 401, 200, 401, 401];
    vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
      const headers = new Headers(init.headers);
      calls.push({ url: String(url), authorization: headers.get('authorization'), extra: headers.get('x-extra') });
      return new Response(null, { status: statuses.shift() ?? 200 });
    });

    expect((await ext.fetch('https://files.example.com/list', { resource: 'self', headers: { 'x-extra': '1' } })).status).toBe(200);
    expect(calls).toEqual([{ url: 'https://files.example.com/list', authorization: 'Bearer files>api://files#1', extra: '1' }]);

    // Rejected once: a fresh token is fetched and the request sent again.
    expect((await ext.fetch('https://files.example.com/list', { resource: 'self' })).status).toBe(200);
    expect(calls.slice(1).map((call) => call.authorization)).toEqual(['Bearer files>api://files#1', 'Bearer files>api://files#2']);
    expect(requests[1]!.forceRefresh).toBe(true);
    // Rejected twice: the caller gets the 401.
    expect((await ext.fetch('https://files.example.com/list', { resource: 'self' })).status).toBe(401);

    const sent = calls.length;
    await expect(ext.fetch('https://evil.example.com/', { resource: 'self' })).rejects.toMatchObject({ code: ErrorCode.Forbidden });
    await expect(ext.fetch('https://files.example.com/')).rejects.toMatchObject({ code: ErrorCode.Forbidden }); // default is arm
    await expect(ext.fetch('http://files.example.com/', { resource: 'self' })).rejects.toMatchObject({ code: ErrorCode.Forbidden });
    await expect(ext.fetch('/relative', { resource: 'self' })).rejects.toBeInstanceOf(TypeError);
    expect(calls).toHaveLength(sent);

    // No origins listed for graph: the SDK cannot tell, so it sends.
    await ext.fetch('https://anywhere.example.com/me', { resource: 'graph' });
    expect(calls.at(-1)!.authorization).toMatch(/^Bearer files>https:\/\/graph/);
  });
});
