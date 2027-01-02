# SDUX wire protocol (v1.0)

## 1. Bootstrap

Before any JSON-RPC, the two sides establish a private channel.

1. The host creates a hidden `<iframe sandbox="allow-scripts">`. What it
   holds depends on the manifest: for a `script`, a page of the host's own
   that starts the script in a worker (below); for an `entry`, in a host
   that allows them, that page (`src="{manifest.entry}"`).
2. The extension posts `{ "sdux": "ready", "v": 1 }` to `window.parent`.
3. The host accepts that message only from that iframe's window, and only
   once. It replies with `{ "sdux": "connect", "v": 1 }`, transferring one
   port of a new `MessageChannel`.
4. All further traffic uses the port. Nothing else is sent on `window`.

A page that runs the extension in a worker performs steps 2–3 and forwards
the port to its worker using the same two messages. The host's own page does
exactly that.

### When the manifest gives a `script`

The page in the iframe is the host's own, set as `srcdoc`, and step 1 becomes
`<iframe sandbox="allow-scripts" srcdoc="…">`. That page carries a content
security policy in a `<meta>` element:

```
default-src 'none'; script-src 'nonce-{random}'; worker-src blob:; connect-src {script origin} {manifest.network…}
```

It fetches `manifest.script` without credentials (and with
`manifest.integrity`, if given), starts the body as a worker from a blob URL,
and then relays: the worker's `ready` to the host, and the host's `connect`,
with its port, to the worker. Steps 2–4 are otherwise unchanged, and the
worker inherits the policy. The nonce is a new random one for each extension,
or the portal page's own where that page has a policy too
(`IframeConnectorOptions.nonce`).

If the script cannot be fetched, does not match its integrity hash, or
throws while starting, the page posts instead:

```json
{ "sdux": "failed", "v": 1, "reason": "the script could not be loaded (404)" }
```

`reason` is text for a developer, at most 300 characters. The host accepts
it only from that iframe's window and only while it is waiting for `ready`,
removes the iframe, and fails the load with
`Extension "{id}" could not be started: {reason}`. The message exists only
between the host and its own page; an extension never sends it.

## 2. Messages

JSON-RPC 2.0, one message per `postMessage`, no batches. Both sides can send
requests and notifications.

Methods are `<namespace>.<name>`; the namespace is the text before the first dot.

| Namespace | Owner |
| --- | --- |
| `sdux` | The framework, in both directions |
| an extension id | That extension's methods and actions |
| anything else | Portal-defined APIs registered with `host.expose` |

**The namespace routes, it does not authenticate.** The host identifies an
extension by the channel a message arrived on.

## 3. Extension → host

The first request must be `sdux.handshake`; everything else is refused until it succeeds.

| Method | Params | Result |
| --- | --- | --- |
| `sdux.handshake` | `{ protocolVersion, sdk?, binary? }` | `{ protocolVersion, extensionId, components, componentVersions, formats, surfaces, metadata, overlays, channels, patch, binary, methods, tokens }` |
| `sdux.render` | `{ surface, tree }` | `null` |
| `sdux.update` | `{ surface, id, props?, context? }` | `null` |
| `sdux.patch` | `{ surface, ops }` | `null` |
| `sdux.dispose` | `{ surface }` | `null` |
| `sdux.navigate` | `{ to, state?, replace? }` | `null` |
| `sdux.lookup` | `{ extension, kind: 'exists' }`, `{ extension, kind: 'link', name }`, `{ extension, kind: 'method', name, version? }`, `{ extension, kind: 'partial', route }` or `{ extension?, kind: 'ask', name, version? }` | `{ found }` |
| `sdux.watch` | `{ extension }` | notification |
| `sdux.linksChanged` | `{ links, answers? }`, as in the answer to `sdux.links` | notification |
| `sdux.notify` | `{ message, level?, title? }` | `null` |
| `sdux.open` | `{ kind, route, extension?, title?, size? }` | `{ overlay }` |
| `sdux.ask` | `{ name, params?, extension? }` | `{ dismissed, value? }` |
| `sdux.close` | `{ overlay, value? }` | `null` |
| `sdux.getToken` | `{ resource?, scopes?, forceRefresh? }` | `{ token, tokenType, expiresAt, scopes }` |
| `sdux.channelSend` | `{ channel, data }` | notification |
| `sdux.channelClose` | `{ channel }` | notification |
| `<portal ns>.<name>` | portal-defined | portal-defined |
| `<other extension>.<name>` | forwarded unchanged | the other extension's result |

