# Routing

The portal owns the address bar. Each extension owns the URLs under one
prefix, its **mount**, and routes everything below it itself.

## Mounts

```ts
host.register({ id: 'billing', entry: 'https://billing.example.com/ext/', mount: '/billing' });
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

## Resources: going somewhere by type and id

Links between extensions would otherwise need each to know the other's URLs.
An extension that manages a kind of thing can declare it instead, in its
manifest:

```ts
host.register({
  id: 'storage',
  entry: '…',
  resources: {
    'storage.account': {
      label: 'Storage account',
      route: '/instances/:id',                       // its main page, below the mount
      views: { access: '/instances/:id/access' },    // other pages that can be asked for by name
    },
  },
});
```

Now anyone can point at an account by naming the type and the id, and only
`storage` knows where its pages live:

```ts
import { resourceLink } from '@sdux/core';

// in any extension: wherever a link can be written
ui.link({ text: 'backups', href: resourceLink('storage.account', 'backups') });
ext.navigate(resourceLink('storage.account', 'backups', 'access'));

// in the portal
const target = host.resolveResource({ type: 'storage.account', id: 'backups' });
if (target) router.navigate(target.url);   // { extensionId: 'storage', url: '/storage/instances/backups' }
```

- `resourceLink` writes `resource:<type>/<id>[/<view>]`. The host turns it into
  the owner's URL in `resolveLink`, so `sdux.link`, menu items, breadcrumbs
  and `ext.navigate` all take one with no further work in the portal.
- A type has one owner; registering a second is an error. Type names are
  lowercase words joined by dots. Each route has `:id` once and no other
  parameter. An id may be any non-empty string; it is URL-encoded into the
  path and the owner's route handler gets it back decoded.
- A view the type does not have falls back to the resource's main page, so
  links survive the owner renaming or dropping a view. `resolveResource`
  returns `view` only when the one asked for was found.
- Every resource also has an address that does not depend on who owns it:
  `/resource/<type>/<id>[/<view>]` (`host.resourceUrl(ref)`). Navigating
  there lands on the owner's page, and `bindHistory` puts the owner's URL in
  the address bar. Use it for links from outside the portal: an email, another
  system. Move it with the `resourcePath` host option, or pass `false` to do
  without; no extension can be mounted beneath it.
- A link to a type nobody has declared resolves to that address, which
  nobody owns. Following it is an ordinary navigation that ends `notFound`,
  with `resource` naming the type and id, so the portal can say what is
  missing (see below). If the owner is registered while the portal is there,
  the page becomes the owner's. Types come and go with their extension.
- Linking needs no grant, as with any other link into another extension: the
  owner still decides what its page shows. Embedding another extension's
  content is a different matter, covered by [partials](partials.md).
- `host.resourceTypes()` lists what is declared, for a portal that wants to
  build its own menus or search from it.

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
| `notFound` | Nobody owns the URL, no route matched, or the handler said so | `resource`, for a resource address nobody manages |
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
| `host.resolveResource({ type, id, view? })` | Which extension owns a resource, and the URL of its page |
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
