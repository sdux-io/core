# Routing

The portal owns the address bar. Each extension owns the URLs under one
prefix, its **mount**, and routes everything below it itself.

## Mounts

```ts
host.register({ id: 'billing', script: 'https://billing.example.com/extension.js', mount: '/billing' });
```

- The mount defaults to `/<id>`. Two extensions cannot share one.
- The owner of a URL is the extension with the longest matching mount, so
  ownership is decided from manifests alone. A deep link loads only the
  extension that owns it.
- `/billing/invoices/7` belongs to `billing`, which sees the path `/invoices/7`.
  An extension never sees the part of the URL above its mount, and can be
  remounted without changing its code.
- `mount: '/'` makes an extension the fallback for URLs nobody else owns.

## In the extension

```ts
const ext = await connect();

ext.route('/', () => renderHome());
ext.route('/invoices', ({ query }) => renderList(query.page));
ext.route('/invoices/:id', async ({ params }) => {
  const invoice = await load(params.id);          // params.id is typed and URL-decoded
  if (!invoice) return { notFound: true };
  await ext.render('main', invoicePage(invoice));
  return { title: `Invoice ${invoice.number}` };
});
ext.route('/files/*', ({ params }) => renderFile(params['*']));
```

- `:name` captures one segment; a trailing `*` captures the rest.
- The most specific pattern wins (static over `:param` over `*`), whatever
  order routes are registered in. Register them straight after `connect()`.
- A handler may return `{ title }`, `{ breadcrumbs }` and `{ notFound: true }`. A path that
  matches nothing is reported as not found, unless `ext.onRoute(handler)`
  supplies a fallback.
- `ext.onLeave(fn)` runs when the portal moves to a URL this extension does
  not own. The extension keeps running, so coming back is instant.
- If the extension is started again while the portal is still at one of its
  URLs (after a crash, or `host.unload` then `host.load`), it is handed that
  route again, with the same state, and the portal sees `route` and `routed`
  as for any navigation. Everything else it held in memory is gone.

To move, ask the portal:

```ts
ext.navigate('invoices/7');                         // relative to the mount
ext.navigate('/customers/42');                      // absolute: may be another extension
ext.navigate('invoices', { replace: true, state: { scroll: 420 } });
```

`state` comes back in the route handler, including on back/forward. It is
only ever delivered to the extension that set it. `sdux.link` `href`s resolve
the same way, so `ui.link({ href: 'invoices/7' })` becomes a real anchor.

### Breadcrumbs

A page can say where it sits inside its extension:

```ts
ext.route('/instances/:id/:section', async ({ params }) => {
  // …render…
  return {
    title: `Configuration · ${params.id}`,
    breadcrumbs: [{ label: params.id, href: `instances/${params.id}` }, { label: 'Configuration' }],
  };
});
```

`href` is written like any link, relative to the mount. The host resolves it
and hands the portal `{ label, url? }` in the `routed` event (`breadcrumbs`
from `useSduxRoute()` in React); an item whose `href` is missing, external or
invalid arrives as a label only. At most 12 are kept. The trail is the part
below the extension: the portal knows its own name and the extension's, and
puts those in front. Drawing it is the portal's job, in its own top bar.

### A page with a side menu

A resource with a menu down its side (Overview, Configuration, Access
control…) needs no nested routes. Make each menu item a route of its own and
draw the same frame around each: `sdux.page` from the standard set takes a
title and a menu of links, and marks the one the user is at.

```ts
const sections = [{ id: 'overview', label: 'Overview' }, { id: 'configuration', label: 'Configuration', group: 'Settings' }];

ext.route('/instances/:id/:section', async ({ params }) => {
  await ext.render('main', ui.page({
    title: params.id,
    menu: { active: params.section, items: sections.map((item) => ({ ...item, href: `instances/${params.id}/${item.id}` })) },
  }, [contentOf(params.section)]));
  return { title: params.id };
});
```

