import type { Transport } from './types';

interface Side {
  listeners: Set<(message: unknown) => void>;
  /** Messages that arrived before anyone listened; a MessagePort queues the same way until started. */
  backlog: unknown[];
  closed: boolean;
}

/**
 * Two connected in-process transports. Messages are structured-cloned and
 * delivered asynchronously, matching postMessage semantics closely enough to
 * catch non-cloneable payloads in tests.
 */
export function createMemoryTransportPair(): [Transport, Transport] {
  const make = (): Side => ({ listeners: new Set(), backlog: [], closed: false });
  const a = make();
  const b = make();

  const deliver = (to: Side, message: unknown) => {
    if (to.closed) return;
    if (to.listeners.size === 0) to.backlog.push(message);
    else for (const listener of [...to.listeners]) listener(message);
  };

  const side = (self: Side, other: Side): Transport => ({
    send(message) {
      if (self.closed || other.closed) return;
      const copy = structuredClone(message);
      queueMicrotask(() => deliver(other, copy));
    },
    onMessage(listener) {
      self.listeners.add(listener);
      if (self.backlog.length > 0) {
        const queued = self.backlog.splice(0);
        queueMicrotask(() => queued.forEach((message) => deliver(self, message)));
      }
      return () => self.listeners.delete(listener);
    },
    close() {
      self.closed = true;
      self.listeners.clear();
      self.backlog.length = 0;
    },
  });

  return [side(a, b), side(b, a)];
}
