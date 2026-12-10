# @sduxio/dev

Preview an [SDUX](https://github.com/sdux-io/core) extension in a local
portal while you build it.

```sh
npm install --save-dev @sduxio/dev
npx sdux-dev dist/extension.js
```

It serves a real portal on `localhost`: the same host, the standard
components, and your built script started in a worker from another site,
under the network policy in its manifest. The extension is reloaded when the
script is rebuilt, anything the portal refuses is shown on the page, and the
developer tools panel is one click away.

An optional `sdux.dev.json` adds the rest of the manifest, what the portal's
methods answer, and other extensions to load beside yours:

```json
{
  "id": "billing",
  "script": "dist/extension.js",
  "manifest": { "name": "Billing", "network": ["https://api.example.com"] },
  "methods": { "portal.getUser": { "name": "Ada" } }
}
```

Full guide: [docs/preview.md](https://github.com/sdux-io/core/blob/main/docs/preview.md).
