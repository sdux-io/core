import { describe, expect, it } from 'vitest';
import { createHost, validateManifest, workerPolicy } from '../src/host';
import { createIframeConnector } from '../src/host/connector';
import { workerBootstrapDocument, workerConnectSources } from '../src/host/worker-bootstrap';

const script = 'https://cdn.example.com/billing/extension.js';

describe('script manifests', () => {
  it('take a script in place of an entry page, with an integrity hash and a network list', () => {
    expect(() => validateManifest({ id: 'billing', script })).not.toThrow();
    expect(() =>
      validateManifest({ id: 'billing', script, integrity: `sha384-${'A'.repeat(64)}`, network: ['https://api.example.com', 'wss://live.example.com:8443', '*'] }),
    ).not.toThrow();
  });

  it('are refused when they say something that does not add up', () => {
    const bad = (manifest: object) => () => validateManifest({ id: 'billing', ...manifest } as never);
    expect(bad({})).toThrow(/needs an entry URL or a script URL, and not both/);
    expect(bad({ script, entry: 'https://billing.example.com/' })).toThrow(/and not both/);
    expect(bad({ script: 'javascript:alert(1)' })).toThrow(/script must be an http\(s\) URL/);
    expect(bad({ entry: 'https://billing.example.com/', network: [] })).toThrow(/apply to a script/);
    expect(bad({ entry: 'https://billing.example.com/', integrity: `sha256-${'A'.repeat(43)}=` })).toThrow(/apply to a script/);
    expect(bad({ script, integrity: 'md5-abc' })).toThrow(/integrity must look like/);
    // Each of these would otherwise end up inside a content security policy.
    for (const entry of ['https://api.example.com/path', "https://a.example.com; script-src 'unsafe-eval'", 'https://a.example.com https://b.example.com', "'self'", 'data:', 'https://*.example.com', '']) {
      expect(bad({ script, network: [entry] }), entry).toThrow(/network entries must be origins/);
    }
  });

  it('are all a portal accepts, unless it says it takes entry pages too', () => {
    const legacy = { id: 'legacy', entry: 'https://legacy.example.com/' };
    const host = createHost({ surfaces: ['main'], heartbeat: false });
    expect(() => host.register(legacy)).toThrow(/has an entry page; this portal runs extensions from a script, in a worker\. Give it a "script", or create the host with allowEntryPages/);
    host.register({ id: 'billing', script });
    expect(host.list().map(({ manifest }) => manifest.id)).toEqual(['billing']);
    host.destroy();

    const lenient = createHost({ surfaces: ['main'], heartbeat: false, allowEntryPages: true });
    lenient.register(legacy);
    lenient.register({ id: 'billing', script });
    expect(lenient.list().map(({ manifest }) => manifest.id)).toEqual(['legacy', 'billing']);
    lenient.destroy();
  });
});

describe('the portal’s bootstrap page', () => {
  it('lets the worker connect to where its script came from, and to what the manifest lists', () => {
    expect(workerConnectSources(script, undefined)).toEqual(['https://cdn.example.com']);
    expect(workerConnectSources(script, ['https://api.example.com', 'https://cdn.example.com'])).toEqual(['https://cdn.example.com', 'https://api.example.com']);
    expect(workerConnectSources(script, ['https://api.example.com', '*'])).toEqual(['*']);
    expect(workerPolicy(script, ['wss://live.example.com'], 'abc')).toBe(
      "default-src 'none'; script-src 'nonce-abc'; worker-src blob:; connect-src https://cdn.example.com wss://live.example.com",
    );
  });

  it('carries the policy, the script and its hash, and nothing that can break out of the page', () => {
    const integrity = `sha384-${'A'.repeat(64)}`;
    const page = workerBootstrapDocument({ id: 'billing', integrity, network: ['https://api.example.com'] }, script);
    const nonce = /<script nonce="([0-9a-f]{32})">/.exec(page)?.[1];
    expect(nonce).toBeDefined();
    expect(page).toContain(`content="default-src 'none'; script-src 'nonce-${nonce}'; worker-src blob:; connect-src https://cdn.example.com https://api.example.com"`);
    expect(page).toContain(`{"id":"billing","url":"${script}","integrity":"${integrity}"}`);
    // A fresh nonce every time, and a URL cannot end the script element it sits in.
    expect(workerBootstrapDocument({ id: 'billing' }, script)).not.toContain(nonce);
    const hostile = workerBootstrapDocument({ id: 'billing' }, 'https://cdn.example.com/x.js?</script><script>alert(1)</script>');
    expect(hostile.match(/<\/script>/g)).toHaveLength(1);
  });

  it('uses the nonce of the portal’s own policy when given it', () => {
    const page = workerBootstrapDocument({ id: 'billing' }, script, 'cG9ydGFs+/_-==');
    expect(page).toContain("script-src 'nonce-cG9ydGFs+/_-=='");
    expect(page).toContain('<script nonce="cG9ydGFs+/_-==">');
  });

  it('refuses a nonce that could add to the policy', () => {
    for (const nonce of ['', "x' *", 'x"', 'a b', 'x;']) expect(() => createIframeConnector({ nonce })).toThrow('base64');
    expect(() => createIframeConnector({ nonce: 'cG9ydGFs' })).not.toThrow();
  });
});
