# Security model

The threat: an extension is buggy or hostile. It must not be able to read or
change the portal page, impersonate or interfere with another extension, or
take the portal down.

## What the core enforces

| Risk | Control |
| --- | --- |
| Reading the portal's DOM, cookies, storage | Extensions run in `sandbox="allow-scripts"` iframes with an opaque origin |
| Injecting markup or script | There is no HTML on the wire. Trees are JSON, validated, and unsafe URL schemes are rejected |
| Impersonating another extension | Identity is the `MessageChannel` the message arrived on, never a field in it |
| Triggering another extension's code | Actions must be in the sender's namespace, checked at render and again at invoke |
| Asking another extension for something its user picks | Denied unless both manifests agree, per ask. The portal draws the frame, and the asker gets only the answer, checked against the contract |
| Calling another extension | Denied unless the caller's manifest `requires` the method and the provider's `permits` that caller |
| Reading what the portal keeps to itself, such as its user directory | An extension can [ask](asks.md) instead: the portal shows its own picker, and only what the user chose crosses, checked against a contract |
| Malformed data passing between extensions, or between an extension and the portal, in a call | Where the method has a contract, params are checked before the provider sees them and the result before the caller does |
| Learning what else the portal runs | An extension is never given a list. It can ask about one it can name: whether it is there, and whether it has a link of a given name |
| Embedding another extension's UI | Denied unless both manifests agree, per partial; the embedder cannot read the partial, update it, receive its actions or pass it context |
| Eavesdropping or joining a channel | One private port per extension; the bootstrap is accepted only from the iframe's own window, once |
| Using another extension's channel | A channel reference must be in the sender's namespace, checked at render, when the portal asks for it and on every message |
| Props of the wrong shape reaching a component | Nodes are checked against the component definitions the portal gave the host; a tree that breaks one is refused |
| Oversized or deeply nested payloads | Depth, node, value and string limits |
| Schemas that fetch or execute | Form schemas are interpreted, never compiled to code; remote `$ref` is rejected |
| Message floods | Per-extension token bucket |
| Never answering | Every request has a timeout |
| Hanging or dying | Heartbeat; after missed pings the extension's frame is removed and its surfaces cleared |
| Running when nobody needs it | Optional idle unload ([lifecycle.md](lifecycle.md)); the portal's manifest decides, not the extension |

## What the portal must do

- **Render text as text.** Never pass a prop to `innerHTML` or an equivalent.
  The reference renderer uses `textContent` only.
- **Treat props as untrusted** even after validation: validation checks
  shape and safety, not meaning. Tolerate missing or wrongly typed props.
- **Validate what arrives on a channel.** The host relays channel messages
  without reading them. A component that listens to one decides what its
  content may contain: no raw HTML, link targets checked, other users' names
  shown as text. See [channels.md](channels.md).
- **Only register manifests you chose.** `requires`, `permits` and `surfaces`
  take effect because the portal registered them. If manifests are supplied
  by extension authors, review them: a `permits` entry speaks for the
  provider only if it really came from the provider.
