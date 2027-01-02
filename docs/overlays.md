# Dialogs and asides

An extension can ask the portal to show something outside the page: a
**dialog**, which is modal and usually answers a question, or an **aside**,
which sits beside the page while the page stays usable. Together they are
*overlays*.

An overlay is not a surface the extension draws on at will. The extension
asks for one, the portal draws the frame, and the content is always a
[partial](partials.md): one of the extension's own, another extension's, or a
tree given inline.

To have the user pick something the portal looks after, such as people from
its directory, [ask the portal](asks.md) instead: it shows a picker of its own.

## Opening one

```ts
// Inline content: the simplest way to ask a question.
const { dismissed, value } = await ext.open<{ confirmed: boolean }>({
  kind: 'dialog',
  title: 'Delete invoice',
  size: 'sm',
  content: ({ close, action }) =>
    ui.stack({ gap: 'md' }, [
      ui.text({ text: 'Delete invoice 7?' }),
      ui.button({ label: 'Delete', variant: 'danger', onClick: action(() => close({ confirmed: true })) }),
      ui.button({ label: 'Cancel', onClick: action(() => close({ confirmed: false })) }),
    ]),
});
if (dismissed || !value?.confirmed) return;
```

```ts
// By route: a partial this extension registered. No grant is needed for its own.
ext.partial('/invoices/:id/notes', ({ params, surface }) => notesTree(params.id, surface));
ext.open({ kind: 'aside', title: 'Notes', route: '/invoices/7/notes' });

// Another extension's partial: the same grant as embedding it in a page.
const picked = await ext.open({ kind: 'dialog', title: 'Choose a customer', extension: 'crm', route: '/customers/pick' });
```

- `ext.open` returns a promise for how the overlay ended, with a `close()`
  method to close it from the opener's side. It rejects if the portal refuses.
- Awaiting a dialog inside an action handler is fine, however long the user
  takes. When an extension opens an overlay, the host stops timing the
  requests that extension was already handling, since one of them is now
  waiting on the user, and times them afresh once the overlay closes.
  Anything invoked after the overlay opened is timed as usual. So a form's
  submit handler can ask "are you sure?" and return its result afterwards.
- Do not await an aside in a handler: the page stays usable while it is
  open, and the action would stay unfinished for as long as it is.
- `ext.host.overlays` lists the kinds this portal offers. A portal that draws
  neither refuses every request.
- `title` is plain text for the portal's frame. `size` (`sm`, `md`, `lg`) is a hint.

## The content

The content is a partial handler, whichever way it was given. On top of what
any partial receives, it gets:

- `overlay`: `'dialog'` or `'aside'`, so one partial can serve a page slot
  and an overlay differently;
- `close(value?)`: end the overlay and hand `value` (any JSON) to the opener;
- `surface`: the overlay's private surface, for `ext.update` and `ext.render`
  while it is open;
- `onDispose(fn)`: runs however the overlay ends.

Return a function instead of a tree to make the content a
[live view](state.md) that follows the extension's state.

Everything that holds for partials holds here: the content is an ordinary
tree, forms work, context does not cross between opener and content, and
further partials can be embedded inside it.

## How it ends

| What happened | The opener's promise resolves with |
| --- | --- |
| The content called `close(value)` | `{ dismissed: false, value }` |
| The opener called `close()` on what `ext.open` returned | `{ dismissed: false }` |
| The user dismissed it, or the portal closed it | `{ dismissed: true }` |

- **The portal can always close an overlay** and extensions cannot refuse.
  Treat `dismissed` as "no answer", never as consent.
- Every navigation closes all open overlays, whether the portal moves to
  another extension's page or to another URL of the same one. An overlay
  belongs to the page it was opened over.
- If the opener stops, its overlays close. If the content's owner stops, the
  overlay shows an error and its content is requested again when the owner
  is back.

## Rules the host enforces

- **Only kinds the portal offers**, up to a limit: by default three dialogs
  and one aside at a time, across all extensions.
- **Only an extension on screen may open one**: the owner of the current
  page, or an extension shown inside it. Without routing (`host.navigate` was
  never called) the host cannot tell and allows it.
- **Another extension's partial needs the embed grant** in both manifests,
  exactly as for `sdux.partial`. An extension's own partials need none.
- **Only the opener and the content's owner may close it** through the
  protocol. `value` is validated like any other data from an extension.

## In the portal

```ts
const host = createHost({ surfaces: ['main'], overlays: { dialog: true, aside: { max: 1 } } });

host.on('overlay', (state) => {
  // { id, kind, extensionId, openedBy, title?, size?, status, error?, tree? }
  // Create the frame for state.id if it is new, then draw state.tree in it.
});
host.on('overlayClosed', ({ id }) => { /* remove the frame */ });

// Escape, the close button, a click outside:
host.closeOverlay(id);
```

- `overlay` fires when an overlay opens and again whenever its content or
  status changes. `status` is `loading`, `ready`, `notFound`, `forbidden` or `error` (with the owner's `message` for the user, if it gave one), as
  for partials; `tree` is present once it is `ready`.
- Everything in `tree` belongs to `extensionId`, the content's owner: send
  its actions there with `host.invoke(state.extensionId, action, event)`.
  `openedBy` is who asked, which may be a different extension.
- `host.overlays()` returns what is open, oldest first.

### What the portal must do

A dialog is the easiest place for an extension to imitate the portal ("please
sign in again"). The core limits who can open one; the rest is presentation:

- **Draw the frame yourself and say who it is from.** Show the name of
  `extensionId` from your own manifest data, outside the content. `title` is
  the opener's text: show it as text, never as the attribution.
- **Keep closing in your hands.** Give every overlay a way out that does not
  depend on the content, and call `host.closeOverlay`.
- **Make dialogs modal properly**: trap focus, restore it on close, and block
  the page behind. The reference portal uses the `<dialog>` element.

The reference portal (`examples/portal-vanilla`) implements both kinds; the
hello extension's invoice page opens a confirmation dialog with inline
content and an aside showing the customers extension's card.

## Not included yet

- The content cannot veto being closed (for unsaved changes). This is the
  same problem as leave guards on routes and will be solved with them.
- Overlays are not part of the URL: reloading the page does not reopen them.