Because every item is a URL, the back button, a reload and a pasted link all
work, and the portal's title and breadcrumbs follow along. When what belongs
under an item is another extension's (who has access, say, for any kind of
resource), put that extension's [partial](partials.md) in the content. The
menu stays routes; the partial is only how one section gets its content.
[`examples/extension-storage`](../examples/extension-storage) does both.

## Links to other extensions

Links between extensions would otherwise need each to know the other's URLs.
Instead, an extension gives some of its routes a name, where it registers them:

```ts
// in ticketing
ext.route('/projects/:project/tickets/:id', showTicket, { link: 'ticket' });
ext.route('/new', newTicket, { link: 'ticket.new' });
```

Anyone else names the extension, the link and its values, and only ticketing
knows where its pages live:

```ts
// in any other extension: wherever a link can be written
const ticketing = ext.extension('ticketing');
ui.link({ text: 'TICK-42', href: ticketing.link('ticket', { project: 'web', id: 'TICK-42', tab: 'comments' }) });
ext.navigate(ticketing.link('ticket.new', { title: 'Problem with the release' }));

// in the portal
const target = await host.findLink({ extension: 'ticketing', type: 'ticket', params: { project: 'web', id: 'TICK-42' } });
if (target.kind === 'internal') router.navigate(target.url);   // /ticketing/projects/web/tickets/TICK-42
```

- Values the route names fill its path; the rest become the query. The
  handler gets them as `params` and `query`, as from any URL. Numbers and
  booleans are written as text; `null` and `undefined` are left out.
- A value the route needs must be there, and cannot be empty, `.` or `..`.
  A link without one leads nowhere, and the console says which was missing.
- Names are lowercase words joined by dots, and belong to the extension: two
  extensions can each have a `ticket`. A route ending in `*` cannot have one.
- **Values are in the address bar**, and anyone can write a link. Put nothing
  secret in them, and never change anything just because a page was opened:
  fill in a form, and let the user send it.
- Linking needs no grant, as with any other URL: the owner still decides what
  its page shows. Embedding another extension's content is a different
  matter, covered by [partials](partials.md).

### When the other extension is not there

`sdux.link`, and an item in a `sdux.page` menu, is drawn as plain text when
its link leads nowhere, and becomes a link if that changes. So for a plain
mention there is nothing to check.

To show something else instead, ask:

```ts
await ticketing.exists();                  // is it in this portal?
await ticketing.supports.link('ticket');   // has it registered this link?
```

