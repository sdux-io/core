# Developer tools

`@sduxio/devtools` adds a debugging panel to any portal. It needs no wiring:
it listens to the host, and the portal's own code does not have to know it
is there.

```ts
import { mountDevtools } from '@sduxio/devtools';

if (import.meta.env.DEV) mountDevtools(host);
```

With `@sduxio/react`, as a component anywhere inside the provider:

```tsx
import { SduxDevtools } from '@sduxio/devtools/react';

<SduxProvider host={host} components={components}>
  <App />
  {import.meta.env.DEV && <SduxDevtools />}
</SduxProvider>
```

A small **SDUX** button appears in the corner, with a count of problems when
there are any. It opens the panel; Alt+Shift+D does the same.

The two dock buttons in the panel's header put it along the bottom of the
window or down the right-hand side. Drag the edge facing the page to resize
it, along that one direction; with the edge focused the arrow keys do the
same (Shift for larger steps), and a double-click puts it back. Each edge
keeps its own size. The icons are drawn by the package: it loads no images or
fonts.

### Making room for the panel

By default the panel does not cover the page: while it is open, the page is
given padding on the docked edge, as much as the panel takes, so everything
stays reachable. The first button in the panel's header turns that off, and
the panel then lies over the page; the choice is remembered.

The padding goes on the `<html>` element, added to whatever padding it has,
and is taken away when the panel closes. That moves anything laid out in the
page's flow. It cannot move what is pinned to the window: `position: fixed`
elements, or a layout sized in `vh`/`vw`. For those the panel also sets two
custom properties on `<html>` while it is making room, which a portal can use
if it cares to:

```css
.toasts {
  bottom: calc(16px + var(--sdux-devtools-bottom, 0px));
  right: calc(16px + var(--sdux-devtools-right, 0px));
}
```

If a layout does not take to the padding at all, turn it off with the button
or with `push: false`.

## What it shows

| Tab | Shows |
| --- | --- |
| Extensions | Every registered extension: status and why, mount, entry, surfaces in use, method contracts, grants, requirements nothing satisfies, and how many of its messages were refused. Buttons load, unload and reload it |
| Events | Everything the host announces, newest first: renders, updates and patches, status changes, routes, navigation, notifications, overlays, asks, and violations. Open a line for its payload |
| Messages | Each call across the boundary, in either direction, with its params, its result or error, and how long the answer took. Tokens and what users answered to an [ask](asks.md) are left out |
| Surfaces | The tree on each surface and in each overlay, as the portal was given it, node by node with props |
| Portal | What the portal offers: surfaces, component types and contract versions, portal methods, what it answers and what is waiting for an answer, overlay kinds, channel protocols, token resources, the current location |
| Profiles | Only with the `profiles` option. Each extension the registry offered this user more than one version of, with where each version comes from; pick one to run it, or go back to the defaults. See [registry.md](registry.md#profiles) |

Events and Messages can be filtered by text and by extension, narrowed to
problems only, paused and cleared. A problem that repeats without anything
else happening between, as when an extension is rate-limited, is one line
with a count.

An extension running from a profile says so on its card in Extensions. The
Profiles tab can switch only between what the registry sent this user; it
has no field to type an address into, and neither does anything behind it.
The row in use shows how that version is doing. One that would not start
says why and offers **Try again**; for a profile served from this machine,
the usual reason is that nothing is serving it.

An extension running from a profile on this machine is reloaded when it is
rebuilt, if whatever serves it says when that happens, as `sdux-dev` does
(see [preview.md](preview.md#in-a-portal-that-is-not-yours)). The tools
listen only at the origin the registry named for that profile, and only
while it is the one in use; `followRebuilds: false` turns it off.

## Options

```ts
mountDevtools(host, {
  container: document.body, // where the tools' element goes
  open: false,              // start open; default is how it was left
  position: 'bottom',       // or 'right'
  push: true,               // make room for the panel instead of covering the page; default is how it was left
  size: { bottom: 320, right: 520 }, // starting height or width in pixels; default is how it was left
  tab: 'extensions',        // the tab to start on
  launcher: true,           // the corner button; without it, call open() yourself
  hotkey: true,             // Alt+Shift+D
  storageKey: 'sdux-devtools', // where open, position, size, push and tab are remembered; false for nowhere
  maxEntries: 500,          // how much of the record to keep
  messages: true,           // record wire messages as well as events
  profiles,                 // from createProfiles(host): adds the Profiles tab
  followRebuilds: true,     // reload an extension running from a profile on this machine when it is rebuilt
});
```

It returns `{ open(tab?), close(), toggle(), destroy(), isOpen, inspector,
element }`. `SduxDevtools` takes the same options as props, read when it
mounts, and an `onReady` callback that is given that object.

## A tool of your own

The panel is drawn from an **inspector**, which is the record without any
UI. Use it to feed a logger, a test, or a panel in your own design system:

```ts
import { createInspector } from '@sduxio/devtools';

const inspector = createInspector(host);
inspector.subscribe(() => {
  const latest = inspector.entries().at(-1);
  if (latest?.level === 'error') report(latest.summary, latest.detail);
});
```

`entries()` is oldest first; each has `kind` (`event` or `message`), `name`,
`extensionId`, `level`, a one-line `summary`, the `detail`, and for a request
`durationMs`. `extensions()`, `overlays()`, `asks()`, `unmet()` and `describe()` give
the present state.

Underneath are two things the core host offers to any tool:

- `host.on('message', …)` reports every message on the wire, with the
  extension and the direction.
- `host.describe()` says what the portal offers, and
  `host.surfacesOf(extensionId)` which surfaces an extension has a tree on.

## From the console, and from browser tests

While the panel is mounted, `window.__SDUX_DEVTOOLS__` is what `mountDevtools`
returned. That gives the browser console the same record the panel draws:

```js
__SDUX_DEVTOOLS__.inspector.problems();
__SDUX_DEVTOOLS__.inspector.entries().filter((entry) => entry.extensionId === 'billing');
__SDUX_DEVTOOLS__.open('messages');
```

A browser test can wait on it in place of a log the portal would otherwise
have to keep for the purpose:

```js
await page.waitForFunction(() =>
  __SDUX_DEVTOOLS__.inspector.entries().some((entry) => entry.summary.includes('billing: failed')),
);
```

The newest panel mounted wins; destroying it removes the handle.

## What to keep in mind

- **It is for development.** The panel shows what extensions send and
  receive, to whoever is looking at the page. Do not mount it for your
  users; put it behind a build flag so it is not in the production bundle.
- **Tokens are never kept.** The result of `sdux.getToken` is recorded with
  the token left out. Anything else an extension passes is recorded as it
  is, with long strings cut short.
- **Everything is shown as text.** Names, messages and payloads come from
  extensions; the panel never treats them as markup.
- **It only listens.** Apart from the Load, Unload and Reload buttons, which
  call `host.load` and `host.unload` as your own code would, it changes
  nothing about how the host or its extensions behave.
- **Its styles are its own.** The panel lives in a shadow root, so the
  portal's CSS does not reach it and its CSS does not reach the portal.
