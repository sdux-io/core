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
- A handler may return `{ title }` and `{ notFound: true }`. A path that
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
| `route` event | Fired at once: show this extension's surface (or your 404 if there is no owner) |
| `routed` event | Fired when the owner answers: `title`, `notFound`, or `error` |
| `navigate` event | An extension *asked* to go somewhere; nothing happens unless you act on it |

Navigation is always the portal's decision. An extension cannot change the
URL or reach `window.top`; it can only ask.