- Versions are `major.minor`; the majors must match.
- `sdux.open` asks for a dialog or aside (`kind`) showing the partial at `route`, the caller's own or
  `extension`'s. The result's `overlay` identifies it and is the surface its content is rendered through.
  `sdux.close` may be sent by the opener or by the content's owner. The handshake's `overlays` lists the
  kinds the portal offers. While an overlay is open, the host does not time out the requests its opener
  was already handling when it asked. See [overlays.md](overlays.md).
- `sdux.ask` asks the portal for something its user has to answer, and is answered when they have:
  the sender sets no timeout. While it is open the host does not time out the requests the sender was
  already handling. `value` is present unless `dismissed`, and has been checked against the portal's
  contract. `sdux.lookup` with `{ kind: 'ask', name, version? }` and no `extension` says whether the
  portal answers it. With `extension`, that extension is asked. Its manifest must `permit` what the sender's
  `requires`, under `ask`. It gets `sdux.partial` with `ask` set, for an overlay, and answers with
  `sdux.close` and a `value`, which is refused if it breaks the contract; without a `value` the ask is
  dismissed. The opener of such an overlay cannot close it. See [asks.md](asks.md).
- `sdux.channelSend` passes `data` to the portal components listening to one of the sender's
  channels; it is dropped if none is. `sdux.channelClose` ends the channel. The handshake's `channels`
  lists the protocols the portal's components speak. See [channels.md](channels.md).
- Channel `data` is a string or a `Uint8Array`. Bytes are the one value in the protocol that is not
  JSON; `postMessage` copies them as they are. Each side says in the handshake whether it takes them
  (`binary: true` in the params for the extension, in the result for the host), and neither sends
  bytes to a side that did not.
- `sdux.getToken` asks the portal for an access token. `resource` is `self`, a shared resource the
  extension's manifest requires, or omitted for the portal's default. The handshake's `tokens` is
  `{ resources: { <name>: { origins? } }, default? }`: what this extension may ask for. See [tokens.md](tokens.md).
- `sdux.navigate` is a request, not a command. `to` is relative to the extension's mount, an absolute
  portal path, an external URL or an `extension:` link; see [routing.md](routing.md).
- `sdux.lookup` asks about another extension. `found` is false for one that is not registered. `kind: 'link'`
  starts the other extension if nobody has asked it for its links before. `method` and `partial` are answered from
  the two manifests, for the extension that asks, and start nothing. `ask` is too, unless they allow it: then the
  other extension has to say whether it answers. An extension that has looked one up, or
  sent `sdux.watch`, gets `sdux.extensionChanged` when that one is added, removed or replaced, or its links change.
- `sdux.render` replaces the whole tree on a surface. Besides the portal's surfaces, an extension may
  render to the private surface of a partial it is serving.
- A tree containing `sdux.partial` nodes is refused unless the embedder's manifest `requires` each partial
  and its owner's manifest `permits` the embedder. If the owner is not registered, `requires` is enough: the
  partial's `status` is `notFound` until an extension with that id is registered.
- `sdux.update` shallow-merges `props` into the node with that `id` and, if given, replaces its `context`.
- `sdux.patch` changes the tree already on a surface. Each of `ops` (at most 500) names a node by `id`:
  `{ op: 'set', id, props?, context? }` replaces that node's props and context and leaves its children;
  `{ op: 'replace', id, node }` replaces the node and everything under it, where `{ $keep: id }` in place
  of a child, at any depth, puts back a subtree that was under the old node. Ops apply in order, all or
  none. The host then checks the whole resulting tree exactly as it checks a render, so a patch can do
  nothing a render could not. A patch that does not fit the tree is refused with `InvalidParams`. The
  handshake's `patch` says whether the host takes patches. Live views send them by themselves; see
  [state.md](state.md).
- Calls to another extension are forwarded only if the caller's manifest lists
  the method in `requires.call` and the target's manifest `permits.call` names the caller. The target is
  loaded on demand.
