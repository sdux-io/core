# SDUX core

[![CI](https://github.com/sdux-io/core/actions/workflows/ci.yml/badge.svg)](https://github.com/sdux-io/core/actions/workflows/ci.yml)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)
![Node: >=20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)

**Server Driven UX for portals built from independently hosted extensions.**

`@sduxio/core` lets a portal render UI that is *described* by extensions hosted
on other origins, without ever running their code in its own page. An
extension sends a JSON component tree; the portal draws it with its own
components and routes interactions back. A broken or hostile extension cannot
touch the portal's DOM, styles, cookies or other extensions.

> **Status: early development.** The packages are on
> [npm](https://www.npmjs.com/package/@sduxio/core), and the protocol and APIs
> may change before 1.0.

## Contents

- [Features](#features)
- [How it works](#how-it-works)
- [Installation](#installation)
- [Quick start](#quick-start)
- [Core concepts](#core-concepts)
- [Package entry points](#package-entry-points)
- [Examples](#examples)
- [Documentation](#documentation)
- [Development](#development)
- [Contributing](#contributing)
- [Security](#security)
- [Licence](#licence)

## Features

- **Isolation by default.** Each extension runs in a hidden, sandboxed,
  opaque-origin iframe, optionally in a worker inside it.
- **JSON-RPC 2.0 messaging.** Portal and extension talk over a private
  `MessageChannel` with `namespace.method` naming and request/response
  correlation, so both sides simply `await` calls.
- **Framework-agnostic rendering.** Extensions describe UI with a standard
  component vocabulary; the portal maps each node type to a component in
  React, Vue, plain DOM or anything else.
- **Component contracts.** Each type's props, events and children are
  declared as data and checked by the host. Portals add their own types the
  same way.
- **Validated input.** The host checks every tree, action and call an
  extension sends (size limits, unsafe URLs, namespace ownership, rate limits,
  timeouts) before the portal sees it.
- **Forms.** JSON Schema crosses the boundary, so extensions can author with
  Zod, Valibot or by hand, and the portal validates client-side.
- **Routing.** Each extension owns the URLs under its mount and declares
  routes with familiar patterns such as `/invoices/:id`.
- **Partials.** One extension can embed a piece of another's UI inside its
  own page.
- **Explicit grants.** Embedding and cross-extension calls work only when the
  consumer `requires` them and the provider `permits` them.
- **Live views.** A tree declared as a function of the extension's state is
  redrawn wherever it is shown when that state changes.
- **Channels.** State that several people edit at once, such as a shared
  document, is relayed between an extension and the component showing it
  without going through render.
- **Dialogs and asides.** An extension can ask for an overlay; the portal
  draws the frame and can always close it.
- **Asking for things.** An extension can ask for people, files or anything
  else the portal keeps to itself, or ask another extension for something of
  its; whoever is asked shows its own picker, and only what the user chose
  comes back.
- **Token brokering.** Extensions get access tokens only from the portal,
  each for an audience the portal has agreed to.
- **React bindings.** `@sduxio/react` draws trees with React and replaceable
  components; the core itself stays framework-free.
- **No runtime dependencies** in the core.

## How it works

```
 portal page                               extension (other origin)
┌──────────────────────────────┐          ┌───────────────────────────┐
│ your components  ◄─ registry │          │ sandboxed iframe / worker │
│        ▲                     │          │                           │
│   host events (render, …)    │ JSON-RPC │  connect()                │
│        │                     │◄────────►│  ext.render(surface, tree)│
│   SduxHost ── validate/route │ MsgPort  │  ext.action(handler)      │
└──────────────────────────────┘          └───────────────────────────┘
```

1. The portal registers an extension by manifest and starts its script in a
   worker, inside a sandboxed iframe.
2. The two sides handshake and switch to a private `MessagePort`.
3. The extension calls `sdux.render` with a component tree. The host
   validates it and emits a `render` event for the portal to draw.
4. Interactive props in the tree are **actions**: serialisable descriptors
   the portal wires to real event handlers. When one fires, the host routes
   it back to the extension that owns it.

## Installation

```sh
npm install @sduxio/core @sduxio/components
npm install @sduxio/react                # optional: for a portal written in React
npm install --save-dev @sduxio/testing   # optional: to test an extension
npm install --save-dev @sduxio/dev       # optional: to preview an extension in a local portal
```

The packages are ESM-only, ship their own TypeScript types and need Node 20 or
later for tooling. They are released together under one version; see the
[changelog](CHANGELOG.md).

## Quick start

### Write an extension

To start with a working repository rather than an empty one, copy
[`templates/extension`](templates/extension): an extension with a list, a
page per item and a form, its tests, a build to one file, the preview portal
and a CI workflow.

```sh
npx degit sdux-io/core/templates/extension my-extension
cd my-extension && npm install && npm run dev
```

The essentials of what is inside:

```ts
import { ui } from '@sduxio/components';
import { connect } from '@sduxio/core/extension';

const ext = await connect();

const selectTab = ({ tab }: { tab: string }) => ext.update('main', 'tabs', { active: tab });
const save = () => ext.notify('Saved', { level: 'success' });

await ext.render(
  'main',
  ui.tabs({ id: 'tabs', active: 'overview', onSelect: ext.action(selectTab) }, [
    ui.tab({ id: 'overview', label: 'Overview' }, [ui.button({ label: 'Save', onClick: ext.action(save) })]),
    ui.tab({ id: 'usage', label: 'Usage' }, [ui.text({ text: 'Nothing yet.' })]),
  ]),
);
```

`ui.*` are typed helpers. On the wire that tree is plain JSON:

```json
{
  "type": "sdux.tabs",
  "id": "tabs",
  "props": { "active": "overview", "onSelect": { "$action": "billing.$action-1" } },
  "children": [{ "type": "sdux.tab", "id": "overview", "props": { "label": "Overview" }, "children": [] }]
}
```

Register methods and routes straight after `connect()` resolves. Build this
into one script file. The portal registers its URL and starts it in a worker
itself, off every main thread and under a network policy the portal sets (see
[lifecycle.md](docs/lifecycle.md#in-a-worker-started-by-the-portal)). An
extension that needs a DOM can be a page of its own instead, in portals that
allow it ([lifecycle.md](docs/lifecycle.md#with-a-page-of-its-own)).

Test it without a browser or a portal. `@sduxio/testing` runs a real host in
the test process, so the tests run in the extension's own CI:

```ts
const portal = createTestPortal({ extension: { id: 'billing', start } });
await portal.goto('/billing');
await portal.screen.get('Save').click();
expect(portal.notifications).toMatchObject([{ message: 'Saved' }]);
```

More in [docs/testing.md](docs/testing.md).

And look at it in a portal on your own machine. `npx sdux-dev dist/extension.js`
(from `@sduxio/dev`) serves a real portal that starts your built script in a
worker, reloads it when it is rebuilt and shows anything the portal refuses:
[docs/preview.md](docs/preview.md).

### Write a portal

```ts
import { standardDefinitions } from '@sduxio/components';
import { bindHistory, createHost } from '@sduxio/core/host';

// The component contracts this portal can draw. The host checks every node against them.
const host = createHost({ surfaces: ['main'], components: standardDefinitions });
host.register({ id: 'billing', script: 'https://billing.example.com/extension.js' });
host.expose('portal.getUser', (_params, { extensionId }) => currentUserFor(extensionId));

host.on('render', ({ extensionId, surface, tree }) => {
  // Draw `tree` with your framework. For every action prop, call:
  //   host.invoke(extensionId, action, eventPayload)
});
host.on('dispose', ({ extensionId, surface }) => { /* clear it */ });

// Either let the host follow the address bar (each extension owns the URLs under its mount)...
bindHistory(host);
// ...or load extensions yourself.
await host.load('billing');
```

The host validates everything an extension sends before you see it.
[docs/security.md](docs/security.md) lists what remains the portal's job.

A portal whose applications come and go does not name them in code. It reads
a registry document, a JSON list of manifests, and follows it as it changes:

```ts
const { extensions } = await fetchRegistry('https://portal.example.com/registry.json');
applyRegistry(host, extensions); // registers what is new, removes what is gone, replaces what changed
```

SDUX defines that document, not the service behind it:
[docs/registry.md](docs/registry.md).

An entry can also list other versions of an extension, as named profiles: a
canary, or the copy a developer is serving from their own machine. The
registry decides who is sent which, and the developer tools let that person
switch between them in the real portal. See
[profiles](docs/registry.md#profiles).

In React, `@sduxio/react` does the drawing:

```tsx
import { SduxProvider, SduxSurface, useSduxHistory, useSduxRoute } from '@sduxio/react';

const host = createHost({ surfaces: ['main'], components: standardDefinitions });

function Portal() {
  const router = useSduxHistory(host);
  return (
    <SduxProvider host={host} router={router}>
      <Page />
    </SduxProvider>
  );
}

function Page() {
  const { extensionId } = useSduxRoute();
  return <SduxSurface extension={extensionId} />;
}
```

Replace entries of `standardComponents` with your own design system. More in
[docs/react.md](docs/react.md).

### Components of your own

A component type is a contract: props, events and allowed children, declared
as data. The standard set is `standardDefinitions` in `@sduxio/components`,
itself built only on the core's public API; a portal adds its
own with `defineComponent` and extensions get typed builders from the same
definition:

```ts
export const badge = defineComponent({
  type: 'acme.badge',
  props: { type: 'object', required: ['text'], properties: { text: { type: 'string' }, tone: { enum: ['good', 'bad'] } } },
  children: 'none',
});

// The props type comes from the schema: { text: string; tone?: 'good' | 'bad' }
createHost({ surfaces: ['main'], components: [...standardDefinitions, badge] }); // portal
if (ext.supports(badge.type)) builder(badge)({ text: 'Paid', tone: 'good' });    // extension
```

How each type is drawn stays the portal's business. More in
[docs/components.md](docs/components.md).

## Core concepts

### Context

To get data back with an action, put it in a node's `context`. It is never
rendered, applies to every action at or below that node, and arrives as the
handler's third argument:

```ts
const pay = (_event: null, _params: null, context: { invoiceId: number }) => charge(context.invoiceId);

ui.card({ context: { invoiceId: 7 } }, [ui.button({ label: 'Pay', onClick: ext.action(pay) })]);
```

### Forms

A form carries a JSON Schema that the portal validates as the user types. The
extension has the final say on submit and can return per-field errors.
Elements can be shown or enabled conditionally with schema predicates.

```ts
import { asJsonSchema } from '@sduxio/core';
import { z } from 'zod';

const Settings = z.object({ name: z.string().min(2), email: z.email() });

ui.form({ id: 'settings', schema: asJsonSchema(z.toJSONSchema(Settings)), onSubmit: ext.action(submit) }, [
  ui.textInput({ name: 'name', label: 'Name' }),
  ui.textInput({ name: 'email', label: 'Email', kind: 'email' }),
]);
```

More in [docs/forms.md](docs/forms.md).

### Routing

Each extension owns the URLs under its mount (by default `/<id>`) and routes
within them. Path parameters are extracted and typed from the pattern:

```ts
ext.route('/invoices/:id', ({ params }) => showInvoice(params.id));
```

A route can have a name for other extensions to link to. They never see its
URL, and where the other extension is not in the portal the link is plain text:

```ts
// ticketing extension
ext.route('/tickets/:id', ({ params }) => showTicket(params.id), { link: 'ticket' });

// wiki extension
const ticketing = ext.extension('ticketing');
ui.link({ text: 'TICK-42', href: ticketing.link('ticket', { id: 'TICK-42' }) });
if (await ticketing.supports.link('ticket')) { … }   // or show something else
```

More in [docs/routing.md](docs/routing.md).

### Partials and grants

An extension can offer a fragment of UI for others to embed, and another can
place it in its own tree. Context does not cross the boundary.

```ts
// customers extension
ext.partial('/customers/:key/card', ({ params }) => ui.card({ title: nameOf(params.key) }));

// billing extension
ui.partial({ extension: 'customers', route: '/customers/northwind/card' });
```

Embedding and cross-extension calls are granted statically in the manifests,
and both sides must agree:

```ts
host.register({ id: 'billing', script: '…', requires: { embed: ['customers:/customers/:key/card'] } });
host.register({ id: 'customers', script: '…', permits: { embed: { '/customers/:key/card': ['billing'] } } });
```

More in [docs/partials.md](docs/partials.md).

### State and live views

When the same data is shown in several places, declare the tree as a function
of state and the SDK keeps every copy up to date:

```ts
const notes = ext.stateMap<string, number>(() => 0); // one value per customer

ext.partial('/customers/:key/card', ({ params }) => () =>
  ui.text({ text: `Notes: ${notes.get(params.key)}` }));

notes.set('contoso', 3); // every card for contoso on screen is redrawn
```

`ext.state` holds a single value; `ext.stateMap` holds one per key and forgets
keys that nothing on screen shows any more.

More in [docs/state.md](docs/state.md).

### Channels

For state the portal's side writes too, such as a document open in an editor
component, an extension opens a channel and puts its reference in a prop:

```ts
const notes = ext.channel({ protocol: 'yjs', name: `notes/${id}` });
notes.onOpen(() => notes.send(everythingSoFar()));
notes.onMessage((edit) => apply(edit));

await ext.render('main', editor({ content: notes.ref }));
```

`@sduxio/yjs` builds shared Yjs documents on this: `shareDoc(ext, doc)` in the
extension, `bindDoc(channel)` or `useSduxDoc(ref)` in the portal.

The host relays the messages and does not read them; the component decides
what its content may contain. More in [docs/channels.md](docs/channels.md).

### Dialogs and asides

An extension can open a modal dialog or a side panel. The content is a
partial, given by route or inline, and can hand a result back:

```ts
const { dismissed, value } = await ext.open<{ confirmed: boolean }>({
  kind: 'dialog',
  title: 'Delete invoice',
  content: ({ close, action }) =>
    ui.button({ label: 'Delete', variant: 'danger', onClick: action(() => close({ confirmed: true })) }),
});

ext.open({ kind: 'aside', title: 'Customer', extension: 'customers', route: '/customers/northwind/card' });
```

More in [docs/overlays.md](docs/overlays.md).

### Tokens

A sandboxed extension has no session of its own, so it asks the portal for
tokens by resource name: `self` for its own backend, or a shared resource its
manifest requires. The portal performs the exchange with its identity provider.

```ts
// portal
createHost({
  surfaces: ['main'],
  tokens: {
    resources: { graph: { audience: 'https://graph.example.com' } },
    acquire: async ({ extensionId, audience, scopes }) => exchangeFor(extensionId, audience, scopes),
  },
});
host.register({ id: 'files', script: '…', tokens: { self: { audience: 'api://files' } }, requires: { tokens: ['graph'] } });

// extension
const response = await ext.fetch('https://files-api.example.com/list', { resource: 'self' });
```

More in [docs/tokens.md](docs/tokens.md).

## Package entry points

| Import | Contents |
| --- | --- |
| `@sduxio/core` | Protocol types, `RpcPeer`, transports, tree schema and validation, `defineComponent`, JSON Schema interpreter |
| `@sduxio/core/host` | `createHost`, manifests, iframe connector, component registry, `FormController`, `bindHistory` |
| `@sduxio/core/extension` | `connect`, `startWorker`, `h` / `builder`, route patterns |
| `@sduxio/core/testing` | For portal authors: an in-process connector, and `conformance`, the harness that checks a renderer against component contracts |
| `@sduxio/testing` | For extension authors: `createTestPortal`, a real host in the test process to route, click, fill forms and check outcomes against, with no browser |
| `@sduxio/dev` | For extension authors: `sdux-dev`, a local portal to preview an extension in, with reload on rebuild |
| `@sduxio/components` | The standard vocabulary: `standardDefinitions`, `ui` builders, prop types |
| `@sduxio/components/conformance` | `standardConformance`: the cases a renderer of the standard vocabulary must pass |
| `@sduxio/yjs` | Yjs documents over channels: `shareDoc` and `watch` for extensions, `bindDoc` for portals, `useSduxDoc` for React |
| `@sduxio/react` | `SduxProvider`, `SduxSurface`, `standardComponents`, hooks for components and for the portal's own UI |
| `@sduxio/devtools` | A drop-in debugging panel for any portal: `mountDevtools(host)`, or `SduxDevtools` from `@sduxio/devtools/react` |

## Examples

The repository includes a reference portal, written twice, a reference registry and six extensions. Every extension is a script the portal starts in a worker, and the portals learn which they have from the registry:

| Path | What it is |
| --- | --- |
| [`examples/portal-vanilla`](examples/portal-vanilla) | Reference portal: a plain-DOM implementation of the standard components |
| [`examples/portal-react`](examples/portal-react) | The same portal built with `@sduxio/react`, loading the same extensions |
| [`examples/registry`](examples/registry) | Reference registry: serves the document that tells the portals which extensions they have, pins each script by hash and says what each may connect to. See [registry.md](docs/registry.md) |
| [`examples/extension-hello`](examples/extension-hello) | A well-behaved extension: tabs, buttons, table, routes and a Zod-backed form |
| [`examples/extension-customers`](examples/extension-customers) | Offers a live partial that `hello` embeds in its invoice page and opens in an aside |
| [`examples/extension-storage`](examples/extension-storage) | One kind of application with many instances: a list, then a page per instance with a side menu of routes, a configuration form and breadcrumbs. Switched on in the registry from the portal's catalogue while it runs |
| [`examples/extension-access`](examples/extension-access) | Role assignments for any resource, as a partial that `storage` shows under its “Access control” menu item. Links back to what it was shown for by the name its owner gave the page |
| [`examples/extension-wiki`](examples/extension-wiki) | A page that mentions a ticket: a link while `ticketing` is in the portal, text when it is not. Asks `ticketing` for others to mention |
| [`examples/extension-ticketing`](examples/extension-ticketing) | Names its routes, so others can link to a ticket or to a new one. Answers the wiki with a picker of its own, which asks the portal who a new ticket is for |
| [`examples/extension-notes`](examples/extension-notes) | A page several people edit at once: a Yjs document synced through [Hocuspocus](https://hocuspocus.dev), edited in the React portal's TipTap editor over a channel, with a read-only summary that follows it |
| [`templates/extension`](templates/extension) | Not an example but a starting point: a repository to copy for an extension of your own, with tests, preview, build and CI |
| [`examples/extension-rogue`](examples/extension-rogue) | A hostile extension that tries to break out, and cannot: not off its worker, and not onto the network beyond its own site |

Run them with:

```sh
pnpm install
pnpm examples
```

Then open <http://localhost:5173>, or <http://localhost:5175> for the React
portal. The extensions are served from a different origin
(`http://127.0.0.1:5174`), as they would be in production.

Both portals mount the [developer tools](docs/devtools.md): the **SDUX**
button in the corner opens a panel showing the extensions, events, messages
and trees.

For the collaborative example, open <http://localhost:5175/notes> in two
windows and type in both. The extension syncs the document with a small
Hocuspocus server the dev script starts on `ws://127.0.0.1:5176`; the portal
never talks to it. The DOM portal has no editor component, so the same page
there shows only the summary, which still follows the document.

## Documentation

| Document | Covers |
| --- | --- |
| [docs/protocol.md](docs/protocol.md) | Wire protocol reference |
| [docs/security.md](docs/security.md) | Isolation model and what a portal must do |
| [docs/components.md](docs/components.md) | Component contracts: defining, checking, versioning and sharing them |
| [docs/testing.md](docs/testing.md) | Testing an extension without a browser or a portal, in its own CI |
| [docs/preview.md](docs/preview.md) | Previewing an extension in a local portal while building it |
| [docs/conformance.md](docs/conformance.md) | Checking that a renderer honours the contracts it offers |
| [docs/methods.md](docs/methods.md) | Method contracts: checked calls between extensions and the portal |
| [docs/forms.md](docs/forms.md) | Schemas across the boundary, validation tiers, conditional elements |
| [docs/routing.md](docs/routing.md) | Mounts, route patterns, navigation |
| [docs/registry.md](docs/registry.md) | The document that tells a portal which extensions it has, and how a portal follows it |
| [docs/lifecycle.md](docs/lifecycle.md) | Starting and stopping extensions, and unloading the ones nobody is using |
| [docs/partials.md](docs/partials.md) | Embedding one extension's UI in another's page, and grants |
| [docs/state.md](docs/state.md) | State and live views: keeping several surfaces in step |
| [docs/channels.md](docs/channels.md) | Channels: state several people edit at once, relayed to a component |
| [docs/overlays.md](docs/overlays.md) | Dialogs and asides opened by extensions |
| [docs/asks.md](docs/asks.md) | Asking the portal, or another extension, for something the user chooses |
| [docs/tokens.md](docs/tokens.md) | Access tokens issued by the portal for extensions |
| [docs/react.md](docs/react.md) | Building a portal with `@sduxio/react` |
| [docs/devtools.md](docs/devtools.md) | The developer tools panel, and the inspector behind it |

## Development

Requires Node 20 or later and [pnpm](https://pnpm.io) 10.

```sh
pnpm install
pnpm test          # unit tests, and the conformance cases against both reference renderers
pnpm typecheck
pnpm build
pnpm examples      # portals on http://localhost:5173 (DOM) and :5175 (React), extensions on http://127.0.0.1:5174, sync server on ws://127.0.0.1:5176
pnpm check:packages  # after a build: the packages packed, installed outside the workspace and imported, and the starter template run against them
pnpm e2e           # browser smoke test of both portals; first run: pnpm --filter sdux-examples exec playwright install chromium
pnpm e2e:preview   # the preview portal from @sduxio/dev, in a browser
```

The libraries live in [`packages/core`](packages/core),
[`packages/components`](packages/components),
[`packages/react`](packages/react), [`packages/yjs`](packages/yjs),
[`packages/devtools`](packages/devtools),
[`packages/testing`](packages/testing) and [`packages/dev`](packages/dev);
[`templates`](templates) is copied, not installed; everything under
[`examples`](examples) is for development and demonstration only and is not
published.

## Contributing

Issues and pull requests are welcome. For anything larger than a small fix,
please open an issue first so the approach can be agreed before you invest
time in it.

Before opening a pull request, make sure `pnpm typecheck`, `pnpm test` and
`pnpm e2e` pass, and add tests for behaviour you change. Changes to the wire
protocol should update [docs/protocol.md](docs/protocol.md).

Releases are cut from tags; see [RELEASING.md](RELEASING.md).

## Security

SDUX is an isolation boundary, so security reports are taken seriously.
Please do not open a public issue for a vulnerability. Report it privately
through [GitHub security advisories](https://github.com/sdux-io/core/security/advisories/new)
instead.

## Licence

[MIT](LICENSE)
