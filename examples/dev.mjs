// Builds the examples and serves them from two different sites, so the
// portal and its extensions are genuinely cross-origin:
//   portal      http://localhost:5173   (plain DOM)
//   portal      http://localhost:5175   (React, same extensions)
//   extensions  http://127.0.0.1:5174/<name>/
// and runs a Hocuspocus sync server for the notes example:
//   sync        ws://127.0.0.1:5176
// and a reference registry, which tells the portals which extensions they have:
//   registry    http://127.0.0.1:5177/registry.json
// The registry also offers the storage extension from a developer's own machine
// (its `local` profile), at http://127.0.0.1:5171: run `sdux-dev` there.
import { Server as SyncServer } from '@hocuspocus/server';
import { build, context } from 'esbuild';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startRegistry } from './registry/server.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const coreSrc = resolve(root, '../packages/core/src');
const reactSrc = resolve(root, '../packages/react/src');
const yjsSrc = resolve(root, '../packages/yjs/src');
const watch = process.argv.includes('--watch');

export const PORTAL_PORT = Number(process.env.PORTAL_PORT ?? 5173);
export const REACT_PORTAL_PORT = Number(process.env.REACT_PORTAL_PORT ?? 5175);
export const EXTENSION_PORT = Number(process.env.EXTENSION_PORT ?? 5174);
export const SYNC_PORT = Number(process.env.SYNC_PORT ?? 5176);
export const REGISTRY_PORT = Number(process.env.REGISTRY_PORT ?? 5177);
/** Where a developer serves their own copy of an extension: `sdux-dev`'s script site, by default. The registry's `local` profiles point here. */
export const LOCAL_ORIGIN = process.env.LOCAL_ORIGIN ?? 'http://127.0.0.1:5171';

const options = {
  bundle: true,
  format: 'iife', // classic scripts: a sandboxed (opaque-origin) page can load them without CORS
  target: 'es2022',
  jsx: 'automatic',
  sourcemap: 'inline',
  logLevel: 'info',
  alias: {
    '@sduxio/core/host': join(coreSrc, 'host/index.ts'),
    '@sduxio/core/extension': join(coreSrc, 'extension/index.ts'),
    '@sduxio/core': join(coreSrc, 'index.ts'),
    '@sduxio/react': join(reactSrc, 'index.ts'),
    '@sduxio/yjs/extension': join(yjsSrc, 'extension.ts'),
    '@sduxio/yjs/portal': join(yjsSrc, 'portal.ts'),
    '@sduxio/yjs/react': join(yjsSrc, 'react.ts'),
    '@sduxio/yjs': join(yjsSrc, 'index.ts'),
    '@sduxio/devtools/react': resolve(root, '../packages/devtools/src/react.ts'),
    '@sduxio/devtools': resolve(root, '../packages/devtools/src/index.ts'),
    '@sduxio/components': resolve(root, '../packages/components/src/index.ts'),
  },
  define: {
    __EXTENSION_ORIGIN__: JSON.stringify(`http://127.0.0.1:${EXTENSION_PORT}`),
    __REGISTRY_URL__: JSON.stringify(`http://127.0.0.1:${REGISTRY_PORT}`),
    __SYNC_URL__: JSON.stringify(`ws://127.0.0.1:${SYNC_PORT}`),
    __PORTAL_ORIGIN__: JSON.stringify(`http://localhost:${PORTAL_PORT}`),
    'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV ?? 'development'),
    __BUILD_NOTE__: '""',
  },
  entryPoints: {
    'portal-vanilla/dist/portal': join(root, 'portal-vanilla/src/main.ts'),
    'portal-react/dist/portal': join(root, 'portal-react/src/main.tsx'),
    'extension-hello/dist/extension': join(root, 'extension-hello/src/main.ts'),
    'extension-customers/dist/extension': join(root, 'extension-customers/src/main.ts'),
    'extension-notes/dist/extension': join(root, 'extension-notes/src/main.ts'),
    'extension-storage/dist/extension': join(root, 'extension-storage/src/main.ts'),
    'extension-access/dist/extension': join(root, 'extension-access/src/main.ts'),
    'extension-wiki/dist/extension': join(root, 'extension-wiki/src/main.ts'),
    'extension-ticketing/dist/extension': join(root, 'extension-ticketing/src/main.ts'),
    'extension-rogue/dist/extension': join(root, 'extension-rogue/src/main.ts'),
  },
  outdir: root,
};