Both are `false` when ticketing is not there; neither throws. There is also
[`supports.method`](methods.md#finding-out-what-can-be-called) and
[`supports.partial`](partials.md#when-the-other-extension-is-missing). A view function
cannot wait, so ask outside it and keep the answer in state. `onChange` runs
when ticketing is added, removed or replaced, or its links change:

```ts
const canRaise = ext.state(await ticketing.supports.link('ticket.new'));
ticketing.onChange(async () => canRaise.set(await ticketing.supports.link('ticket.new')));
```

Whether one ticket exists, and whether this user may see it, is for
ticketing to say when the link is followed ([below](#when-there-is-no-page-to-show)).

[`examples/extension-wiki`](../examples/extension-wiki) does all of this.

### What a lookup costs

Only an extension's own code knows its links, so the first time anyone asks
for them the host starts it, in the background. That includes drawing a link
to it. The host then remembers them until the extension is taken out of the
registry, even if it is unloaded meanwhile, and asks again each time it
starts. `exists()` starts nothing.

- A page that links to five extensions may start all five. Set an
  [idle limit](lifecycle.md#unloading-idle-extensions) to have them stopped again.
- Name routes straight after `connect()`, before awaiting anything. One named
  later is taken on when it comes, but may be reported missing until then.
- An extension that does not start has no links, for now: `supports.link` is
  `false` and links to it are text. The next `supports.link` tries again.

### In the portal

`host.resolveLink` says what is known now, and starts nothing. For an
`extension:` link that is one of:

| `kind` | Meaning | Draw |
| --- | --- | --- |
| `internal` | `url` is the page | A link |
| `pending` | Nobody has asked that extension yet. Call `host.findLink(url)`; the `links` event says when to draw again | Text |
| `missing` | There is no such page. `reason` is `extension` (not in this portal), `failed` (would not start), `type` (no such link) or `params` (the values do not fit) | Text |

Draw again on `links`, on `status` with `registered`, and on `unregistered`.
`useSduxLink` in React does all of it. `host.navigate` and `bindHistory` take
such a link too. One that leads nowhere ends `notFound` (`error` if the
extension would not start) with `link` saying what was asked for. It has no
URL of its own: with `bindHistory` the address stays and a history entry is
added, so Back leaves the page. If the extension arrives while the portal is
showing that, the portal is asked to go to the page after all.

## When there is no page to show

A whole page that is missing, not allowed or failed is the portal's to draw,
so it looks the same whichever extension it happened in. The extension says
which, and may add a sentence of its own:

```ts
ext.route('/instances/:id', async ({ params }) => {
  const instance = await load(params.id);
  if (!instance) return { notFound: true, message: `There is no account called “${params.id}”.` };
  if (!instance.canRead) return { status: 'forbidden', message: 'Only the finance team can open this account.' };
  if (instance.unreachable) return { status: 'error', message: 'The region did not answer in time.' };
  // …render…
});
```

| `status` | When | Also set |
| --- | --- | --- |
| `notFound` | Nobody owns the URL, no route matched, or the handler said so | `link`, for a link to another extension that led to no page |
| `forbidden` | The handler said the user may not see it | |
| `error` | The handler said it could not load it, or it threw, or the extension failed to start | `error`: what was thrown, for developers |

The portal gets `status` and `message` in the `routed` event and the result of
`host.navigate` (`useSduxRoute()` in React). `message` is plain text, at most
500 characters: show it as text beside your own wording. `error` is not
written for users. To try again, navigate to the same URL: the owner is
started again if it has stopped, and handed the route afresh. Both reference
portals do this in a few lines; see
[`portal-shared/outcome.ts`](../examples/portal-shared/outcome.ts).

Partials and overlays work the same way: the handler returns the same shape,
and the portal finds `status` and `message` on the partial node or the
overlay.

When only part of a page is missing (a section with nothing in it yet, a
list that failed to load) the page still stands, and the extension puts
`sdux.status` from the standard set where the content would be:

```ts
ui.status({ kind: 'error', title: 'Could not load the keys', text: 'The vault did not answer.', actionLabel: 'Try again', onAction: ext.action(reload) });
```

`kind` is `empty`, `notFound`, `forbidden` or `error`; the portal's design
system decides how each looks.

## In the portal

With no router of your own:

```ts
const router = bindHistory(host);          // or { mode: 'hash' }, { base: '/portal' }
router.navigate('/billing');               // from the portal's own menus
```

`bindHistory` routes the URL the page opened on, follows back/forward and
carries out navigation requests from extensions. External URLs are ignored
unless you pass `onExternal`. In `path` mode the server must serve the portal
page for every route.

With your own router, keep it in charge and tell the host where you are:

| Call / event | Purpose |
| --- | --- |
| `host.resolve(url)` | Which extension owns a URL, and the path below its mount |
| `host.navigate(url, { state })` | "The portal is now here": loads the owner and hands it the route |
| `host.resolveLink(extensionId, to)` | Turn an extension-written link into a portal URL or an external one |
| `host.findLink(link)` | Where a link to another extension leads, asking that extension if need be |
| `route` event | Fired at once: show this extension's surface (or your 404 if there is no owner) |
| `routed` event | Fired when the owner answers: `title`, `breadcrumbs`, and `status` with `message` when there is no page to show |
| `navigate` event | An extension *asked* to go somewhere; nothing happens unless you act on it |

Extensions can be registered and unregistered while the portal runs. If the
current URL belongs to an extension registered a moment ago, it is handed the
route at once, and `route` and `routed` fire as for a navigation. If the owner
of the current URL is unregistered, the route is delivered again: to nobody,
or to an extension whose mount lies above.

Navigation is always the portal's decision. An extension cannot change the
URL or reach `window.top`; it can only ask.
