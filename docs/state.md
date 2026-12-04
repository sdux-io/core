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
const notes = ext.state<Record<string, number>>({});

const addNote = (_event: null, _params: null, context: { customer: string }) =>
  notes.update((all) => ({ ...all, [context.customer]: (all[context.customer] ?? 0) + 1 }));

// Returning a function, rather than a tree, makes the partial live.
ext.partial('/customers/:key/card', ({ params }) => () =>
  ui.card({ title: params.key, context: { customer: params.key } }, [
    ui.text({ text: `Notes: ${notes.get()[params.key] ?? 0}` }),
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
them**: `notes.update((all) => ({ ...all, [key]: n }))`, not `all[key] = n`.

It is ordinary memory in the extension. It is not shared with other
extensions, and it is gone if the extension restarts.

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
- **Each update is a whole render of that surface.** The portal handles that
  as it does any re-render: form input is kept by form id, embedded partials
  keep their slots. For a very large tree that changes often, split state so
  fewer views depend on each piece, or use `ext.update` on a surface that is
  not live.
- **Do not mix `ext.update` with a live view** on the same surface. The next
  render replaces whatever the update changed.
- A failed re-render is logged in the extension's console and the view keeps
  going.

## Data kept elsewhere

If the data lives in a store of your own, skip `ext.state` and say when to
redraw:

```ts
const view = await ext.view('main', () => page(store.snapshot()));
store.subscribe(() => view.refresh());
```

`ext.flush()` renders pending changes immediately and resolves when the
portal has them. Tests are the usual reason to need it.

## Between extensions

State stays inside one extension's sandbox. One extension cannot observe
another's, and there is not yet a way for one to tell another that something
changed, short of calling a method the other exposes.
