import type { Transport } from '../transport/types';
import { isBootstrapConnect, isBootstrapReady, type BootstrapConnect, type BootstrapReady } from '../protocol/messages';

export interface BootstrapOptions {
  /** Only accept a portal on this origin, e.g. `https://portal.example.com`. Default: any. */
  hostOrigin?: string;
  /** Time allowed for the portal to answer. Default 10 000 ms. */
  timeoutMs?: number;
}

interface WorkerScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
}

/**
 * Where a test harness leaves a channel for the next `connect()` to take, so
 * an extension's entry file can be run as it is, with no portal: a function
 * on `globalThis` under this key that returns the transport, or nothing.
 * `@sduxio/testing` sets it. Nothing sets it in a portal, and an extension that
 * set it itself would only be talking to itself.
 */
export const TEST_TRANSPORT = Symbol.for('sdux.test.transport');

/** The transport a test harness has left for this `connect()`, if one has. */
export function takeTestTransport(): Transport | undefined {
  const provide = (globalThis as { [TEST_TRANSPORT]?: unknown })[TEST_TRANSPORT];
  return typeof provide === 'function' ? ((provide as () => Transport | undefined)() ?? undefined) : undefined;
}

const READY: BootstrapReady = { sdux: 'ready', v: 1 };
const CONNECT: BootstrapConnect = { sdux: 'connect', v: 1 };

function inWorker(): boolean {
  return typeof window === 'undefined' && typeof (globalThis as { importScripts?: unknown }).importScripts === 'function';
}

/** Announce readiness to whoever started us and wait to be handed a port. */
function awaitPort(
  target: WorkerScope,
  announce: () => void,
  accept: (event: MessageEvent) => boolean,
  timeoutMs: number,
): Promise<MessagePort> {
  return new Promise<MessagePort>((resolve, reject) => {
    const timer = setTimeout(() => {
      target.removeEventListener('message', onMessage);
      reject(new Error(`sdux: the portal did not connect within ${timeoutMs}ms`));
    }, timeoutMs);
    const onMessage = (event: MessageEvent) => {
      const port = event.ports[0];
      if (!port || !isBootstrapConnect(event.data) || !accept(event)) return;
      clearTimeout(timer);
      target.removeEventListener('message', onMessage);
      resolve(port);
    };
    target.addEventListener('message', onMessage);
    announce();
  });
}

/**
 * Obtain the private port to the portal. In an iframe it comes from the
 * parent window; in a worker it is relayed by the page that called
 * `startWorker`.
 */
export function acquirePort(options: BootstrapOptions = {}): Promise<MessagePort> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  if (inWorker()) {
    const scope = globalThis as unknown as WorkerScope;
    return awaitPort(scope, () => scope.postMessage(READY), () => true, timeoutMs);
  }
  if (typeof window === 'undefined' || window.parent === window) {
    return Promise.reject(new Error('sdux: no parent window. Extensions must be loaded by a portal.'));
  }
  return awaitPort(
    window as unknown as WorkerScope,
    () => window.parent.postMessage(READY, options.hostOrigin ?? '*'),
    (event) =>
      event.source === window.parent && (options.hostOrigin === undefined || event.origin === options.hostOrigin),
    timeoutMs,
  );
}

/**
 * Run the extension's logic in a dedicated worker instead of on the iframe's
 * main thread. Call this from the extension's entry page; the worker script
 * then calls `connect()` exactly as it would in an iframe.
 *
 * Recommended for anything non-trivial: not every browser gives a
 * cross-origin iframe its own process, and where it does not, an extension
 * that blocks its main thread blocks the portal's too. A worker never can.
 *
 * In the default sandbox the page has an opaque origin, so the script is
 * fetched and started from a blob. It must therefore be a single bundled
 * file served with `Access-Control-Allow-Origin`.
 */
export async function startWorker(scriptUrl: string | URL, options: BootstrapOptions = {}): Promise<Worker> {
  const url = new URL(scriptUrl, location.href).href;
  let worker: Worker;
  try {
    worker = new Worker(url);
  } catch {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`sdux: could not load worker script (${response.status})`);
    const blob = new Blob([await response.text()], { type: 'text/javascript' });
    const blobUrl = URL.createObjectURL(blob);
    worker = new Worker(blobUrl);
    URL.revokeObjectURL(blobUrl);
  }

  const timeoutMs = options.timeoutMs ?? 10_000;
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('sdux: the worker did not call connect()')), timeoutMs);
      worker.addEventListener('error', (event) => reject(new Error(`sdux: worker failed: ${event.message}`)), {
        once: true,
      });
      const onMessage = (event: MessageEvent) => {
        if (!isBootstrapReady(event.data)) return;
        clearTimeout(timer);
        worker.removeEventListener('message', onMessage);
        resolve();
      };
      worker.addEventListener('message', onMessage);
    });
    const port = await acquirePort(options);
    worker.postMessage(CONNECT, [port]);
  } catch (error) {
    worker.terminate();
    throw error;
  }
  return worker;
}
