import type { SduxComponent } from '@sduxio/react';
import { useSduxDoc, type SduxDoc } from '@sduxio/yjs/react';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCaret from '@tiptap/extension-collaboration-caret';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';

/**
 * This portal's `acme.rich-text`: a TipTap editor working on the portal's
 * copy of a Yjs document that arrives over a channel.
 *
 * The host does not read what a channel carries, so this component decides
 * what the document may contain. The editor's schema is that decision: only
 * the node and mark types listed here exist, anything else in the document
 * is dropped, and nothing here takes raw HTML or a URL from the document.
 */

/** Who the other users see. A real portal would take this from its session. */
function currentUser(): { name: string; color: string } {
  let name = 'Ada Lovelace';
  try {
    name = localStorage.getItem('sdux-demo-user') ?? name;
  } catch {
    // storage unavailable: keep the default
  }
  const hue = [...name].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 360, 7);
  return { name, color: `hsl(${hue} 70% 40%)` };
}

function Editor({ shared, placeholder }: { shared: SduxDoc; placeholder: string }) {
  const editor = useEditor(
    {
      extensions: [
        // Undo comes from the collaboration extension, which only undoes this user's changes. No links: see above.
        StarterKit.configure({ undoRedo: false, link: false }),
        Collaboration.configure({ document: shared.doc }),
        // On a read channel this user's cursor is not sent anywhere, so there is nothing to show the others.
        ...(shared.mode === 'write' ? [CollaborationCaret.configure({ provider: { awareness: shared.awareness }, user: currentUser() })] : []),
      ],
      editable: shared.mode === 'write',
      editorProps: { attributes: { 'aria-label': placeholder, role: 'textbox', 'aria-multiline': 'true' } },
    },
    [shared.doc],
  );
  return <EditorContent editor={editor} />;
}

export const RichText: SduxComponent = ({ node, root }) => {
  const shared = useSduxDoc(node.props?.content);
  const placeholder = typeof node.props?.placeholder === 'string' ? node.props.placeholder : 'Text';
  return (
    <div className="rich-text" {...root}>
      {/* Until the extension's copy has arrived the document is not empty, only unknown: do not let the user type into it. */}
      {shared?.synced ? <Editor shared={shared} placeholder={placeholder} /> : <p className="muted">Loading…</p>}
    </div>
  );
};
