# Tokens

An extension runs in a sandboxed frame with an opaque origin. It has no
cookies and no session of its own, so to call an API on the user's behalf it
needs a token, and it gets that token from the portal. The portal is the only
thing that talks to the identity provider; extensions never see the portal's
own credentials.

## The model

An extension asks for a token by the **name of a resource**, never by URL.
The portal's configuration says what each name means: the *audience* the
token is issued for. There are three kinds of name:

| Name | Who may ask | Meaning defined in |
| --- | --- | --- |
| `self` | The extension itself, if its manifest gives an audience | The extension's manifest, `tokens.self` |
| The default | Every extension | Portal config, `tokens.default` |
| Any other shared resource | Extensions whose manifest lists it in `requires.tokens` | Portal config, `tokens.resources` |

`self` is the common case: a token for the extension's own backend. That
backend can then exchange it for whatever else it needs (on-behalf-of), with
its own credentials, without the portal knowing about each downstream service.
Shared resources are for services many extensions call directly from the
browser.

## In the portal

```ts
const host = createHost({
  surfaces: ['main'],
  tokens: {
    resources: {
      arm:   { audience: 'https://management.example.com', origins: ['https://management.example.com'] },
      graph: { audience: 'https://graph.example.com', scopes: ['user.read'] },
    },
    default: 'arm',
    acquire: async ({ extensionId, profile, resource, audience, scopes, forceRefresh }) => {
      // Talk to your identity provider: token exchange, on-behalf-of, MSAL...
      return { token, expiresAt };        // expiresAt in ms since the epoch
    },
  },
});

host.register({
  id: 'files',
  script: 'https://files.example.com/extension.js',
  tokens: { self: { audience: 'api://files', origins: ['https://files-api.example.com'] } },
  requires: { tokens: ['graph'] },
});
```

- The host checks every request before `acquire` runs: the extension is the
  one its channel says it is, the resource is one it may have, and the
  parameters are well formed. `acquire` only has to get the token.
- There is no per-resource list of permitted extensions. The portal defines
  the resources and accepts the manifests, so a manifest's `requires.tokens`
  *is* the grant. `acquire` receives `extensionId` and can still refuse.
- `host.unmetRequirements()` reports a manifest that requires a resource the
  portal does not define.
- Concurrent requests for the same token share one call to `acquire`. The host
  does not cache tokens; identity libraries do that already. `forceRefresh`
  tells `acquire` to bypass its cache.
- `acquire` has 60 s by default (`tokens.timeoutMs`), since it may need to
  involve the user.
- If `acquire` throws, times out or returns something unusable, the extension
  gets `TokenUnavailable` with no detail. Nothing from the identity code
  crosses the boundary, and tokens never appear in host events.

### What `acquire` must guarantee

The core cannot check these; they are the portal's responsibility.

- **Issue for the given `audience` only.** Never return the portal's own
  session token or a token another service would accept.
- **Keep tokens short-lived and narrowly scoped.** A token inside an
  extension's frame is in that extension's hands for its whole lifetime.
- **Identify the extension in the token** where your identity provider allows
  (for example an `azp` claim or a per-extension client id), so a backend can
  tell which extension is calling.
- **Consider which build is asking.** `profile` names the registry profile
  the extension is running from, and is absent for its default (see
  [registry.md](registry.md#profiles)). The host sets it; the extension
  cannot. A canary or a copy on a developer's machine may deserve narrower
  scopes than the released build, or no token at all.
- **Reload extensions when the user changes.** The SDK caches tokens in the
  extension's memory. Signing out or switching account should unload every
  extension.

## In the extension

```ts
// Usually: let the SDK attach the token.
const response = await ext.fetch('https://files-api.example.com/list', { resource: 'self' });

// Or take the token yourself.
const { token, tokenType, expiresAt } = await ext.getToken('graph', { scopes: ['mail.read'] });
```

- `ext.getToken(resource?, { scopes?, forceRefresh? })`. Omit `resource` for
  the portal's default. `ext.host.tokens` lists what this extension may ask for.
- Tokens are cached until 30 s before they expire, so ask before each request
  instead of keeping the result. After a rejection, ask again with
  `forceRefresh: true`.
- `ext.fetch(url, { resource?, scopes?, ...init })` is `fetch` with the token
  attached:
  - the URL must be absolute and `https` (plain `http` is allowed for localhost);
  - if the resource lists `origins`, any other origin is refused;
  - a 401 is retried once with a fresh token.
- The origin check catches mistakes, such as sending the `self` token to a
  third party. It is not a security boundary: an extension can read the token
  with `getToken` and send it anywhere. What protects other services is the
  token's audience.

### What the extension's backend needs

- Accept bearer tokens and validate the audience.
- Allow CORS from origin `null`: that is what a sandboxed frame sends.
