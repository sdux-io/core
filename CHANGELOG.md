# Changelog

What changed for someone using the packages, newest first. All `@sdux/*`
packages are released together under one version.

## 0.1.0

The first release.

- **`@sdux/core`**: the protocol; the host a portal runs (`createHost`), with
  validation of everything an extension sends, routing, resources, partials,
  overlays, forms, grants, tokens, channels and method contracts; the
  extension SDK (`connect`); the registry document (`parseRegistry`,
  `applyRegistry`).
- Extensions are scripts the portal starts in a worker itself, under a
  network policy the manifest sets. Extensions that bring a page of their own
  need `allowEntryPages`.
- **`@sdux/components`**: the standard component vocabulary and its typed
  builders.
- **`@sdux/react`**: a React renderer and hooks for portals.
- **`@sdux/yjs`**: Yjs documents shared over channels.
- **`@sdux/devtools`**: a debugging panel for any portal.
- **`@sdux/testing`**: test an extension against a real host, without a
  browser.
- **`@sdux/dev`**: `sdux-dev`, a local portal to preview an extension in
  while building it.
- A starter repository for an extension, in `templates/extension`.