// A second version of one extension, for the registry to offer as a profile (docs/registry.md).
const canary = {
  ...options,
  define: { ...options.define, __BUILD_NOTE__: JSON.stringify('Canary build: the next version, for those the registry offers it to.') },
  entryPoints: { 'extension-storage/dist/extension.canary': join(root, 'extension-storage/src/main.ts') },
};

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

/**
 * A portal's page, with a policy of the kind a real one should have: only its
 * own scripts run. The nonce is new each time, and the portal passes it on to
 * the host for the pages that start extensions.
 */
async function portalPage(file) {
  const nonce = randomBytes(16).toString('base64');
  return {
    policy: `script-src 'self' 'nonce-${nonce}'; worker-src blob:; object-src 'none'; base-uri 'none'`,
    body: (await readFile(file, 'utf8')).replace('<script ', `<script nonce="${nonce}" `),
  };
}

/** `shared`: a second directory to look in, so both portals can use one stylesheet. */
function serve(dir, port, host, spa = false, shared) {
  const base = resolve(root, dir);
  const server = createServer(async (req, res) => {
    let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (path.endsWith('/')) path += 'index.html';
    const file = normalize(join(base, path));
    if (!file.startsWith(base)) return void res.writeHead(403).end();
    const sendPage = async () => {
      const { policy, body } = await portalPage(join(base, 'index.html'));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': policy });
      res.end(body);
    };
    // The portal is a single page: any path that is not a file is a route.
    if (spa && ['', '.html'].includes(extname(file))) return void (await sendPage());
    try {
      const body = await readFile(file).catch((error) => {
        if (!shared) throw error;
        return readFile(normalize(join(resolve(root, shared), path)));
      });
      res.writeHead(200, {
        'content-type': `${TYPES[extname(file)] ?? 'application/octet-stream'}; charset=utf-8`,
        'cache-control': 'no-store',
        // Extensions start in a sandboxed page with an opaque origin, which needs this to fetch their script.
        'access-control-allow-origin': '*',
      });
      res.end(body);
    } catch {
      res.writeHead(404).end('Not found');
    }
  });
  return new Promise((done) => server.listen(port, host, () => done(server)));
}

export async function start() {
  if (watch) await Promise.all([options, canary].map(async (each) => (await context(each)).watch()));
  else await Promise.all([build(options), build(canary)]);
  const servers = [
    await serve('portal-vanilla', PORTAL_PORT, 'localhost', true),
    await serve('portal-react', REACT_PORTAL_PORT, 'localhost', true, 'portal-vanilla'),
    await serve('.', EXTENSION_PORT, '127.0.0.1'),
    // Which extensions the portals have. Its own service: it is trusted like the portal, and is neither of the sites above.
    await startRegistry({
      port: REGISTRY_PORT,
      extensions: `http://127.0.0.1:${EXTENSION_PORT}`,
      sync: `ws://127.0.0.1:${SYNC_PORT}`,
      local: LOCAL_ORIGIN,
      scriptFile: (url) => join(root, new URL(url).pathname),
    }),
  ];
  // Stands in for the notes extension's own backend. It keeps documents in memory and checks nothing.
  const sync = new SyncServer({ port: SYNC_PORT, address: '127.0.0.1', quiet: true });
  await sync.listen();
  const portals = { vanilla: `http://localhost:${PORTAL_PORT}/`, react: `http://localhost:${REACT_PORTAL_PORT}/` };
  return { url: portals.vanilla, portals, registry: `http://127.0.0.1:${REGISTRY_PORT}`, close: () => (servers.forEach((s) => s.close()), void sync.destroy()) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { portals } = await start();
  console.log(`\n  Portal:     ${portals.vanilla}\n  In React:   ${portals.react}\n  Extensions: http://127.0.0.1:${EXTENSION_PORT}/extension-<name>/\n  Sync:       ws://127.0.0.1:${SYNC_PORT}\n  Registry:   http://127.0.0.1:${REGISTRY_PORT}/registry.json\n`);
}
