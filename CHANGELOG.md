# Changelog

What changed for someone using the packages, newest first. All `@sduxio/*`
packages are released together under one version.

## Unreleased

- **Registry profiles.** A registry entry can list other versions of an
  extension beside its default (`profiles`): a canary, an older build, a
  copy on a developer's own machine. The registry decides, per person, which
  are in the document it sends (`filterProfiles`, `resolveProfiles`); the
  portal switches between those and no others (`createProfiles`).
  `parseRegistry` now also returns `profiles`.
- **`@sduxio/devtools`**: a Profiles tab for choosing among them, when given
  `profiles`.
- A manifest can carry a `profile` label, which the portal's token issuer
  is told (`TokenRequest.profile`).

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
