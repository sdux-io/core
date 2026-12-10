import { ui } from '@sduxio/components';
import { builder, connect } from '@sduxio/core/extension';
import { shareDoc, watch } from '@sduxio/yjs/extension';
import { HocuspocusProvider } from '@hocuspocus/provider';
import * as Y from 'yjs';
import { richText } from '../../portal-shared/components';

/**
 * Notes that several people edit at once.
 *
 * The document is a Yjs document. This extension keeps it in step with a
 * sync server (Hocuspocus here) exactly as it would outside a portal, and
 * shares it with the portal's editor component over a channel. Everything
 * else on the page is an ordinary tree, redrawn when the document changes.
 */

/** Injected by the dev server: where the example sync server listens. */
declare const __SYNC_URL__: string;

const editor = builder(richText);

/** Count the words in what the editor stores: an XML fragment whose text sits between the tags. */
function wordCount(xml: string): number {
  const text = xml.replace(/<[^>]*>/g, ' ').trim();
  return text === '' ? 0 : text.split(/\s+/).length;
}

async function main() {
  const ext = await connect();

  const doc = new Y.Doc();
  const provider = new HocuspocusProvider({
    url: __SYNC_URL__,
    name: 'notes/team',
    document: doc,
    // The extension's backend would check this. Extensions get tokens only from the portal.
    token: async () => (await ext.getToken('self')).token,
  });
  ext.onShutdown(() => provider.destroy());

  // 1. Collaborative editing: the portal's editor works on its own copy, kept in step over a channel.
  const notes = shareDoc(ext, doc, { name: 'notes/team', ...(provider.awareness ? { awareness: provider.awareness } : {}) });

  // 2. Live read-only data: read the document inside a live view and it is redrawn as the document changes.
  const body = watch<string>(ext, doc.getXmlFragment('default'));
  const review = watch<{ reviewed?: boolean }>(ext, doc.getMap('review'));
  const toggleReviewed = ext.action(() => void doc.getMap('review').set('reviewed', review.get().reviewed !== true));

  ext.route('/', async () => {
    await ext.view('main', () => {
      const words = wordCount(body.get());
      const reviewed = review.get().reviewed === true;
      return ui.stack({ gap: 'md' }, [
        ui.heading({ text: 'Team notes' }),
        ui.text({ text: 'Open this page in two windows: both edit the same document.', variant: 'muted' }),
        ext.supports(richText.type)
          ? editor({ id: 'notes', content: notes.ref, placeholder: 'Write something…' })
          : ui.alert({ id: 'no-editor', level: 'warning', text: 'This portal has no rich-text editor, so the notes cannot be edited here. The summary below still follows them.' }),
        ui.card({ title: 'Summary' }, [
          ui.text({ id: 'words', text: `${words} ${words === 1 ? 'word' : 'words'}` }),
          ui.text({ id: 'review', text: reviewed ? 'Reviewed' : 'Not reviewed yet' }),
          ui.button({ id: 'toggle-review', label: reviewed ? 'Reopen' : 'Mark as reviewed', onClick: toggleReviewed }),
        ]),
      ]);
    });
    return { title: 'Team notes' };
  });
}

void main();
