import { applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates, type Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { createDecoder, encodeBinaryMessage, encodeMessage, type MessageKind } from './index';

export interface LinkOptions {
  doc: Y.Doc;
  awareness?: Awareness | undefined;
  /** Which end this is. On a `read` channel only the extension sends. */
  side: 'extension' | 'portal';
  mode: 'read' | 'write';
  /** Put one frame on the channel. */
  post(frame: string | Uint8Array): void;
  /** Whether the channel takes bytes right now. Asked for every message; text is used where it does not. */
  binary?(): boolean;
  frameLength?: number | undefined;
  /** Called when an update from the other end has been applied. */
  onUpdate?(): void;
}

/**
 * One end of a document shared over a channel. The two ends are the same
 * code: each tells the other what it has, sends what the other lacks, and
 * from then on passes along every change that did not come from the other.
 */
export class DocLink {
  private readonly decode = createDecoder();
  private readonly sends: boolean;
  private readonly receives: boolean;
  /** Awareness clients learned through the channel, so they can be dropped when it closes. */
  private readonly theirs = new Set<number>();

  constructor(private readonly options: LinkOptions) {
    this.sends = options.side === 'extension' || options.mode === 'write';
    this.receives = options.side === 'portal' || options.mode === 'write';
    options.doc.on('update', this.onDocUpdate);
    options.awareness?.on('update', this.onAwarenessUpdate);
  }

  /** Someone is at the other end and may have nothing: say what we have. */
  hello(): void {
    if (!this.sends) return;
    const { doc, awareness, side } = this.options;
    // An end that cannot be asked sends everything; otherwise each asks for what it lacks.
    if (this.receives) this.send('vector', Y.encodeStateVector(doc));
    else this.send('update', Y.encodeStateAsUpdate(doc));
    if (!awareness) return;
    // The extension speaks for everyone it knows of; a portal only for its own user.
    const clients = side === 'extension' ? [...awareness.getStates().keys()].filter((client) => !this.theirs.has(client)) : awareness.getLocalState() === null ? [] : [doc.clientID];
    if (clients.length > 0) this.send('awareness', encodeAwarenessUpdate(awareness, clients));
  }

  /** Take one frame from the channel. */
  receive(frame: string | Uint8Array): void {
    const message = this.decode(frame);
    if (!message) return;
    const { doc, awareness } = this.options;
    try {
      if (message.kind === 'vector') {
        if (this.sends) this.send('update', Y.encodeStateAsUpdate(doc, message.data));
      } else if (!this.receives) {
        return;
      } else if (message.kind === 'update') {
        Y.applyUpdate(doc, message.data, this);
        this.options.onUpdate?.();
      } else if (awareness) {
        applyAwarenessUpdate(awareness, message.data, this);
      }
    } catch (error) {
      console.error('[sdux/yjs] dropped a message that could not be applied', error);
    }
  }

  /** The other end has gone: forget the people it told us about. */
  forgetTheirs(): void {
    const { awareness } = this.options;
    if (awareness && this.theirs.size > 0) removeAwarenessStates(awareness, [...this.theirs], this);
    this.theirs.clear();
  }

  stop(): void {
    this.options.doc.off('update', this.onDocUpdate);
    this.options.awareness?.off('update', this.onAwarenessUpdate);
  }

  private send(kind: MessageKind, data: Uint8Array): void {
    const { frameLength, post, binary } = this.options;
    for (const frame of binary?.() ? encodeBinaryMessage(kind, data, frameLength) : encodeMessage(kind, data, frameLength)) post(frame);
  }

  private readonly onDocUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin !== this && this.sends) this.send('update', update);
  };

  private readonly onAwarenessUpdate = ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown): void => {
    if (origin === this) {
      for (const client of [...added, ...updated]) this.theirs.add(client);
      for (const client of removed) this.theirs.delete(client);
      return;
    }
    const { awareness, side, doc } = this.options;
    if (!this.sends || !awareness) return;
    // A portal passes on its own user only; anyone else it knows of came from the extension.
    const changed = [...added, ...updated, ...removed].filter((client) => (side === 'extension' ? !this.theirs.has(client) : client === doc.clientID));
    if (changed.length > 0) this.send('awareness', encodeAwarenessUpdate(awareness, changed));
  };
}
