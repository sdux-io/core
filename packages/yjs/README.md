# @sduxio/yjs

[Yjs](https://yjs.dev) documents over [SDUX](https://github.com/sdux-io/core)
channels: state that several people edit at once, shared between a sandboxed
extension and the portal component that shows it.

```sh
npm install @sduxio/core @sduxio/yjs yjs y-protocols
```

The extension keeps a document in step with its server however it already
does. This package adds the portal as one more peer, over a channel:

```
 other users ── sync server ── extension's Y.Doc ══ channel ══ portal's Y.Doc ── editor
```

## In an extension

```ts
import { shareDoc } from '@sduxio/yjs/extension';
import * as Y from 'yjs';

const doc = new Y.Doc();
// Your own sync: a Hocuspocus or y-websocket provider, with a token from ext.getToken().
const provider = new HocuspocusProvider({ url, name: `notes/${id}`, document: doc, token });

const notes = shareDoc(ext, doc, { name: `notes/${id}`, awareness: provider.awareness });
await ext.render('main', editor({ content: notes.ref }));
```

| Option | Meaning |
| --- | --- |
| `name` | Names the document. Sharing the same document under the same name again returns the same share |
| `mode` | `write` (default), or `read` to show the document without letting the portal's users change it |
| `awareness` | Who is here and where their cursors are; usually your provider's |

### Live data that nobody edits

A read-only display rarely needs a channel. Read the document inside a live
view and the tree is redrawn, through `render` and checked by the host, when
that part of the document changes:

```ts
import { watch } from '@sduxio/yjs/extension';

const invoice = watch<Invoice>(ext, doc.getMap('invoice'));
await ext.view('main', () => summary(invoice.get()));
```

## In a portal

```ts
import { bindDoc } from '@sduxio/yjs/portal';

const binding = bindDoc(host.channel(extensionId, node.props.content));
binding.doc;         // bind your editor to it
binding.awareness;   // set the local state to show this user to the others
binding.synced;      // false until the extension's copy has arrived
binding.release();   // when the component goes away
```

Components showing the same channel share one copy. With `@sduxio/react`:

```tsx
import { useSduxDoc } from '@sduxio/yjs/react';

const Editor: SduxComponent = ({ node, root }) => {
  const shared = useSduxDoc(node.props?.content);
  // e.g. TipTap: Collaboration.configure({ document: shared.doc }), editable: shared.mode === 'write'
};
```

Declare the prop in the component's definition, so the host checks it:

```ts
defineComponent({ type: 'acme.editor', props: { type: 'object', required: ['content'] }, channels: { content: { protocol: 'yjs' } } });
```

## What to keep in mind

- **The host does not read the document.** Trees are validated; channel
  content is not. The editor's schema decides what the document may contain:
  leave out anything that carries raw HTML, and check link targets.
- **Names in awareness are text from other people.** Render them as text.
- **Read mode is enforced by the portal's end of the channel**, which
  refuses to send. Edits a component makes to a read-only copy go nowhere.
- **Two copies exist**, one on each side of the boundary, so a document
  takes roughly twice the memory.
- **Messages are bytes where the channel takes them**, and base64 text
  where it does not (an extension or portal on an older build of SDUX).
  Either way they are split into frames below the portal's length limit. If
  the portal lowered that limit, pass a matching `frameLength`.
- **Both ends need a build of this package that reads byte frames.** One
  that predates them reads only text and would drop what a newer end sends.

More in [docs/channels.md](https://github.com/sdux-io/core/blob/main/docs/channels.md).
A complete example with TipTap and Hocuspocus is in
[examples/extension-notes](https://github.com/sdux-io/core/tree/main/examples/extension-notes).

## Licence

MIT