- **Allow entry pages only for extensions you trust.** By default the host
  takes only extensions it starts in a worker itself. `allowEntryPages` lets
  an extension bring a page of its own, which the portal can neither confine
  to a network policy nor keep off a main thread. See
  [lifecycle.md](lifecycle.md#with-a-page-of-its-own).
- **Keep the default sandbox.** `allow-same-origin` is only safe when the
  extension is on a different origin from the portal, and never add
  `allow-top-navigation` or `allow-popups` without a reason.
- **Set a Content-Security-Policy** with a `frame-src` allow-list of extension origins,
  and a `connect-src` that lists the origins extensions' scripts are served
  from: the portal's page fetches each script, so one from an origin that is
  not listed does not start.
- **Decide on the server who is offered which profile.** A registry can list
  other versions of an extension ([profiles](registry.md#profiles)); a portal
  can switch only between those in the document it was sent. Filter them per
  person where the document is served, and offer a profile that loads from
  the reader's own machine only to people who develop that extension.
- **Decide what `navigate` and `notify` may do.** They are events, not
  commands; the portal chooses whether and how to honour them.
- **Frame overlays yourself.** Draw every dialog and aside with your own
  frame, name the extension it is from using your manifest data, and keep a
  way to close it that the content cannot remove. See [overlays.md](overlays.md).
- **Say who is asking.** A picker opened with `host.answer` is the portal's own,
  so users trust it. Show which extension will get the answer, and show text
  from the extension as the extension's. See [asks.md](asks.md).
- **Issue tokens carefully.** If the portal offers tokens, its `acquire`
  function decides what an extension can do outside the portal. Issue each
  token for the requested audience only, short-lived and narrowly scoped, and
  never hand out the portal's own session token. See [tokens.md](tokens.md).
- **The registry is part of the portal.** If the portal takes its manifests
  from a registry document ([registry.md](registry.md)), whoever can change
  that document decides what runs, what each extension may reach and what it
  is permitted. Serve it from somewhere you control, and treat write access
  to it like write access to the portal's code. Running only scripts
  in workers, and `integrity`, limit what a careless entry can do; they do not make an
  untrusted registry safe.

## Known limits

- **Main-thread hangs.** Whether a cross-origin iframe gets its own process
  is up to the browser. Where it does not, an extension that busy-loops on
  its main thread also blocks the portal, and the heartbeat cannot run.
  Running the extension in a worker removes this in every browser, and that
  is what the host does with every extension unless the portal sets
  `allowEntryPages`; see
  [lifecycle.md](lifecycle.md#in-a-worker-started-by-the-portal). So this
  limit applies only to `entry` pages. One may use a worker too
  (`startWorker`), but that is its own choice and the core cannot verify it
  from outside.
- **The network policy is the browser's.** What a `script` extension may
  connect to is enforced by the content security policy of the page the
  portal starts it from, which its worker inherits. The
  repository checks it in Chromium, Firefox and WebKit on every change
  (`examples/e2e/worker.cjs`). The WebKit there is Playwright's build, not
  Safari itself, so check Safari if you depend on it.
  A portal page with a policy of its own passes that on to the bootstrap page
  as well, so it must itself allow `worker-src blob:`, the extensions'
  origins in `connect-src`, and the bootstrap page's inline script. For that
  last one, put a nonce in `script-src` and give the host the same one:

  ```ts
  // <script src="/portal.js" nonce="…"> — a new nonce each time the page is served
  const { nonce } = document.currentScript as HTMLScriptElement; // in a module: document.querySelector('script[nonce]')
  createHost({ connector: createIframeConnector({ nonce }), … });
  ```

  Extensions never see it: they run in the worker, not in that page. An
  `entry` page is under no policy but its own.
- **Regular expressions.** A form schema's `pattern` runs in the portal.
  Patterns are capped at 1 000 characters and never run against input longer
  than 10 000, which bounds but does not eliminate pathological backtracking.
  A portal that cannot accept that can turn patterns off (`CompileOptions.patterns`).
- **Tokens leave with the extension.** A token the portal issued is in the
  extension's hands; the core cannot control where it is sent. The origin
  check in `ext.fetch` prevents mistakes, not misuse. The token's audience is
  the control.
- **Resource use.** An extension can still consume memory, CPU on other
  cores, and network within its own frame.
- **Misleading surroundings.** An extension permitted to embed can place another
  extension's real controls next to text of its own choosing. Grant it only
  between extensions that trust each other's intent, and draw partial
  boundaries visibly.
- **Look-alike UI.** An extension can render a tree that imitates portal
  chrome inside its surface, and a dialog makes that more convincing. Make
  surface boundaries visually clear and attribute every overlay.
- **Cross-extension callers are anonymous to the callee.** The host forwards
  permitted calls unchanged; authorisation is the manifest grant.
