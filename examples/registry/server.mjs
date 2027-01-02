// A reference registry: the service a portal asks which extensions it has.
//
// SDUX defines only the document it serves (`GET /registry.json`, see
// docs/registry.md). Everything else here is this example's own choice: the
// applications it knows, keeping which are switched on in memory, and the
// small API the example portals use to add and remove one.
//
//   GET    /registry.json       the registry document: a manifest for each application that is on
//                               ?user=<name> says who is asking, and decides which profiles they are offered
//   GET    /applications        the applications that can be added or removed: [{ id, name, enabled }]
//   PUT    /applications/:id    switch one on
//   DELETE /applications/:id    switch one off
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

/**
 * The manifests this registry can hand out. `optional` ones start switched
 * off and can be added from a portal's catalogue; it is not part of a manifest.
 *
 * The registry, not the extension, says what an extension may reach
 * (`network`) and pins the exact script that is started (`integrity`, worked
 * out below from the file as built).
 */
const applications = ({ extensions, sync, local }) => [
  {
    id: 'hello',
    name: 'Hello',
    mount: '/hello',
    script: `${extensions}/extension-hello/dist/extension.js`,
    // What hello needs from other extensions...
    // ...and from the portal: a token for the shared directory service. `self` needs no entry here.
    requires: { embed: ['customers:/customers/:key/card'], tokens: ['directory'] },
    tokens: { self: { audience: 'api://hello', origins: ['https://hello-api.example.com'] } },
  },
  {
    id: 'customers',
    name: 'Customers',
    script: `${extensions}/extension-customers/dist/extension.js`,
    // ...and who customers lets use what it offers. Access needs both.
    permits: { embed: { '/customers/:key/card': ['hello'] } },
  },
  {
    id: 'notes',
    name: 'Notes',
    script: `${extensions}/extension-notes/dist/extension.js`,
    // Its sync server is on another origin, so the registry has to allow it.
    network: [sync],
    // A token for that server.
    tokens: { self: { audience: 'api://notes' } },
  },
  // It may connect only to where its script came from. Nothing about that is up to the extension.
  { id: 'rogue', name: 'Rogue', script: `${extensions}/extension-rogue/dist/extension.js` },
  {
    id: 'storage',
    name: 'Storage accounts',
    version: '1.4.0',
    optional: true,
    script: `${extensions}/extension-storage/dist/extension.js`,
    // Another version of it, deployed beside the first. Whoever is offered it can switch to it; nobody else can.
    profiles: {
      canary: { version: '2.0.0-canary', script: `${extensions}/extension-storage/dist/extension.canary.js` },
      // The copy a developer is working on, served from their own machine (`sdux-dev`, docs/preview.md).
      // The address is fixed here: the browser cannot point it anywhere else. No hash: the file changes as they work.
      local: { version: null, script: `${local}/storage/extension.js`, integrity: null },
    },
    // One page of every account is the access application's card.
    requires: { embed: ['access:/resources/:type/:id/assignments'] },
  },
  {
    id: 'access',
    name: 'Access control',
    optional: true,
    script: `${extensions}/extension-access/dist/extension.js`,
    permits: { embed: { '/resources/:type/:id/assignments': ['storage'] } },
  },
  // The wiki mentions a ticket, which is a link only while ticketing is on. Links need nothing in either manifest.
  // Asking ticketing for a ticket does, in both.
  { id: 'wiki', name: 'Wiki', optional: true, script: `${extensions}/extension-wiki/dist/extension.js`, requires: { ask: ['ticketing.pickTicket'] } },
  { id: 'ticketing', name: 'Ticketing', optional: true, script: `${extensions}/extension-ticketing/dist/extension.js`, permits: { ask: { pickTicket: ['wiki'] } } },
];

/**
 * Who is offered profiles. Stands in for whatever the registry knows about
 * the person asking: a real one reads that from their session, never from
 * the address. Everyone else gets each extension's default and no choice.
 */
const developers = new Set(['ada']);

/**
 * `extensions`: the origin the extensions' scripts are served from.
 * `sync`: the notes example's sync server.
 * `local`: the site a developer serves their own copy of an extension from.
 * `scriptFile(url)`: where a script URL is on disk, to hash it.
 */
export function startRegistry({ port, host = '127.0.0.1', extensions, sync, local = 'http://127.0.0.1:5171', scriptFile }) {
  const known = applications({ extensions, sync, local });
  const enabled = new Set(known.filter((application) => !application.optional).map((application) => application.id));

  const integrity = async (script) => `sha384-${createHash('sha384').update(await readFile(scriptFile(script))).digest('base64')}`;
  const pinned = async (fields) => (fields.script && fields.integrity !== null ? { ...fields, integrity: await integrity(fields.script) } : fields);
  /**
   * The document for one reader. Profiles they may not use are left out
   * here, on the server: a portal can switch only between what it was sent.
   * (`filterProfiles` in `@sduxio/core/host` does the same for a registry written with it.)
   */
  const document = async (user) => ({
    sdux: 'registry',
    v: 1,
    extensions: await Promise.all(
      known
        .filter((application) => enabled.has(application.id))
        .map(async ({ optional, profiles = {}, ...manifest }) => {
          const offered = developers.has(user) ? Object.entries(profiles) : [];
          return {
            ...(await pinned(manifest)),
            ...(offered.length ? { profiles: Object.fromEntries(await Promise.all(offered.map(async ([name, fields]) => [name, await pinned(fields)]))) } : {}),
          };
        }),
    ),
  });

  const server = createServer(async (req, res) => {
    // The portals are other sites. This registry holds nothing private; one that does would name them and check who is asking.
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, PUT, DELETE', 'cache-control': 'no-store' };
    const json = (status, body) => res.writeHead(status, { ...headers, 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(body));
    try {
      const { pathname: path, searchParams } = new URL(req.url, 'http://x');
      if (req.method === 'OPTIONS') return void res.writeHead(204, headers).end();
      if (req.method === 'GET' && path === '/registry.json') return void json(200, await document(searchParams.get('user')));
      if (req.method === 'GET' && path === '/applications') {
        return void json(200, known.filter((application) => application.optional).map(({ id, name }) => ({ id, name, enabled: enabled.has(id) })));
      }
      const application = known.find(({ id, optional }) => optional && path === `/applications/${id}`);
      if (application && req.method === 'PUT') return void (enabled.add(application.id), res.writeHead(204, headers).end());
      if (application && req.method === 'DELETE') return void (enabled.delete(application.id), res.writeHead(204, headers).end());
      json(404, { error: 'Not found' });
    } catch (error) {
      json(500, { error: String(error?.message ?? error) });
    }
  });
  return new Promise((done) => server.listen(port, host, () => done(server)));
}
