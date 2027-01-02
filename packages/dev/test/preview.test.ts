import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { request } from 'node:https';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { idFromPackageName, resolvePreview, startPreview, type Preview, type PreviewOptions } from '../src/index';

let dir: string;
let running: Preview | undefined;
const write = (path: string, text: string) => {
  mkdirSync(join(dir, path, '..'), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const config = (value: unknown) => write('sdux.dev.json', JSON.stringify(value));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sdux-dev-test-'));
  write('dist/extension.js', 'console.log(1)');
});
afterEach(async () => {
  await running?.close();
  running = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe('resolvePreview', () => {
  it('needs nothing but a script', () => {
    const preview = resolvePreview({ cwd: dir, script: 'dist/extension.js' });
    expect(preview).toEqual({ extensions: [{ id: 'extension', script: join(dir, 'dist/extension.js') }], methods: {}, asks: {}, identities: [], metadata: {}, tokens: {}, port: 5170 });
  });

  it('names the extension after its package', () => {
    write('package.json', JSON.stringify({ name: '@acme/Billing_UI' }));
    expect(resolvePreview({ cwd: dir, script: 'dist/extension.js' }).extensions[0]!.id).toBe('billing-ui');
    expect(idFromPackageName('billing')).toBe('billing');
    expect(idFromPackageName('@acme/2fa-setup')).toBe('fa-setup');
    expect(idFromPackageName('@acme/___')).toBeUndefined();
  });

  it('reads the rest from sdux.dev.json, with paths relative to the file', () => {
    write('other/dist/extension.js', '');
    config({
      id: 'billing',
      script: 'dist/extension.js',
      manifest: { name: 'Billing', network: ['https://api.example.com'] },
      extensions: [{ id: 'customers', script: 'other/dist/extension.js', manifest: { mount: '/people' } }],
      methods: { 'portal.getUser': { name: 'Ada' } },
      asks: { pickColour: { answers: { Red: 'red' } } },
      identities: [{ id: 'u1', displayName: 'Ada' }],
      metadata: { theme: 'dark' },
      tokens: { api: { audience: 'api://billing' } },
      port: 6000,
    });
    expect(resolvePreview({ cwd: dir })).toEqual({
      extensions: [
        { id: 'billing', script: join(dir, 'dist/extension.js'), manifest: { name: 'Billing', network: ['https://api.example.com'] } },
        { id: 'customers', script: join(dir, 'other/dist/extension.js'), manifest: { mount: '/people' } },
      ],
      methods: { 'portal.getUser': { name: 'Ada' } },
      asks: { pickColour: { answers: { Red: 'red' } } },
      identities: [{ id: 'u1', displayName: 'Ada' }],
      metadata: { theme: 'dark' },
      tokens: { api: { audience: 'api://billing' } },
      port: 6000,
    });
  });

  it('lets the command line win over the file', () => {
    write('build/out.js', '');
    config({ id: 'billing', script: 'dist/extension.js', port: 6000 });
    const preview = resolvePreview({ cwd: dir, script: 'build/out.js', id: 'invoices', port: 6100 });
    expect(preview.extensions[0]).toEqual({ id: 'invoices', script: join(dir, 'build/out.js') });
    expect(preview.port).toBe(6100);
  });

  it('wants a name for everybody in its directory', () => {
    config({ script: 'dist/extension.js', identities: [{ id: 'u1' }] });
    expect(() => resolvePreview({ cwd: dir })).toThrow(/"identities" must be a list, and each one needs an "id" and a "displayName"/);
  });

  it('says what is wrong in words an author can act on', () => {
    expect(() => resolvePreview({ cwd: dir })).toThrow(/Say which script to preview/);
    expect(() => resolvePreview({ cwd: dir, script: 'dist/missing.js' })).toThrow(/Build the extension first/);
    expect(() => resolvePreview({ cwd: dir, script: 'dist/extension.js', id: 'Not An Id' })).toThrow(/not a usable extension id/);
    expect(() => resolvePreview({ cwd: dir, script: 'dist/extension.js', port: 70_000 })).toThrow(/not a usable port/);
    expect(() => resolvePreview({ cwd: dir, config: 'elsewhere.json' })).toThrow(/no config file/);
    config({ id: 'billing', script: 'dist/extension.js', extensions: [{ id: 'billing', script: 'dist/extension.js' }] });
    expect(() => resolvePreview({ cwd: dir })).toThrow(/Two extensions are called "billing"/);
    config({ script: 'dist/extension.js', extensions: [{ id: 'customers' }] });
    expect(() => resolvePreview({ cwd: dir })).toThrow(/extensions\[0\] needs an "id" and a "script"/);
    config({ script: 'dist/extension.js', asks: { pickColour: ['red'] } });
    expect(() => resolvePreview({ cwd: dir })).toThrow(/asks\["pickColour"\] needs "answers"/);
    write('sdux.dev.json', '{ nope');
    expect(() => resolvePreview({ cwd: dir, script: 'dist/extension.js' })).toThrow(/not valid JSON/);
  });
});

describe('startPreview', () => {
  const start = async (port: number, extra: object = {}, options: PreviewOptions = {}) => {
    write('portal/index.html', '<!doctype html><div id="root"></div>');
    write('portal/portal.js', '/* portal */');
    write('portal/style.css', 'body{}');
    config({ id: 'billing', script: 'dist/extension.js', manifest: { name: 'Billing' }, methods: { 'portal.getUser': { name: 'Ada' } }, port, ...extra });
    running = await startPreview(resolvePreview({ cwd: dir }), { portalDir: join(dir, 'portal'), ...options });
    return running;
  };
  const sha = (text: string) => `sha384-${createHash('sha384').update(text).digest('base64')}`;

  it('serves a registry that pins each script to the file on disk', async () => {
    const preview = await start(5271);
    expect(preview.url).toBe('http://localhost:5271');
    expect(preview.extensionOrigin).toBe('http://127.0.0.1:5272');
    const read = async () => (await fetch(preview.registryUrl)).json();
    expect(await read()).toEqual({
      sdux: 'registry',
      v: 1,
      extensions: [{ name: 'Billing', id: 'billing', script: 'http://127.0.0.1:5272/billing/extension.js', integrity: sha('console.log(1)') }],
    });
    write('dist/extension.js', 'console.log(2)');
    expect((await read()).extensions[0].integrity).toBe(sha('console.log(2)'));
  });

  it('serves the script from the other site, to any origin, and nothing outside its directory', async () => {
    const preview = await start(5273);
    write('secret.txt', 'no');
    const script = await fetch(`${preview.extensionOrigin}/billing/extension.js`);
    expect(await script.text()).toBe('console.log(1)');
    expect(script.headers.get('access-control-allow-origin')).toBe('*');
    expect(script.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect((await fetch(`${preview.extensionOrigin}/billing/%2e%2e/secret.txt`)).status).toBe(404);
    expect((await fetch(`${preview.extensionOrigin}/unknown/extension.js`)).status).toBe(404);
  });

  it('serves the portal page at every address, and its settings', async () => {
    const preview = await start(5275);
    for (const path of ['/', '/billing', '/billing/invoices/7']) {
      const page = await fetch(`${preview.url}${path}`);
      expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(await page.text()).toContain('id="root"');
    }
    expect(await (await fetch(`${preview.url}/_sdux/portal.js`)).text()).toBe('/* portal */');
    expect(await (await fetch(`${preview.url}/_sdux/preview.json`)).json()).toEqual({ methods: { 'portal.getUser': { name: 'Ada' } }, asks: {}, identities: [], metadata: {}, tokens: {}, home: 'billing' });
  });

  it('tells whoever is listening when the script is rebuilt', async () => {
    const preview = await start(5277);
    const events = await fetch(`${preview.url}/_sdux/events`);
    const reader = events.body!.getReader();
    const decoder = new TextDecoder();
    expect(decoder.decode((await reader.read()).value)).toContain(': connected');
    write('dist/unrelated.txt', 'x');
    write('dist/extension.js', 'console.log(3)');
    const { value } = await reader.read();
    expect(decoder.decode(value)).toBe('event: changed\ndata: {"extensions":["billing"]}\n\n');
    await reader.cancel();
  });

  it('tells a portal on another site too, from where the scripts are served', async () => {
    const preview = await start(5281);
    expect(preview.scripts).toEqual({ billing: 'http://127.0.0.1:5282/billing/extension.js' });
    const events = await fetch(`${preview.extensionOrigin}/_sdux/events`);
    expect(events.headers.get('access-control-allow-origin')).toBe('*');
    expect(events.headers.get('content-type')).toBe('text/event-stream');
    const reader = events.body!.getReader();
    const decoder = new TextDecoder();
    expect(decoder.decode((await reader.read()).value)).toContain(': connected');
    write('dist/extension.js', 'console.log(4)');
    expect(decoder.decode((await reader.read()).value)).toContain('event: changed');
    await reader.cancel();
  });

  it('serves over https when given a certificate', async ({ skip }) => {
    try {
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'), '-days', '1', '-subj', '/CN=localhost'], { stdio: 'ignore' });
    } catch {
      return skip(); // no openssl here to make a certificate with
    }
    const preview = await start(5283, {}, { tls: { cert: readFileSync(join(dir, 'cert.pem'), 'utf8'), key: readFileSync(join(dir, 'key.pem'), 'utf8') } });
    expect(preview.url).toBe('https://localhost:5283');
    expect(preview.scripts).toEqual({ billing: 'https://127.0.0.1:5284/billing/extension.js' });
    const get = (url: string) =>
      new Promise<string>((done, fail) => {
        request(url, { rejectUnauthorized: false }, (res) => {
          let body = '';
          res.on('data', (chunk: Buffer) => (body += chunk.toString()));
          res.on('end', () => done(body));
        })
          .on('error', fail)
          .end();
      });
    expect(await get(preview.scripts.billing!)).toBe('console.log(1)');
    expect((JSON.parse(await get(preview.registryUrl)) as { extensions: { script: string }[] }).extensions[0]!.script).toBe('https://127.0.0.1:5284/billing/extension.js');
  });

  it('says so when the port is taken', async () => {
    await start(5279);
    await expect(startPreview(resolvePreview({ cwd: dir }), { portalDir: join(dir, 'portal') })).rejects.toThrow('Port 5279 is in use. Choose another with --port.');
  });
});
