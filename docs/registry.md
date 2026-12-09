# The registry

A portal has to learn which extensions it has. It can name them in its own
code with `host.register`, but a portal whose applications come and go needs
to be told from outside. A **registry** is whatever tells it.

SDUX defines two things and no more:

- the **document** a registry gives a portal: a list of manifests, as JSON;
- what a portal **does** with one: `parseRegistry`, `applyRegistry`.

It does not define the registry itself. A static file on a CDN, a service
with a database and an approval workflow, a document built per user from
what they are entitled to: all of them are registries if what the portal
receives is this document. How applications get into one, who may put them
there and how they are taken out again are the registry's own business.

The repository has a small one to read and run:
[`examples/registry/server.mjs`](../examples/registry/server.mjs).

## The document

```json
{
  "sdux": "registry",
  "v": 1,
  "extensions": [
    {
      "id": "billing",
      "name": "Billing",
      "script": "https://cdn.example.com/billing/extension.js",
      "integrity": "sha384-…",
      "network": ["https://api.example.com"],
      "mount": "/billing",
      "resources": { "billing.invoice": { "label": "Invoice", "route": "/invoices/:id" } }
    },
    { "id": "legacy", "entry": "https://legacy.example.com/extension/" }
  ]
}
```

| Field | |
| --- | --- |
| `sdux` | Always `"registry"`. |
| `v` | The version of this format: `1`. A portal refuses a document of a version it does not read. |
| `extensions` | The manifests. Each is exactly what `host.register` takes (see [lifecycle.md](lifecycle.md), [routing.md](routing.md), [partials.md](partials.md), [methods.md](methods.md), [tokens.md](tokens.md)); a manifest is plain data, so it is the same thing in JSON. |

Rules a portal applies when it reads one:

- **Unknown fields are ignored**, in the document and in each entry, and a
  `null` field counts as absent. A registry can carry fields of its own (an
  owner, an icon, a description for a catalogue) and a newer registry does
  not break an older portal.
- **One bad entry does not cost the others.** An entry that is not a valid
  manifest, or repeats an id already listed, is left out and reported.
- **Relative URLs** in `entry` and `script` are resolved against the URL the
  document came from.

### Who says what

The registry is trusted as much as the portal's own code: it decides what
runs. That is the point of it. What an extension may connect to (`network`),
which exact file is started (`integrity`), what it may embed, call and get
tokens for (`requires`, `permits`, `tokens`) are all in the manifest, and the
manifest comes from the registry, not from the extension. An extension never
gets to describe itself to the portal.

So serve the document from somewhere you control, over HTTPS, and decide
deliberately who can change it. If it differs per user, that is the
registry's access control, not a secret: a user can read the document their
portal was given.

## Using one

```ts
import { applyRegistry, bindHistory, createHost, fetchRegistry } from '@sdux/core/host';

const host = createHost({ surfaces: ['main'], requireWorker: true });

async function sync() {
  const { extensions, problems } = await fetchRegistry('https://portal.example.com/registry.json');
  for (const problem of problems) console.warn(`registry entry ${problem.id ?? problem.index}: ${problem.message}`);
  const changes = applyRegistry(host, extensions);
  for (const failure of changes.failed) console.warn(`${failure.id}: ${failure.message}`);
}

await sync();             // at startup, before routing the first URL
const router = bindHistory(host);
```

`fetchRegistry(url, { init?, fetch? })` is `fetch` followed by
`parseRegistry`; `init` carries credentials or headers. A portal that gets
its document another way (inlined in the page, from its own API client)
calls `parseRegistry(document, { base? })` on the parsed JSON instead. It
throws when what it was given is not a registry document, and otherwise
returns `{ extensions, problems }`.

`applyRegistry(host, extensions, { keep? })` brings the host in line with the
list and reports what it did:

| | |
| --- | --- |
| `added` | Registered: the host did not have it. |
| `removed` | Unregistered: it is no longer listed. It is unloaded and its URLs belong to nobody. |
| `replaced` | Its manifest changed: unregistered, then registered anew. |
| `failed` | The host would not take it, with the reason: a mount or resource type another extension has, an `entry` page under `requireWorker`. The rest are still applied. |

An extension whose manifest is unchanged is not touched and keeps running,
so calling `applyRegistry` again is cheap. Call it whenever the registry may
have changed: on a timer, when the tab regains focus, when your backend says
so. The page on screen follows by itself: if its owner was just added it is
delivered there, and if its owner was removed it becomes a not-found page
(see [routing.md](routing.md#when-there-is-no-page-to-show)).

Extensions the portal registers itself, in code, go in `keep`: they are left
alone whatever the document says, and a registry entry with one of those ids
is ignored.

## The reference registry

`pnpm examples` starts one at `http://127.0.0.1:5177`, and both example
portals take every extension they have from it; neither names one in its
code.

| | |
| --- | --- |
| `GET /registry.json` | The document: a manifest for each application that is switched on. |
| `GET /applications` | The applications that can be added or removed: `[{ id, name, enabled }]`. |
| `PUT /applications/:id` | Switch one on. |
| `DELETE /applications/:id` | Switch one off. |

Only the first is SDUX. The other three are this example's own way of
letting a portal's catalogue add and remove applications; a real registry
would put that behind its own API and its own permissions, or not offer it
to the portal at all.

Two things in it are worth copying. It works out each script's `integrity`
hash from the file itself, so a portal starts only the file the registry
saw. And it, not the extension, lists what each extension may connect to:
the notes example reaches its sync server only because the registry says so.
