import { createHash } from 'node:crypto';
import { watch, type FSWatcher } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { basename, dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ResolvedPreview } from './config';

const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.map': 'application/json' };
/** By file name, or by a bare extension such as `.json`. */
const type = (file: string) => `${TYPES[extname(file) || file] ?? 'application/octet-stream'}; charset=utf-8`;

export interface Preview {
  /** The portal: open this. */
  url: string;
  /** The other site, which the extensions' scripts are served from. */
  extensionOrigin: string;
  /** Where each extension's script is served, by id: what a registry's local profile names. */
  scripts: Record<string, string>;
  /** The registry document the portal reads. */
  registryUrl: string;
  close(): Promise<void>;
}

export interface PreviewOptions {
  /** Where the built portal page is. Default: beside this file, as published. */
  portalDir?: string;
  /** Rebuild notifications. Default true. */
  watch?: boolean;
  /**
   * Serve over `https` with this certificate (PEM), for a portal that is
   * itself on `https` in a browser that will not load `http` from it, even
   * from this machine. The certificate has to be one the browser trusts for
   * `localhost` and `127.0.0.1`; `mkcert localhost 127.0.0.1` makes one.
   */
  tls?: { cert: string; key: string };
}

/** Where rebuild notifications are served, on both sites: a stream of `changed` events (server-sent events). */
export const EVENTS_PATH = '/_sdux/events';

/**
 * Serve a portal for the given extensions. Two sites, as in production: the
 * portal on `localhost`, the extensions' scripts on `127.0.0.1`, so the
 * portal and an extension are different origins and the sandbox, the worker
 * and the network policy are the real ones.
 */
export async function startPreview(preview: ResolvedPreview, options: PreviewOptions = {}): Promise<Preview> {
  const portalDir = options.portalDir ?? join(dirname(fileURLToPath(import.meta.url)), 'portal');
  const scheme = options.tls ? 'https' : 'http';
  const extensionOrigin = `${scheme}://127.0.0.1:${preview.port + 1}`;
  const scriptUrl = (id: string, script: string) => `${extensionOrigin}/${id}/${basename(script)}`;

  /** The registry a portal would be given: each script pinned to the file as it is on disk right now. */
  const registry = async () => ({
    sdux: 'registry',
    v: 1,
    extensions: await Promise.all(
      preview.extensions.map(async ({ id, script, manifest }) => ({
        ...manifest,
        id,
        script: scriptUrl(id, script),
        integrity: `sha384-${createHash('sha384').update(await readFile(script)).digest('base64')}`,
      })),
    ),
  });

  // Whoever is watching is told when a script is rebuilt, and reads the registry again.
  const listeners = new Set<ServerResponse>();
  const watchers: FSWatcher[] = [];
  if (options.watch !== false) {
    for (const directory of new Set(preview.extensions.map(({ script }) => dirname(script)))) {
      const names = new Set(preview.extensions.filter(({ script }) => dirname(script) === directory).map(({ script }) => basename(script)));
      let timer: NodeJS.Timeout | undefined;
      // The directory, not the file: a build tool usually replaces the file, and a watch on the old one goes quiet.
      watchers.push(
        watch(directory, (_event, name) => {
          if (name !== null && !names.has(name.toString())) return;
          clearTimeout(timer);
          timer = setTimeout(() => {
            // Which extensions were rebuilt, for a listener that cares about one of them.
            const changed = preview.extensions.filter(({ script }) => dirname(script) === directory).map(({ id }) => id);
            for (const listener of listeners) listener.write(`event: changed\ndata: ${JSON.stringify({ extensions: changed })}\n\n`);
          }, 100);
        }),
      );
    }
  }

  const send = (res: ServerResponse, status: number, body: string | Buffer, contentType: string, headers: Record<string, string> = {}) =>
    res.writeHead(status, { 'content-type': contentType, 'cache-control': 'no-store', ...headers }).end(body);

  /** Keep a response open and tell it about each rebuild. */
  const subscribe = (req: IncomingMessage, res: ServerResponse, headers: Record<string, string> = {}) => {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', ...headers });
    res.write(': connected\n\n');
    listeners.add(res);
    req.on('close', () => listeners.delete(res));
  };
  const serve = (handler: (req: IncomingMessage, res: ServerResponse) => void): Server => (options.tls ? createSecureServer(options.tls, handler) : createServer(handler));

  const portal = serve((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
      if (path === '/_sdux/registry.json') return send(res, 200, JSON.stringify(await registry()), type('.json'));
      if (path === '/_sdux/preview.json') {
        return send(res, 200, JSON.stringify({ methods: preview.methods, asks: preview.asks, identities: preview.identities, metadata: preview.metadata, tokens: preview.tokens, home: preview.extensions[0]!.id }), type('.json'));
      }
      if (path === EVENTS_PATH) return subscribe(req, res);
      if (path === '/_sdux/portal.js' || path === '/_sdux/style.css') {
        const file = join(portalDir, basename(path));
        return send(res, 200, await readFile(file), type(file));
      }
      // Every other path is a place in the portal.
      return send(res, 200, await readFile(join(portalDir, 'index.html')), type('.html'));
    })().catch((error: Error) => send(res, 500, `sdux-dev: ${error.message}`, 'text/plain; charset=utf-8'));
  });

  const roots = new Map(preview.extensions.map(({ id, script }) => [id, dirname(script)]));
  const extensions = serve((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
      // Another portal running one of these scripts (a registry's local profile) hears about rebuilds here.
      if (path === EVENTS_PATH) return subscribe(req, res, { 'access-control-allow-origin': '*' });
      const [, id = '', ...rest] = path.split('/');
      const root = roots.get(id);
      const file = root === undefined ? undefined : normalize(join(root, ...rest));
      if (root === undefined || file === undefined || !file.startsWith(root + sep)) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
      // The page that fetches an extension's script has no origin of its own, so the script must be offered to anyone.
      return send(res, 200, await readFile(file), type(file), { 'access-control-allow-origin': '*' });
    })().catch(() => send(res, 404, 'Not found', 'text/plain; charset=utf-8'));
  });

  const listen = (server: Server, port: number, host: string) =>
    new Promise<void>((done, fail) => {
      server.once('error', (error: NodeJS.ErrnoException) => fail(error.code === 'EADDRINUSE' ? new Error(`Port ${port} is in use. Choose another with --port.`) : error));
      server.listen(port, host, done);
    });
  await listen(portal, preview.port, 'localhost');
  try {
    await listen(extensions, preview.port + 1, '127.0.0.1');
  } catch (error) {
    portal.close();
    throw error;
  }

  const url = `${scheme}://localhost:${preview.port}`;
  return {
    url,
    extensionOrigin,
    scripts: Object.fromEntries(preview.extensions.map(({ id, script }) => [id, scriptUrl(id, script)])),
    registryUrl: `${url}/_sdux/registry.json`,
    async close() {
      for (const watcher of watchers) watcher.close();
      for (const listener of listeners) listener.end();
      for (const server of [portal, extensions]) {
        server.closeAllConnections();
        await new Promise((done) => server.close(done));
      }
    },
  };
}