- Where a method has a contract (a portal method exposed with a definition, or an extension method listed
  in its manifest's `methods`), the host checks the params before forwarding and the result before
  returning it. The handshake's `methods` maps each method the extension could call when it connected to
  its contract version. See [methods.md](methods.md).

## 4. Host → extension

| Method | Kind | Params |
| --- | --- | --- |
| `sdux.ping` | request | none; any result counts as alive |
| `sdux.shutdown` | notification | `{ reason? }` |
| `sdux.route` | request | `{ path, query, state }`; result `{ title?, breadcrumbs?, notFound?, status?, message? }`, where a breadcrumb is `{ label, href? }` and `status` is `notFound`, `forbidden` or `error` |
| `sdux.links` | request | none; result `{ links: { <name>: <route pattern> }, answers?: { <name>: { result, params?, version?, title?, frame?, size? } } }`. Sent when somebody first wants to link to the extension or ask it for something, and each time it starts after that. One that does not know the method has no links |
| `sdux.extensionChanged` | notification | `{ extension }`, one this extension asked about |
| `sdux.partial` | request | `{ surface, pattern?, path, query, embedder, overlay?, ask? }`; result `{ notFound?, status?, message? }`. `pattern` is absent when the extension asked for its own partial. `ask` is `{ name, params? }` when the content is to answer `embedder`'s ask, and `path` then means nothing. See [partials.md](partials.md) |
| `sdux.partialDisposed` | notification | `{ surface }` |
| `sdux.closed` | notification | `{ overlay, dismissed, value? }`, to the extension that opened the overlay |
| `sdux.channelOpen` | notification | `{ channel }`; a portal component started listening |
| `sdux.channelClosed` | notification | `{ channel }`; none is listening any more |
| `sdux.channelMessage` | notification | `{ channel, data }`, from a portal component. Never sent on a `read` channel. `data` is bytes only if the extension's handshake said `binary: true` |
| `sdux.leave` | notification | none; the portal moved to a URL this extension does not own |
| `<extensionId>.<name>` | request | for actions: `{ params, event, context }` |

## 5. Component tree

```ts
type SduxNode = {
  type: string;          // "namespace.component", lowercase, e.g. "sdux.tabs"
  id?: string;           // unique within the tree; required for sdux.update
  props?: JsonObject;
  context?: JsonObject;  // never rendered; returned with actions fired at or below this node
  children?: SduxNode[];
};
type SduxAction = { $action: string; params?: Json };  // may appear anywhere in props
type SduxChannel = { $channel: string; protocol: string; mode: 'read' | 'write' };  // likewise
```

An action's `$action` must be in the sending extension's namespace. When the
portal fires it, the extension receives `{ params, event, context }`:

- `params` is what the extension put on that one descriptor.
- `event` is the payload defined by the component contract (for example
  `{ tab }` for `sdux.tabs` `onSelect`).
- `context` is the `context` of the node carrying the action merged with that
  of its ancestors. The merge is shallow and the nearest node wins.

A channel's `$channel` must be in the sending extension's namespace too. It
refers to a stream of messages outside the tree; see [channels.md](channels.md).

The host does the merge. In the tree it gives the portal, every action
descriptor already carries its resolved `context`, so portal components pass
descriptors to `host.invoke` unchanged. An extension cannot put `context` on
a descriptor itself; the tree is rejected.

Each component type has a contract: its props, its events and their
payloads, and the children it allows. The standard vocabulary is defined in
[`@sduxio/components`](../packages/components/src/definitions.ts). Portals may
define types under their own namespace, and the host checks nodes against the
definitions it was given; see [components.md](components.md). Portals should
render unknown types as a placeholder.

### Limits (defaults, configurable per host)

| Limit | Default |
| --- | --- |
| Node depth | 32 |
| Node count | 5 000 |
| Values across all props | 100 000 |
| String length | 100 000 |
| Inbound messages per extension | 100/s, burst 200 |
| Channel message length | 1 000 000 characters, or bytes |

Props named `schema`, `visibleWhen` and `enabledWhen` hold JSON Schemas (see
[forms.md](forms.md)). Their patterns must compile and be at most 1 000
characters, and `$ref` may only point into local `$defs`.

A request for an action returns whatever the extension's handler returned.
`sdux.form` uses this for the submit result: `{ ok?, errors?, formError? }`.

Props must be plain JSON. String props whose key is `href`, `src`, `url` (or
ends in `Href`/`Src`/`Url`) must be relative or use `http`, `https`, `mailto`, `tel`, or `extension` (a [link to another extension](routing.md#links-to-other-extensions), `extension:<id>/<name>?<values>`, which the host resolves).

## 6. Errors

Standard JSON-RPC codes, plus:

| Code | Name | Meaning |
| --- | --- | --- |
| -32000 | Timeout | No response in time (raised locally) |
| -32001 | Forbidden | Not permitted, or handshake missing |
| -32002 | InvalidTree | Tree or props failed validation; `data.path` locates it |
| -32003 | RateLimited | Message budget exceeded |
| -32004 | UnknownSurface | Surface does not exist or is not granted |
| -32005 | Closed | Channel closed (raised locally) |
| -32006 | Unavailable | Target extension is not running |
| -32007 | IncompatibleVersion | Protocol majors differ |
| -32008 | TokenUnavailable | The portal could not get the token; no detail is given |
| -32009 | InvalidResult | A method's provider returned something its contract does not allow; no detail is given |
