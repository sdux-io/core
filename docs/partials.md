# Partials

A partial is a piece of UI one extension offers for other extensions to place
inside their own pages. The embedding extension names it; the owning
extension renders it, handles its actions and keeps it up to date. Neither
runs in the other's sandbox, and neither sees the other's data.

## Offering a partial

```ts
ext.partial('/customers/:id/card', async ({ params, query, surface, embedder, onDispose }) => {
  const customer = await load(params.id);
  if (!customer) return { notFound: true };
  return ui.card({ title: customer.name, context: { customer: params.id, surface } }, [
    ui.text({ id: 'notes', text: `Notes: ${customer.notes}` }),
    ui.button({ label: 'Add note', onClick: ext.action(addNote) }),
  ]);
});
```

- Patterns work exactly as in `ext.route`, but partials are a separate set.
  A page route is never embeddable, and a partial never answers a URL.
- `surface` is a private surface created for this one embedding. Change the
  partial later with the usual calls: `ext.update(surface, 'notes', { … })`.
  The same partial can be on screen several times, each with its own surface.
- `embedder` is the id of the extension that asked. `onDispose` runs when the
  slot is removed.

## Embedding one

```ts
ui.partial({ id: 'customer', extension: 'customers', route: '/customers/42/card?compact=1' });
```

- The route (path and query) is the only thing passed to the other extension.
- Give the node an `id`. A slot with the same id, extension and route is left
  alone across re-renders; change the route and it is requested again.
- The portal must have granted it. In the embedder's manifest:
  `permissions: { embed: ['customers'] }`. Without the grant the render is refused.

The embedding extension gets no handle on the result. It cannot read the
partial's tree, update nodes inside it, or receive its actions.

## Context does not cross the boundary

A partial starts with empty context. The embedder's `context` stops at the
`sdux.partial` node, and the partial's own context never reaches the
embedder. Inside the partial, context works as usual. If the embedder needs
to tell the partial something, it goes in the route.

## What the portal sees

The host fills the slot before the portal sees the tree:

```json
{ "type": "sdux.partial", "id": "customer",
  "props": { "extension": "customers", "route": "/customers/42/card", "status": "ready" },
  "children": [ { "type": "sdux.card", "…": "the owner's tree" } ] }
```

`status` is `loading`, `ready`, `notFound` or `error` (with `error` text).
When the owner updates its partial, the host re-emits the embedding page's
tree, so the portal needs no extra subscription.

A portal's `sdux.partial` component must do one thing: below this node,
**the owning extension is `props.extension`**. That decides who actions are
invoked against (`host.invoke(owner, …)`), whose mount links resolve against
(`host.resolveLink(owner, …)`), and whose form state it is. A partial is also
a form boundary: its fields never join a form of the embedder's. Since two
extensions now share a page, scope anything keyed by node id (form state,
focus) by the partial it sits in. The reference renderer shows all of this,
and draws a visible edge around the slot.

## Failure and limits

- The owner is loaded on demand. If it fails, hangs or is unloaded, only its
  slots show an error; the embedding page carries on.
- Partials may embed further partials, up to `maxPartialDepth` (default 4).
  The same limit stops cycles.
- An extension cannot embed its own partial.
