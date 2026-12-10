import type { SduxChannel } from '@sduxio/core';
import type { Channel, SduxExtension } from '@sduxio/core/extension';
import type { Awareness } from 'y-protocols/awareness';
import type * as Y from 'yjs';
import { YJS_PROTOCOL } from './index';
import { DocLink } from './link';

export interface ShareOptions {
  /** A name for the document, e.g. `notes/7`. Sharing the same document under the same name again returns the same share. */
  name?: string;
  /** `write` (the default) lets the portal's users edit. `read` only shows them the document. */
  mode?: 'read' | 'write';
  /** Who is here and where their cursors are. Usually the one your sync provider keeps. */
  awareness?: Awareness;
  /** The longest frame to send. Lower it if the portal's channel limit is below the default. */
  frameLength?: number;
}

export interface SharedDoc {
  /** Put this in the component's channel prop. */
  readonly ref: SduxChannel;
  readonly channel: Channel;
  readonly doc: Y.Doc;
  /** Stop sharing and close the channel. The document itself is untouched. */
  stop(): void;
}

const shares = new WeakMap<Channel, SharedDoc>();

/**
 * Share a Yjs document with the portal components that show it. Keep the
 * document in step with your server however you already do (a Hocuspocus or
 * y-websocket provider, say): this adds the portal as one more peer.
 *
 *     const doc = new Y.Doc();
 *     new HocuspocusProvider({ url, name: `notes/${id}`, document: doc, token });
 *     const notes = shareDoc(ext, doc, { name: `notes/${id}` });
 *     await ext.render('main', editor({ content: notes.ref }));
 */
export function shareDoc(ext: Pick<SduxExtension, 'channel'>, doc: Y.Doc, options: ShareOptions = {}): SharedDoc {
  const mode = options.mode ?? 'write';
  const channel = ext.channel({ protocol: YJS_PROTOCOL, mode, ...(options.name === undefined ? {} : { name: options.name }) });
  const existing = shares.get(channel);
  if (existing) {
    if (existing.doc !== doc) throw new Error(`"${options.name}" already shares a different document`);
    return existing;
  }

  const link = new DocLink({ doc, awareness: options.awareness, side: 'extension', mode, post: (frame) => void channel.send(frame), binary: () => channel.binary, frameLength: options.frameLength });
  const stops = [channel.onOpen(() => link.hello()), channel.onMessage((frame) => link.receive(frame)), channel.onClose(() => link.forgetTheirs())];
  const share: SharedDoc = {
    ref: channel.ref,
    channel,
    doc,
    stop() {
      if (shares.get(channel) !== share) return;
      shares.delete(channel);
      stops.forEach((stop) => stop());
      link.forgetTheirs();
      link.stop();
      channel.close();
    },
  };
  shares.set(channel, share);
  // Already being listened to (the channel was made earlier): greet now.
  if (channel.open) link.hello();
  return share;
}

/**
 * Read part of a Yjs document inside a live view, so the view is drawn again
 * whenever that part changes. This is all a read-only display of live data
 * needs: the tree still goes through `render` and is checked by the host.
 *
 *     const invoice = watch<Invoice>(ext, doc.getMap('invoice'));
 *     await ext.view('main', () => summary(invoice.get()));
 */
export function watch<T = unknown>(
  ext: Pick<SduxExtension, 'state'>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Yjs types are invariant in their event type
  target: Y.AbstractType<any>,
): { get(): T; stop(): void } {
  const version = ext.state(0);
  const bump = () => version.update((count) => count + 1);
  target.observeDeep(bump);
  return {
    get() {
      version.get(); // records that the view depends on this
      return target.toJSON() as T;
    },
    stop: () => target.unobserveDeep(bump),
  };
}
