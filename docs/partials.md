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
- Both manifests must agree (see [Grants](#grants)). Otherwise the render is refused.
- If the other extension is not in the portal, only the slot is affected: the
  rest of the page is drawn, and the slot is filled if that extension is added
  later. See [When the other extension is missing](#when-the-other-extension-is-missing).

The embedding extension gets no handle on the result. It cannot read the
partial's tree, update nodes inside it, or receive its actions.

## Grants

Embedding takes two declarations, both in the manifests the portal registers:

```ts
host.register({ id: 'hello', script: '…',
  requires: { embed: ['customers:/customers/:id/card'] } });      // what it needs

host.register({ id: 'customers', script: '…',
  permits: { embed: { '/customers/:id/card': ['hello'] } } });    // what it offers, and to whom
```

- A partial is embeddable only if the embedder `requires` it **and** its
  owner `permits` that embedder. `'*'` in `permits` admits any extension that
  requires it. `'<extension>:*'` in `requires` asks for whatever that
  extension permits.
- The pattern in the manifest is the same string passed to `ext.partial`.
  The host matches the requested route against the owner's permitted
  patterns, lets the most specific one decide, and tells the owner which
  pattern it authorised. A general grant therefore never opens a narrower
  partial, and a partial missing from `permits` is not embeddable by anyone.
- Because both sides are static, a refused embed is rejected at once and
  never starts the other extension. The owner still receives `embedder` and
  can refuse at runtime on top.
- `host.unmetRequirements()` lists `requires` entries nobody satisfies.

Cross-extension calls work the same way, with `requires.call: ['billing.total']`
on the caller and `permits.call: { total: ['reports'] }` on the provider. Give
the provider's manifest a contract for the method and the host also checks
what is sent and what comes back: see [methods.md](methods.md).

## When the other extension is missing

An extension the manifest `requires` a partial of may not be in this portal.
Its slot then has the status `notFound`, and the page around it stands. The
host fills the slot when the extension is registered, and empties it again
when it is removed. If the one that arrives does not permit the embedder, the
slot is `forbidden`. None of this needs code in the embedder.

To show something else instead, ask first:

```ts
const customers = ext.extension('customers');
if (await customers.supports.partial('/customers/42/card')) { … }
```

It is `true` when that extension is in the portal and both manifests agree on
the route. It starts nothing, and does not say that customer 42 exists.
`customers.onChange(…)` says when to ask again.
[`examples/extension-storage`](../examples/extension-storage) does this for
its access page.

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

`status` is `loading`, `ready`, `notFound`, `forbidden` or `error`. A handler
that has nothing to show returns `{ notFound: true }` or
`{ status: 'forbidden' | 'error' | 'notFound', message }`; `message` is plain
text for the user and arrives as a prop beside `status`. `error` text, set
when the owner failed or is not in the portal, is for developers. See
[routing.md](routing.md#when-there-is-no-page-to-show).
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

A partial can also be shown in a dialog or an aside instead of a page slot;
see [overlays.md](overlays.md). When the same partial may be on screen in
several places at once, return a function from the handler to make it a live
view, so every copy follows the data; see [state.md](state.md).

## Failure and limits

- The owner is loaded on demand. If it fails, hangs or is unloaded, only its
  slots show an error; the embedding page carries on. When the owner is
  loaded again, those slots are requested again automatically.
- Partials may embed further partials, up to `maxPartialDepth` (default 4).
  The same limit stops cycles.
- An extension cannot embed its own partial.
