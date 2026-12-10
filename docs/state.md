# State and live views

An extension often shows the same data in more than one place: a card in a
page and the same card in an aside, a count in a header and in a list. Each
place is a separate surface, and `ext.update` changes one of them. Keeping
them in step by hand means remembering every surface that shows the data.

A **live view** removes that bookkeeping. The tree is declared as a function
of the extension's **state**; when the state changes, the SDK runs the
function again and renders the result, on every surface that uses it.

This is entirely inside the extension. The portal and the host see ordinary
renders, and nothing about the protocol changes.

```ts
const notes = ext.stateMap<string, number>(() => 0); // one count per customer

const addNote = (_event: null, _params: null, context: { customer: string }) =>
  notes.update(context.customer, (count) => count + 1);

// Returning a function, rather than a tree, makes the partial live.
ext.partial('/customers/:key/card', ({ params }) => () =>
  ui.card({ title: params.key, context: { customer: params.key } }, [
    ui.text({ text: `Notes: ${notes.get(params.key)}` }),
    ui.button({ label: 'Add note', onClick: ext.action(addNote) }),
  ]));
```

The handler does not need to know where it was clicked. Every copy of the
card that is on screen, in a page or an overlay, shows the new count.

## State

`ext.state(initial)` returns an object with:

- `get()`: the current value. Reading it inside a view function ties that
  view to this state.
- `set(value)`: replace the value.
- `update(fn)`: replace it with one computed from the current one.

State is compared by identity, so **replace objects rather than mutating
them**: `filters.update((all) => ({ ...all, status }))`, not
`all.status = status`.

It is ordinary memory in the extension. It is not shared with other
extensions, and it is gone if the extension restarts.

## How much state to keep

State is a cache of what is on screen, not the system of record. A value
made with `ext.state` at the top of the extension lives as long as the
extension does, so one object holding every record ever loaded only grows.
Three ways to keep it bounded, by what the data is:

| The data is | Use | It is let go when |
| --- | --- | --- |
| One value for the whole extension (the signed-in user, a filter, a selection) | `ext.state` at the top level | Never, and that is fine: it does not grow |
| Per record, shown in more than one place (a customer's note count) | `ext.stateMap` | Nothing on screen has read that key for `keepMs` |
| Per copy of a partial or overlay (expanded or not, a draft, a page number) | `ext.state` inside the handler | That copy leaves the screen |

### State per key: `ext.stateMap`

```ts
const notes = ext.stateMap<string, number>((id) => saved.get(id) ?? 0, { keepMs: 30_000 });
```

- `get(key)` returns the value for one key, calling the `initial` function
  the first time. Inside a view function it ties the view to **that key
  only**: a change to another customer does not rebuild this card.
- `set(key, value)` and `update(key, fn)` change one key and redraw the views
  that read it.
- A key that no view reads is forgotten after `keepMs` (30 seconds unless
  you say otherwise). The delay means going to another page and back, or
  closing an aside and opening it again, finds the value still there.
  `keepMs: Infinity` keeps keys until you remove them.
- `has(key)`, `delete(key)`, `clear()` and `size` do what they say. A view
  showing a deleted key is redrawn with a fresh `initial` value.

Because a key can be forgotten, **keep the data itself somewhere it can be
read again** (your backend, or a store of your own) and let `initial` read
it. A value that exists only in the map is lost when its last card closes:

```ts
const addNote = async (_event: null, _params: null, context: { customer: string }) => {
  const count = await api.addNote(context.customer); // the backend is the record
  notes.set(context.customer, count);                // the map is what is on screen
};
```

`initial` is synchronous. For data that has to be fetched, start with a
placeholder and set the key when the answer arrives:

```ts
const customers = ext.stateMap<string, Customer | undefined>((id) => {
  void api.customer(id).then((customer) => customers.set(id, customer));
  return undefined; // the view shows a spinner until the set above
});
```

### State per copy

State made inside a partial or overlay handler belongs to that one copy. Two
copies of the same card each get their own, and it is unreachable, and so
freed, once the copy is gone:

```ts
ext.partial('/customers/:key/card', ({ params, action }) => {
  const details = ext.state(false);
  const toggle = action(() => details.update((open) => !open));
  return () =>
    ui.card({ title: params.key }, [
      ...(details.get() ? [ui.text({ text: `Since ${customers[params.key].since}` })] : []),
      ui.button({ label: details.get() ? 'Hide details' : 'Show details', onClick: toggle }),
    ]);
});
```

The handler's `action` is `ext.action` for closures like `toggle`: it is
released with the copy. `ext.action` itself keeps every function it is given
for the life of the extension, which suits handlers declared once at the top
and not one made per copy. Create actions in the handler, not inside the
view function, which runs on every redraw.

## Views

| Where | How to make it live |
| --- | --- |
| A partial | Return `() => tree` from the handler instead of a tree |
| Inline overlay content | Same: `content: ({ close }) => () => tree` |
| A page surface | `await ext.view('main', () => tree)` |

- The view function must be synchronous and should only build a tree. The
  setup around it (in the partial handler, or before `ext.view`) runs once.
- Only state read while the function runs counts. A view is rendered again
  when any of it changes, and not for state it never read.
- A partial's view ends when its slot or overlay goes away. A page's view
  ends when the surface is rendered some other way (`ext.render`, another
  `ext.view`) or disposed, or when you call `dispose()` on what `ext.view`
  returned.
- `ext.view` resolves once the first render has been accepted and rejects if
  it is refused, like `ext.render`.

## What happens on a change

- **Changes are batched.** Several `set` calls in one handler produce one
  render per affected view, shortly after the handler yields.
- **Unchanged output is not sent.** If the function returns the same tree as
  last time, nothing goes to the portal.
- **Only what changed is sent, where nodes have ids.** The view's new tree
  is compared with the last one and the difference goes to the portal as a
  patch: the nodes that changed, named by `id`. The host applies it, checks
  the whole result as it would a render, and gives the portal the whole
  tree, so a portal needs to do nothing to benefit. See below.
- **The portal handles it as it does any re-render**: form input is kept by
  form id, embedded partials keep their slots.
- **Do not mix `ext.update` with a live view** on the same surface. The next
  redraw replaces whatever the update changed.
- A failed re-render is logged in the extension's console and the view keeps
  going.

## Ids make changes small

Nodes are matched between one redraw and the next by `id`, so where the ids
are decides how much is sent:

- A node whose props changed is sent alone if it has an id. Without one, its
  nearest ancestor with an id is sent, with everything under it.
- When a list gains, loses or reorders children, the parent is sent with
  only the new children in full. Children that were already there are
  referred to by id, and any that also changed are patched in turn.
- Give the root an id. A tree whose root has none, or changes type, is always
  sent whole.
- Ids must be unique within the tree, as `ext.update` already requires.

So for a table of a thousand rows: an id on the table and on each row means
one changed cell sends one row, and one added row sends that row and a list
of ids.

When a patch would not be much smaller than the tree, or the portal is an
older one that does not take patches, the whole tree is sent as before.
Nothing in an extension's code depends on which happened.

What a patch saves is the copying across the boundary. The host still checks
the whole tree after each one, which is what keeps a patch from being a way
round validation.

## Data kept elsewhere

If the data lives in a store of your own, skip `ext.state` and say when to
redraw:

```ts
const view = await ext.view('main', () => page(store.snapshot()));
store.subscribe(() => view.refresh());
```

For a Yjs document, `watch` from `@sduxio/yjs/extension` does this for you:
`watch(ext, doc.getMap('invoice')).get()` inside a view function. For state
that the portal's users edit too, see [channels.md](channels.md).

`ext.flush()` renders pending changes immediately and resolves when the
portal has them. Tests are the usual reason to need it.

## Between extensions

State stays inside one extension's sandbox. One extension cannot observe
another's, and there is not yet a way for one to tell another that something
changed, short of calling a method the other exposes.
