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
    { "id": "reports", "script": "reports/extension.js" }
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

## Profiles

An extension can be listed with more than one version of itself: the one
everybody gets, and named **profiles** beside it. A canary deployed next to
the stable build, last month's build kept for comparison, the copy a
developer is serving from their own machine.

```json
{
  "id": "billing",
  "version": "3.2.0",
  "script": "https://cdn.example.com/billing/3.2.0/extension.js",
  "integrity": "sha384-…",
  "network": ["https://api.example.com"],
  "profiles": {
    "canary": {
      "version": "3.3.0-rc.1",
      "script": "https://cdn.example.com/billing/3.3.0-rc.1/extension.js",
      "integrity": "sha384-…"
    },
    "local": {
      "version": null,
      "script": "http://127.0.0.1:5171/billing/extension.js",
      "integrity": null,
      "network": ["https://api.example.com", "http://127.0.0.1:8080"]
    }
  }
}
```

A profile is the entry with some fields changed:

- A field in a profile **replaces** the entry's, whole. `null` **removes**
  it. Everything else is as the entry has it.
- Any manifest field can be changed except `id`: a profile is another
  version of the same extension, with the same place in the portal.
- A profile's name is lower-case letters, digits and hyphens, starting with
  a letter, 32 at most.
- A profile that does not make a valid manifest is left out and reported in
  `problems` (with `profile` set); the entry and its other profiles stand.

A portal that reads no profiles ignores the field, as any unknown one, and
runs every extension's default.

### Who is offered which

**The registry decides, on the server, for the person asking.** A profile
that is not in the document a portal was sent does not exist for that
portal: the browser never makes up a script address, it only picks among
whole manifests it was given. So "who may run the canary" and "who may load
code from their own machine" are answered where you already check who
someone is, not in front-end code that its user can change.

Two helpers for a registry written in JavaScript, both from
`@sduxio/core/host`, both leaving the document they are given unchanged:

```ts
import { filterProfiles, resolveProfiles } from '@sduxio/core/host';

// Leave in only what this person may use. They choose among those in the portal.
const forThem = filterProfiles(document, (extensionId, profile) =>
  profile === 'canary' ? user.isStaff : user.develops(extensionId));

// Or settle it for them: one manifest per extension, no choice.
const settled = resolveProfiles(document, (extensionId) =>
  user.inCanaryRing ? 'canary' : undefined);
```

A registry in another language does the same to the JSON: drop the profiles
someone may not have before sending the document.

Three things to hold on to:

- **Send no profile to someone who should not run it.** That is the whole
  control. A document differs per person, so serve it with `no-store` and
  from behind your sign-in.
- **A profile is trusted like any entry.** It says what runs, what it may
  connect to and which tokens it may ask for. Whoever can add a profile to
  the registry can run code in the portal for everyone offered it.
- **The portal's Content-Security-Policy is the backstop.** An extension's
  script is fetched by the portal's own page, so a `connect-src` that lists
  the origins extensions are served from stops a script from anywhere else,
  whatever a document says. Leave `http://127.0.0.1:*` out of production's
  header unless you mean developers to use local profiles there.

### Choosing one in the portal

```ts
import { createProfiles, fetchRegistry } from '@sduxio/core/host';

const profiles = createProfiles(host);

async function sync() {
  const registry = await fetchRegistry('/registry.json', { init: { credentials: 'include' } });
  profiles.apply(registry);        // where the portal called applyRegistry
}
```

`profiles.apply(registry, { keep? })` does what `applyRegistry` does, running
each extension from the profile chosen for it, or from its default.

| | |
| --- | --- |
| `list()` | The extensions that were offered a choice: `{ extensionId, name, active, options: [{ profile, version, source }] }`. The default is the first option, with `profile: undefined`. |
| `active(extensionId)` | The profile in use; `undefined` for the default. |
| `select(extensionId, profile)` | Switch. The extension is replaced where it stands and the page on screen is delivered to the new one. Throws for a profile that was not offered. |
| `reset()` | Every extension back to its default. |
| `subscribe(listener)` | Called when a choice, or what is offered, changes. |

Choices are remembered for the tab (`sessionStorage`), so a reload keeps
them and a new tab starts from the defaults; `createProfiles(host, { store })`
takes somewhere else to keep them, or `false` for nowhere. A remembered
choice that the next document no longer offers is dropped and the default
runs: taking a profile away on the server takes it away everywhere, on the
portal's next look.

Give the controller to the [developer tools](devtools.md) and they show a
**Profiles** tab that does the choosing: `mountDevtools(host, { profiles })`.

The manifest of an extension running from a profile carries its name
(`manifest.profile`), so the portal can say so. Do: something visible on
every page while anything is off its default saves people from reporting
bugs in a build nobody else has. The name also reaches the portal's token
issuer (`TokenRequest.profile`, see [tokens.md](tokens.md)), which may want
to give a canary or a local build less than the released one.

### A profile on the developer's own machine

Nothing special: a profile whose `script` is a loopback address, offered to
the people who develop that extension. They run `sdux-dev` (see
[preview.md](preview.md#in-a-portal-that-is-not-yours)) or any server, pick
**local** in the developer tools, and the real portal, with real sign-in and
real neighbours, runs their copy. With `sdux-dev` serving it, the developer
tools reload the extension each time it is rebuilt, and say so where the
profile was chosen when nothing is serving it. Leave `integrity` out (`null`), since the file changes as they
work, and add to `network` whatever their local backend needs.

The address is fixed by the registry. A developer who serves on another port
changes their port, not the portal.

What browsers do with an `https` portal loading from `http://127.0.0.1`, as
tried with this repository's portal in December 2026:

| | |
| --- | --- |
| Chromium 158 | Loads. Loopback counts as a secure address. |
| Firefox 155 | Loads, likewise. |
| WebKit 26.6 | Blocked as mixed content. Serve the local copy over `https` (`sdux-dev --cert … --key …`, with the profile's `script` an `https://127.0.0.1` address), which loads in all three; or develop against a portal that is itself on `localhost`. |

Chromium may also ask the person for permission before a public site
reaches their own machine; that could not be tried here.

## Using one

```ts
import { applyRegistry, bindHistory, createHost, fetchRegistry } from '@sduxio/core/host';

const host = createHost({ surfaces: ['main'] });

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
returns `{ extensions, profiles, problems }`: each extension's default
manifest, and the [profiles](#profiles) it was offered, by id then name.

`applyRegistry(host, extensions, { keep? })` brings the host in line with the
list and reports what it did:

| | |
| --- | --- |
| `added` | Registered: the host did not have it. |
| `removed` | Unregistered: it is no longer listed. It is unloaded and its URLs belong to nobody. |
| `replaced` | Its manifest changed: unregistered, then registered anew. |
| `failed` | The host would not take it, with the reason: a mount or resource type another extension has, an `entry` page in a portal that has not set `allowEntryPages`. The rest are still applied. |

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
| `GET /registry.json` | The document: a manifest for each application that is switched on. `?user=<name>` says who is asking: `ada`, who the example portals are signed in as, is offered the storage application's `canary` and `local` profiles; anyone else gets no profiles. A real registry reads who is asking from their session. |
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
