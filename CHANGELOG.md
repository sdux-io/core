# Changelog

What changed for someone using the packages, newest first. All `@sduxio/*`
packages are released together under one version.

## 0.3.0

- **Breaking: named links replace resource types.** `resources` in a manifest is
  refused, and `resourceLink`, `host.resolveResource` and
  `host.resourceTypes` are gone. Name the routes instead, as below; a view becomes a
  name of its own, such as `account.access`. In the portal use
  `host.findLink`. `LinkTarget` gains `pending`, and `missing` carries `link`
  and `reason` in place of `resource`, as `link` does in route outcomes.
- **Links that lead nowhere are drawn as text**, by `@sduxio/react` and in the
  conformance suite, rather than as links to a not-found page. A portal with
  its own `sdux.link` has to draw `pending` and `missing` links as text, and
  redraw on the new `links` event.
- **A partial of an extension that is not in the portal no longer fails the
  page.** Its slot is `notFound` and the rest is drawn; the slot is filled when
  the extension is registered. Before, `ext.render` was rejected, so code that
  caught that to show something else should ask `supports.partial` instead. An
  embed the manifests do not allow is still refused.
- **Links between extensions, without the manifest.** A route can be given a
  name where it is registered: `ext.route('/tickets/:id', show, { link: 'ticket' })`.
  Any extension can link to it with any number of values,
  `ext.extension('ticketing').link('ticket', { id })`, and can ask first:
  `exists()`, `supports.link('ticket')` and `onChange(…)`. The host asks an
  extension for its links when they are first wanted, which starts it.
  See [routing](docs/routing.md#links-to-other-extensions).
- **Asking the portal.** An extension can ask for something only the user can
  answer, and wait: `await ext.portal.ask(lookupIdentities, { multiple: true })`.
  The portal shows its own picker (`host.answer`) and the extension gets only
  the result, checked against a contract both share (`defineAsk`). There is no
  timeout, and `ext.portal.supports.ask(…)` says what a portal answers. See
  [asks](docs/asks.md).
- **Asking another extension**, for what that one manages:
  `await ext.extension('ticketing').ask(pickTicket, { project: 'web' })`. It
  answers with `ext.answer(pickTicket, …)`, whose content the portal shows in a
  dialog or aside of its own. Manifests gain `requires.ask` and `permits.ask`,
  and both must allow it. `supports.ask(…)` says whether it can be asked. A
  portal that draws overlays needs no change, but should draw an overlay's
  `title` again when it changes. See [asks](docs/asks.md#asking-another-extension).
- **A form field for people and groups**, `ui.identityInput`, drawn and searched
  by the portal, so an extension needs no access to the directory and no
  dialog. It is the first optional control: `optional.identityInput` in
  `@sduxio/components`, which a portal adds to `standardDefinitions` if it has a
  directory, and extensions check for with `ext.supports`. `@sduxio/react` has
  `createIdentityInput({ search, lookup })`, `identityInputConformance` checks any
  other, and `identities` in `sdux.dev.json` puts people in the preview. See
  [forms](docs/forms.md#people-and-groups).
- **`@sduxio/react`**: `useSduxField` outside a form keeps what the user entered
  when the extension renders again with an equal list or object as the value.
- **`@sduxio/react`**: `createAnswers()` answers asks with ordinary components.
- **`@sduxio/dev`**: `asks` in `sdux.dev.json` gives the preview a stand-in for
  the real portal's pickers, with sample answers to choose from.
- **`@sduxio/testing`**: `asks` in the options, and `portal.ask()` to answer
  or dismiss one. **`@sduxio/devtools`** shows asks, without their answers.
- **Asking what else an extension may use of another.**
  `ext.extension('billing').supports.method('total')` and
  `.supports.partial('/customers/42/card')` say whether both manifests allow it
  now. They start nothing.
- **Portals with a strict Content-Security-Policy.** `createIframeConnector`
  takes the `nonce` of the portal page's own `script-src`. The page that
  starts an extension's script inherits the portal's policy, so without this
  a policy with no `'unsafe-inline'` refused it and the extension timed out.

## 0.2.0

- **Registry profiles.** A registry entry can list other versions of an
  extension beside its default (`profiles`): a canary, an older build, a
  copy on a developer's own machine. The registry decides, per person, which
  are in the document it sends (`filterProfiles`, `resolveProfiles`); the
  portal switches between those and no others (`createProfiles`).
  `parseRegistry` now also returns `profiles`.
- **`@sduxio/devtools`**: a Profiles tab for choosing among them, when given
  `profiles`.
- **Local profiles, end to end.** `sdux-dev` prints where each script is
  served, tells portals on other sites about rebuilds, and can serve over
  `https` (`--cert`, `--key`; `tls` in `startPreview`). The developer tools
  reload an extension running from a profile on the developer's machine when
  it is rebuilt, and show the state of the profile in use with a way to try
  again when it would not start.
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
