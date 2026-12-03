# SDUX core

Core library for **SDUX (Server Driven UX)**: a portal renders UI that is
*described* by independently hosted extensions, without ever running their
code in its own page.

- Extensions run in hidden, sandboxed, cross-origin iframes (optionally in a
  worker inside that iframe). They never touch the portal's DOM.
- Portal and extension talk JSON-RPC 2.0 over a private `MessageChannel`.
- An extension renders by sending a JSON component tree (`sdux.render`).
  The portal maps each node `type` to a real component in its own UI framework.
- Interactions are **actions**: serialisable descriptors in the tree that the
  portal wires to real event handlers and the host routes back to the extension.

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

## Repository layout

| Path | What it is |
| --- | --- |
| `packages/core` | `@sdux/core`: protocol, host runtime, extension SDK |
| `examples/portal-vanilla` | Reference portal: a plain-DOM implementation of the standard components |
| `examples/extension-hello` | A well-behaved extension: tabs, buttons, table, and a Zod-backed form |
| `examples/extension-customers` | Offers a partial that `hello` embeds in its invoice page |
| `examples/extension-rogue` | A hostile extension that tries to break out, run in a worker |
| `docs/protocol.md` | Wire protocol reference |
| `docs/routing.md` | Routing: mounts, route patterns, navigation |
| `docs/partials.md` | Partials: embedding one extension's UI in another's page |
| `docs/forms.md` | Forms: schemas across the boundary, validation tiers, conditional elements |
| `docs/security.md` | Isolation model and what a portal must do |

## Writing an extension

```ts
import { connect, ui } from '@sdux/core/extension';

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

`ui.*` are typed helpers; on the wire that tree is plain JSON:

```json
{
  "type": "sdux.tabs",
  "id": "tabs",
  "props": { "active": "overview", "onSelect": { "$action": "billing.$action-1" } },
  "children": [{ "type": "sdux.tab", "id": "overview", "props": { "label": "Overview" }, "children": [] }]
}
```

To get data back with an action, put it in a node's `context`. It is never
rendered, applies to every action at or below that node, and arrives as the
handler's third argument:

```ts
const pay = (_event: null, _params: null, context: { invoiceId: number }) => charge(context.invoiceId);

ui.card({ context: { invoiceId: 7 } }, [ui.button({ label: 'Pay', onClick: ext.action(pay) })]);
```

Each extension owns the URLs under its mount and routes within them:

```ts
ext.route('/invoices/:id', ({ params }) => showInvoice(params.id));
```

Register methods and routes straight after `connect()` resolves. To keep heavy work off
the main thread, put the code above in a worker and make the entry page just
`startWorker('extension.js')`; `connect()` works the same in both places.

## Writing a portal

```ts
import { bindHistory, createHost, createComponentRegistry } from '@sdux/core/host';

const components = createComponentRegistry<MyComponent>({ 'sdux.tabs': Tabs, 'sdux.button': Button /* … */ });

const host = createHost({ surfaces: ['main'], components: components.types() });
host.register({ id: 'billing', entry: 'https://billing.example.com/extension/' });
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

The host validates everything an extension sends before you see it. See
[docs/security.md](docs/security.md) for what remains the portal's job.

## Package entry points

| Import | Contents |
| --- | --- |
| `@sdux/core` | Protocol types, `RpcPeer`, transports, tree schema and validation, component contracts, JSON Schema interpreter |
| `@sdux/core/host` | `createHost`, manifests, iframe connector, component registry, `FormController`, `bindHistory` |
| `@sdux/core/extension` | `connect`, `startWorker`, `h` / `ui` builders, route patterns |
| `@sdux/core/testing` | In-process connector for unit tests |

## Development

```sh
pnpm install
pnpm test          # unit tests
pnpm typecheck
pnpm build
pnpm examples      # portal on http://localhost:5173, extensions on http://127.0.0.1:5174
pnpm e2e           # browser smoke test; first run: pnpm --filter sdux-examples exec playwright install chromium
```

## Licence

[MIT](LICENSE)
