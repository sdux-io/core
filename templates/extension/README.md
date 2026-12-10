# My extension

An [SDUX](https://github.com/sdux-io/core) extension: UI for a portal,
described as data and run in a sandbox the portal starts. This is the
starter; rename things and replace the example pages with your own.

```sh
npm install
npm run dev        # build on every change, and preview at http://localhost:5170/projects
npm test           # the extension against a real host, without a browser
npm run typecheck
npm run build      # dist/extension.js and dist/manifest.json, for release
```

## What is here

| File | What it is |
| --- | --- |
| `src/extension.ts` | The extension: `start(ext)` declares routes, and each route renders a tree of components. Start here. |
| `src/main.ts` | The entry a portal runs. It connects and calls `start`. You rarely touch it. |
| `test/extension.test.ts` | Tests with [`@sduxio/testing`](https://github.com/sdux-io/core/blob/main/docs/testing.md): go to an address, click, fill a form, check what came back. |
| `sdux.dev.json` | The extension's id and manifest, and what the [preview portal](https://github.com/sdux-io/core/blob/main/docs/preview.md) should pretend about the portal around it. |
| `build.mjs` | Bundles everything into the one file a portal loads, and writes its manifest. |
| `.github/workflows/ci.yml` | Type-check, test and build on every push. |

## Making it yours

1. Choose the id: `"id"` in `sdux.dev.json`, and the `id` given to
   `createTestPortal` in the test. Lowercase letters, digits and dashes. It is
   your namespace in a portal and, unless the portal says otherwise, where
   you are mounted: `/<id>`.
2. Replace the pages in `src/extension.ts`. The components are in
   [`@sduxio/components`](https://github.com/sdux-io/core/blob/main/docs/components.md); a portal
   may offer more of its own.
3. To call your backend, name its site in the manifest:
   `"manifest": { "network": ["https://api.example.com"] }`. The script can
   connect there and nowhere else. The preview enforces the same rule.

There is no DOM: the script runs in a worker, and the portal draws what it
describes. Anything the portal refuses shows at the top of the preview page.

## Shipping it

A portal needs two things from you.

1. **The script, at a URL.** Run `SCRIPT_URL=https://your.site/extension.js npm run build`
   and host `dist/extension.js` there. It must be served with
   `Access-Control-Allow-Origin: *`, because the sandbox that fetches it has
   no origin of its own.
2. **The manifest.** `dist/manifest.json` is what the portal's operator adds
   to their [registry](https://github.com/sdux-io/core/blob/main/docs/registry.md).
   It pins the script by hash, so the portal starts exactly the file you
   built: publish a new build, and send the new manifest with it.
