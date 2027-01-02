# @sduxio/devtools

Developer tools for [SDUX](https://github.com/sdux-io/core) portals: a
drop-in panel showing the extensions, events, messages and trees of a host.
No wiring: it listens to the host, and the portal's code does not have to
know it is there.

```sh
npm install --save-dev @sduxio/devtools
```

```ts
import { mountDevtools } from '@sduxio/devtools';

if (import.meta.env.DEV) mountDevtools(host);
```

With `@sduxio/react`:

```tsx
import { SduxDevtools } from '@sduxio/devtools/react';

<SduxProvider host={host} components={components}>
  <App />
  {import.meta.env.DEV && <SduxDevtools />}
</SduxProvider>
```

A small **SDUX** button appears in the corner and opens the panel
(Alt+Shift+D does too):

- **Extensions**: every registered extension with its status, mount, grants
  and refused-message count, and buttons to load, unload and reload it.
- **Events**: everything the host announces, newest first, with payloads.
- **Messages**: each call across the boundary, with params, result or error,
  and timing.
- **Surfaces**: the tree on each surface and in each overlay.
- **Portal**: the surfaces, components, methods, asks, overlays, channel
  protocols and token resources the portal offers.

`createInspector(host)` gives the same record without the UI, for a tool of
your own.

The panel is for development: it shows what extensions send to whoever is
looking at the page. Access tokens are never recorded, and everything is
shown as text.

More in [docs/devtools.md](https://github.com/sdux-io/core/blob/main/docs/devtools.md).

## Licence

MIT
