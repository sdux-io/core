# Channels

Everything else an extension shows goes through `render`: it sends a tree,
the host checks it, the portal draws it. That suits state with one writer.
It does not suit state that several people change at once, such as a shared
document in a rich-text editor: sending every keystroke to the extension as
an action and waiting for a new tree is too slow, and gives no way to merge
two people's edits.

A **channel** is for that. It is a stream of messages between an extension
and the portal components showing one node. It does not go through render,
and the host relays the messages without looking inside them.

```
 other users ── sync server ── extension ══ channel ══ portal component
                                (its copy)              (its copy, e.g. an editor)
```

Channels are deliberately small. The core knows nothing about CRDTs: a
channel names a `protocol`, and a package for that protocol (Yjs is the
intended first one) turns the messages into a synchronised document on each
side.

## Yjs documents

[`@sduxio/yjs`](../packages/yjs) is the `yjs` protocol, ready to use. The
extension shares a document it keeps in step with its own server, and the
portal component gets a copy that follows it:

```ts
// extension
const notes = shareDoc(ext, doc, { name: `notes/${id}`, awareness });
await ext.render('main', editor({ content: notes.ref }));

// portal component
const binding = bindDoc(host.channel(extensionId, node.props.content));
// or, with @sduxio/react: const shared = useSduxDoc(node.props?.content);
```

The rest of this page describes channels themselves, which is what you need
to carry some other protocol.

## In an extension

```ts
const notes = ext.channel({ protocol: 'yjs', name: `notes/${invoiceId}` });

notes.onOpen(() => notes.send(everythingSoFar()));   // a component started listening
notes.onMessage((data) => apply(data));               // an edit made in the portal
notes.send(update);                                    // an edit from elsewhere

await ext.render('main', editor({ content: notes.ref }));
```

| Member | What it does |
| --- | --- |
| `ref` | What goes in the node's prop |
| `open` | Whether a component is listening right now |
| `send(data)` | Send to every component listening. Returns `false`, sending nothing, while nobody is |
| `onMessage` | Messages from components |
| `onOpen` | A component started listening where none was. Send whatever a newcomer needs |
| `onClose` | Nobody is listening any more. The channel can open again |
| `close()` | Finish with the channel |

- **Name channels after what they carry.** Asking again with the same `name`
  returns the same channel, so a view function can call `ext.channel` every
  time it runs. Without a name each call makes a new channel.
- **`mode: 'read'`** makes the channel one-way. The portal's end refuses to
  send, so nothing a component does can reach the extension through it. Use
  it for data the user watches but does not edit.
- **Messages are text or bytes.** `send` takes a string or a `Uint8Array`,
  and a listener gets whichever was sent. The portal limits their length
  (1 000 000 characters or bytes by default), so a protocol splits anything
  larger.
- **Bytes need both ends.** They cross the boundary as they are, with nothing
  encoded, but only where the extension and the portal both said at handshake
  that they take them. `channel.binary` says so, on either side; `send`
  throws for bytes where it is false. A protocol that must work with older
  builds checks it and falls back to text, as the Yjs binding does. A listener
  must not change the bytes it is given: every listener on the channel is
  handed the same array.
- **Nothing is queued.** A message sent while nobody listens is not
  delivered later. `onOpen` is where a protocol catches a newcomer up.

The handshake lists the protocols the portal's components speak:
`ext.host.channels`.

## In a component definition

A definition lists the props that are channels, with the protocol the
component speaks:

```ts
export const editor = defineComponent({
  type: 'acme.editor',
  props: { type: 'object', required: ['content'], properties: { placeholder: { type: 'string' } } },
  channels: { content: { protocol: 'yjs' } },
  children: 'none',
});
```

The props type is `{ content: SduxChannel; placeholder?: string }`: a channel
prop is optional unless the props schema lists it in `required`.

The host then refuses a node whose `content` is not a channel, or is a
channel of another protocol. In any tree, a channel reference must be in the
sending extension's own namespace.

## In a portal

```ts
const channel = host.channel(extensionId, node.props.content);
const stop = channel.subscribe((data) => apply(data));
channel.send(update);        // throws on a read channel
stop();                      // when the component goes away
```

`extensionId` is the extension that owns the node: inside a partial, the
partial's owner, exactly as for `host.invoke`. Every caller asking for the
same channel gets the same object, so several components showing one
document share it.

The extension hears that the channel is open each time a listener arrives
where there was none, and that it has closed a moment after the last one
leaves (`channels.lingerMs`, 250 ms by default), so a page that is only
redrawing does not look like everyone leaving. It can therefore hear "open"
twice running; a protocol treats each as a newcomer to catch up.

A channel ends for good when its extension closes it or stops running:
`channel.closed` becomes true and `onClose` listeners run. Ask the host
again to get its successor.

With `@sduxio/react`, `useSduxChannel(node.props.content)` does all of this for
the owning extension:

```tsx
const channel = useSduxChannel(node.props?.content);
useEffect(() => channel?.subscribe((data) => apply(data)), [channel]);
```

## What the host does not check

A tree is validated before a component sees it. **What flows through a
channel is not.** The host checks who may use a channel and how long each
message is, and nothing else. So a component that reads a channel is itself
the validator of what arrives:

- An editor's own document schema decides which nodes and marks exist. Do
  not enable ones that carry raw HTML.
- Check link targets in channel content the way the host checks `href` props
  (`isSafeUrl`).
- Render names, labels and cursor captions from other users as text.
- Bound what you keep: a channel can carry a very large document.

Channel messages count towards the extension's message rate limit like any
other.

## Channels and live views

They solve different problems and work together. A live view keeps a
surface showing the tree a function returns; it is still `render`, checked
by the host, with the extension as the only writer. A channel carries state
that the portal's side also writes, to a component built for it.

For data that only changes on the server, an extension usually needs no
channel at all: it subscribes to its own backend and lets a live view redraw.
If that data is already a Yjs document, `watch` from `@sduxio/yjs/extension`
ties a live view to part of it:

```ts
const invoice = watch<Invoice>(ext, doc.getMap('invoice'));
await ext.view('main', () => summary(invoice.get()));
```

## A worked example

[`examples/extension-notes`](../examples/extension-notes) puts the pieces
together: the extension syncs a Yjs document with a Hocuspocus server, using
a token from the portal, and shares it with `shareDoc`. The React portal's
`acme.rich-text` component
([`editor.tsx`](../examples/portal-react/src/editor.tsx)) binds TipTap to it
with `useSduxDoc`, carets included. A live view on the same page shows a word
count and a flag from the document through `watch`. Run `pnpm examples` and
open <http://localhost:5175/notes> in two windows.
