# Lifecycle: starting, stopping and unloading idle extensions

An extension is `registered`, then `loading`, then `active`. It ends up
`unloaded` (stopped on purpose, and free to start again) or `failed` (it never
finished starting, or stopped answering). Every change is a `status` event,
with a `reason` where there is one.

## Starting

An extension exists for the host once it is registered, with
`host.register(manifest)` or from a registry document
([registry.md](registry.md)). Nothing runs until something needs it. The host starts an extension when:

- the portal navigates to a URL the extension owns;
- a partial of its is embedded in a page or opened in an overlay;
- another extension calls a method of its that the manifests permit;
- another extension asks it for something (see [asks.md](asks.md));
- somebody links to one of its pages, or asks whether they can, for the first
  time ([routing.md](routing.md#what-a-lookup-costs));
- the portal calls one of its methods with `host.call`;
- the portal calls `host.load(id)`.

`host.load` resolves once the extension has completed the handshake, and costs
nothing when it is already running. `host.invoke` is the one thing that does
not start an extension: an action belongs to a tree, and the trees of an
extension that is not running are gone, along with the handlers behind them.

An extension that is started again picks up where the portal is. If it owns
the current route it is handed that route again, and its partials that are
still embedded elsewhere are asked for again.

`host.register(manifest)` can be called at any time, not only at startup: a
portal that reads its extensions from a registry adds them as it learns of
them. The `status` event with `registered` announces a new one, and if the
portal is already at a URL it owns, it is loaded and given that route.

### In a worker, started by the portal

A manifest gives the URL of the extension's `script`:

```ts
host.register({
  id: 'billing',
  script: 'https://cdn.example.com/billing/extension.js',
  integrity: 'sha384-…',                      // optional: start only this exact file
  network: ['https://api.example.com'],       // optional: what it may connect to, besides the script's own origin
});
```

The page in the sandboxed iframe is the portal's own: a few lines that fetch
the script, start it in a worker and hand it the portal's port. The
extension's code calls `connect()`, and:

- it never runs on a main thread, so it cannot stall the portal in any
  browser, whatever it does;
- the browser lets it connect (`fetch`, `WebSocket`, `EventSource`) only to
  the origin its script came from and the origins in `network`. `['*']`
  lifts that;
- with `integrity`, a script that is not the one the portal was told to
  expect is never started, and loading fails with the reason.

What the script has to be: one bundled file (relative imports and
`importScripts` do not work), served with `Access-Control-Allow-Origin`
because the page fetching it has no origin, and written without the DOM:
there is no `window` or `document` in a worker. It cannot use `eval`.

### With a page of its own

Some extensions cannot live in a worker: they need a DOM to measure or
parse with, or a library that expects `window`. Such an extension gives an
`entry` page in place of a `script`, and a portal has to say it takes them:

```ts
const host = createHost({ surfaces: ['main'], allowEntryPages: true });
host.register({ id: 'legacy', entry: 'https://legacy.example.com/extension/' });
```

The entry page is loaded into the sandboxed iframe and calls `connect()`
there. It is still hidden, still has no access to the portal's page and
still speaks only the protocol. What it gives up is everything in the list
above: the portal sets no network policy on it, cannot pin its code, and
where the browser gives the iframe no process of its own, a busy loop in it
stalls the portal too. It may move its work to a worker itself
(`startWorker('extension.js')`), but the portal cannot check that.

Without `allowEntryPages`, registering a manifest with an `entry` throws.
Turn it on for extensions you trust, not as a convenience.

## Stopping

`host.unload(id, reason)` stops an extension and clears everything it had on
screen: each surface gets a `dispose` event, its overlays close, its channels
close, and its partials show as failed where others embedded them. The
extension is told with `sdux.shutdown` and its frame is kept for
`shutdownGraceMs` (250 ms by default) so it can react:

```ts
ext.onShutdown((reason) => saveDraft());
```

`host.unregister(id)` unloads it and forgets it: its mount and methods are
free again, an `unregistered` event fires, and if it owned the current URL
the route is delivered again so the portal can show that nothing lives there.

An extension that stops answering the heartbeat is removed at once, as
`failed (unresponsive)`.

## Unloading idle extensions

A portal with many extensions does not want every one a person has ever
opened to stay in memory. Give the host a time, and it unloads the extensions
nobody is using:

```ts
const host = createHost({
  surfaces: ['main'],
  idle: { afterMs: 5 * 60_000 },
});
```

The extension is told the reason is `idle`, and the `status` event reads
`unloaded` with reason `idle`. It starts again by any of the routes above, so
coming back to its page simply works; what it had in memory is gone, as after
a page reload, so anything worth keeping belongs on its server or in what it
saved on shutdown.

An extension counts as in use, and its clock is held at zero, while:

- it owns the current route, or a navigation is on its way to it;
- a partial of its is on screen, in a page or in an overlay;
- an overlay it opened is open;
- a portal component is listening to one of its channels;
- it has a request from the portal or another extension still to answer.

Rendering does not count. An extension that redraws itself on a timer while
nobody looks at it is exactly what this is for.

### What the host cannot see

The host knows about routes, partials, overlays and channels. It does not know
what else the portal draws. A portal that shows an extension's surface outside
the current route, in a side panel for instance, says so:

```ts
idle: {
  afterMs: 5 * 60_000,
  keep: (extensionId) => sidePanel.isShowing(extensionId),
}
```

`keep` is asked about each unused extension a few times within `afterMs`, so
keep it cheap. For a single moment of use, `host.touch(extensionId)` restarts
that extension's clock.

### Per extension

A manifest can set its own time, or opt out:

```ts
host.register({ id: 'reports', script, idleAfterMs: 30_000 }); // heavy: let go of it sooner
host.register({ id: 'presence', script, idleAfterMs: false }); // works in the background: keep it
```

`idleAfterMs` in a manifest applies whether or not the host has `idle.afterMs`.
The manifest is the portal's, not the extension's: an extension cannot keep
itself alive against the portal's wishes.

The time is not exact. The host looks four times within `afterMs`, and at
least every five seconds, so an extension goes at most a quarter of `afterMs`
late, and never more than five seconds.
