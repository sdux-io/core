import type { HostChannel } from '@sduxio/core/host';
import { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { YJS_PROTOCOL } from './index';
import { DocLink } from './link';

export interface DocBinding {
  /** The portal's copy of the document. Bind your editor to it. */
  readonly doc: Y.Doc;
  /** Who is here. Set the local state to show this user to the others; on a read channel it stays local. */
  readonly awareness: Awareness;
  /** `read`: changes made to `doc` here are not sent anywhere. Make the editor read-only. */
  readonly mode: 'read' | 'write';
  /** True once the extension's copy has arrived. Before that the document is empty, not blank. */
  readonly synced: boolean;
  /** Run when `synced` becomes true. Returns a function that removes the listener. */
  onSynced(listener: () => void): () => void;
  /** Give the binding up. The document is destroyed when the last holder has. */
  release(): void;
}

interface Shared {
  doc: Y.Doc;
  awareness: Awareness;
  synced: boolean;
  holders: number;
  listeners: Set<() => void>;
  dispose(): void;
}

const bindings = new WeakMap<HostChannel, Shared>();

/**
 * Get the portal's copy of the Yjs document on a channel, kept in step with
 * the extension's. Components showing the same channel share one copy; each
 * calls `release` when it goes away.
 *
 * What arrives is whatever the extension and its other users put there. The
 * editor bound to the document decides what that content may contain.
 */
export function bindDoc(channel: HostChannel, options: { frameLength?: number } = {}): DocBinding {
  if (channel.protocol !== YJS_PROTOCOL) throw new Error(`Channel "${channel.id}" speaks "${channel.protocol}", not "${YJS_PROTOCOL}"`);
  let shared = bindings.get(channel);
  if (!shared) {
    const doc = new Y.Doc();
    const awareness = new Awareness(doc);
    const state: Shared = { doc, awareness, synced: false, holders: 0, listeners: new Set(), dispose: () => {} };
    const link = new DocLink({
      doc,
      awareness,
      side: 'portal',
      mode: channel.mode,
      post: (frame) => channel.send(frame),
      binary: () => channel.binary,
      frameLength: options.frameLength,
      onUpdate() {
        if (state.synced) return;
        state.synced = true;
        for (const listener of [...state.listeners]) listener();
      },
    });
    const unsubscribe = channel.subscribe((frame) => link.receive(frame));
    link.hello();
    state.dispose = () => {
      bindings.delete(channel);
      awareness.setLocalState(null); // tells the others this user has left, while the link still sends
      link.stop();
      unsubscribe();
      awareness.destroy();
      doc.destroy();
    };
    bindings.set(channel, (shared = state));
  }

  const state = shared;
  state.holders++;
  let released = false;
  return {
    doc: state.doc,
    awareness: state.awareness,
    mode: channel.mode,
    get synced() {
      return state.synced;
    },
    onSynced(listener) {
      state.listeners.add(listener);
      return () => void state.listeners.delete(listener);
    },
    release() {
      if (released) return;
      released = true;
      if (--state.holders === 0) state.dispose();
    },
  };
}
