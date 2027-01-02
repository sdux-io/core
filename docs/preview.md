# Previewing an extension

`@sduxio/dev` gives an extension author a portal to look at their extension
in, on their own machine, without the portal it will eventually run in.

```sh
npm install --save-dev @sduxio/dev
npx sdux-dev dist/extension.js
```

```
  SDUX preview

  Open        http://localhost:5170/billing
  Extension   billing  (/work/billing/dist/extension.js)
  Registry    http://localhost:5170/_sdux/registry.json
```

It is a real portal, not an imitation of one: the same host, the standard
components drawn by `@sduxio/react`, and your script started in a worker from
a different site, under the network policy in its manifest. What is refused
there is refused in production, and for the same reason.

[`@sduxio/testing`](testing.md) answers "does it behave?" in a test run. This
answers "what does it look like, and what happens when I click it?".

## What you get

- **Your extension at its own address.** Routes, titles, breadcrumbs, the
  back button, dialogs and asides work as in a portal.
- **Reload on rebuild.** The preview serves the built script and watches the
  file. When your bundler writes it again, the extension is replaced and the
  page you were on is asked of the new one. Run the bundler in watch mode
  beside it.
- **Refusals on the page.** Anything the portal refuses (a tree that breaks
  a contract, an unsafe link, a call that was not permitted) appears in a
  strip at the top of the page with the host's message, as do an extension
  that stopped and a manifest that is not valid.
- **The developer tools.** The [panel](devtools.md) is always there: the
  trees, the messages in both directions, forms, routes, grants.

## What it previews

One bundled script, as a portal's manifest would name it: the same file you
will publish. The preview computes its integrity hash each time it changes,
so the script is checked against it exactly as in production.

The extension's id is, in order: `--id`, `"id"` in the config file, the
package name (`@acme/Billing_UI` gives `billing-ui`), or `extension`. It is
mounted at `/<id>` unless the manifest says otherwise.

## `sdux.dev.json`

Everything else is optional and goes in `sdux.dev.json`, next to
`package.json`. Paths are relative to the file.

```json
{
  "id": "billing",
  "script": "dist/extension.js",
  "manifest": {
    "name": "Billing",
    "network": ["https://api.example.com"]
  },
  "methods": {
    "portal.getUser": { "name": "Ada", "email": "ada@example.com" }
  },
  "asks": {
    "lookupIdentities": {
      "answers": {
        "One person": [{ "id": "u1", "displayName": "Ada Lovelace" }],
        "Nobody": []
      }
    }
  },
  "identities": [{ "id": "u1", "displayName": "Ada Lovelace" }, { "id": "g1", "displayName": "Auditors", "kind": "group" }],
  "metadata": { "theme": "dark" },
  "tokens": { "api": { "audience": "api://billing", "scopes": ["read"] } },
  "extensions": [
    { "id": "customers", "script": "../customers/dist/extension.js", "manifest": { "permits": { "embed": { "/customers/:id/card": ["billing"] } } } }
  ],
  "port": 5170
}
```

| Key | Meaning |
| --- | --- |
| `id`, `script` | The extension and its built file. The command line wins over these. |
| `manifest` | The rest of its [manifest](lifecycle.md): `name`, `mount`, `network`, `resources`, `requires`, `permits`, `methods`, `tokens`. Not `script` or `integrity`: the preview fills those in. |
| `methods` | What each portal method answers. The answer is fixed: the value is returned to every call. |
| `asks` | What the portal can be [asked](asks.md) for, with sample answers. See [below](#pickers). |
| `identities` | Who can be found in an [identity input](forms.md#people-and-groups). Leave it out to see what your extension does in a portal that does not offer one. |
| `metadata` | What the portal hands every extension. `theme` and `locale` come from the browser unless given here. |
| `tokens` | Token resources the portal offers. The tokens issued are unsigned and prove nothing; they let an extension that asks for one carry on. |
| `extensions` | Others to load beside it, for when yours embeds, calls or links to them. Each has an `id`, a `script` and optionally a `manifest`. |
| `port` | The portal's port. Scripts are served from the next one up. |

Keep the `manifest` here the same as the one you give the portal's
operator: the network policy and the grants are what the preview enforces.

### Pickers

The real portal answers an [ask](asks.md) with a picker of its own, which the
preview does not have. For each ask in `asks` it shows a stand-in: what your
extension sent, a button for each of the `answers`, and Cancel.

Copy `params` and `result` from the portal's contract to have both checked as
the real portal would, and `version` if it has one. Without them anything is
let through.

## The command

```
sdux-dev [script] [--id <id>] [--port <port>] [--config <file>] [--no-watch] [--cert <file> --key <file>]
```

## In a portal that is not yours

The preview portal is yours alone. To see your copy inside a deployed
portal instead, signed in, beside the extensions it lives with, that
portal's registry has to offer you a **profile** for your extension whose
script is an address on your own machine (see
[registry.md](registry.md#a-profile-on-the-developers-own-machine)). Whoever
runs the registry sets that up once, for the people who develop the
extension; nothing you type in the browser can point a portal at your
machine.

Then:

1. Run `sdux-dev` as usual. It prints where each script is served:

   ```
     Served at   http://127.0.0.1:5171/billing/extension.js
   ```

   That is the address the profile names: the id and file name come from
   your project, the port from `--port` plus one.
2. Open the portal, open its developer tools (**SDUX**, or Alt+Shift+D),
   and on **Profiles** choose your local profile.

The portal now runs your file, under the manifest its registry gave: the
real grants, tokens and network policy, not the ones in `sdux.dev.json`.
Each rebuild reloads the extension where it stands; the row says
**follows rebuilds** while that is so. If nothing is serving the address,
the row says so and offers **Try again**.

The developer tools hear about rebuilds from `/_sdux/events` beside the
script, a stream of server-sent `changed` events that names the extensions
rebuilt. Another server can offer the same; one that does not is asked once
and left alone, and the extension is reloaded by hand.

### A portal on `https`

Chromium and Firefox let an `https` page load from `http://127.0.0.1`.
Safari does not. For that, serve over `https` with a certificate your
browser trusts for this machine, and have the profile name the `https`
address:

```sh
mkcert -install && mkcert localhost 127.0.0.1
npx sdux-dev dist/extension.js --cert localhost+1.pem --key localhost+1-key.pem
```

The portal's own Content-Security-Policy must list the address in
`connect-src`, in whichever scheme, or the browser stops the script before
any of this matters.

## What it does not do

- It does not build. Point it at your bundler's output.
- It does not stand in for the portal you are shipping into. That portal may
  offer other components, surfaces or methods; a component type the preview
  does not know is drawn as unknown. For a portal's own vocabulary, write
  tests against its published definitions with `@sduxio/testing`.
- Its tokens and method answers are stand-ins. Nothing here authenticates
  anyone.
- It listens on `localhost` only and is not something to deploy.

## From code

The command is a thin layer over two functions, for a build script that
wants one process:

```js
import { resolvePreview, startPreview } from '@sduxio/dev';

const preview = await startPreview(resolvePreview({ cwd: process.cwd(), script: 'dist/extension.js' }));
console.log(preview.url, preview.scripts); // the portal, and where each extension's script is served
// later: await preview.close();
```
