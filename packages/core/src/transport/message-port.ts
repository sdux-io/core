import type { Transport } from './types';

/** Minimal structural type so this also accepts Worker and DedicatedWorkerGlobalScope. */
export interface PortLike {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  start?(): void;
  close?(): void;
  terminate?(): void;
}

/** Wrap a MessagePort (or a Worker, or a worker's global scope) as a Transport. */
export function messagePortTransport(port: PortLike): Transport {
  let closed = false;
  port.start?.();
  return {
    send(message) {
      if (!closed) port.postMessage(message);
    },
    onMessage(listener) {
      const handler = (event: MessageEvent) => listener(event.data);
      port.addEventListener('message', handler);
      return () => port.removeEventListener('message', handler);
    },
    close() {
      if (closed) return;
      closed = true;
      port.close?.();
    },
  };
}
