# Changelog

What changed for someone using the packages, newest first. All `@sduxio/*`
packages are released together under one version.

## 0.1.1

No changes to the packages. The first release published without an npm
token, through npm's trusted publishing.

## 0.1.0

The first release.

- **`@sduxio/core`**: the protocol; the host a portal runs (`createHost`), with
  validation of everything an extension sends, routing, resources, partials,
  overlays, forms, grants, tokens, channels and method contracts; the
  extension SDK (`connect`); the registry document (`parseRegistry`,
  `applyRegistry`).
- Extensions are scripts the portal starts in a worker itself, under a
  network policy the manifest sets. Extensions that bring a page of their own
  need `allowEntryPages`.
- **`@sduxio/components`**: the standard component vocabulary and its typed
  builders.
- **`@sduxio/react`**: a React renderer and hooks for portals.
- **`@sduxio/yjs`**: Yjs documents shared over channels.
- **`@sduxio/devtools`**: a debugging panel for any portal.
- **`@sduxio/testing`**: test an extension against a real host, without a
  browser.
- **`@sduxio/dev`**: `sdux-dev`, a local portal to preview an extension in
  while building it.
- A starter repository for an extension, in `templates/extension`.
