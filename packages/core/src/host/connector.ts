import { isBootstrapFailed, isBootstrapReady, type BootstrapConnect } from '../protocol/messages';
import { messagePortTransport } from '../transport/message-port';
import type { Transport } from '../transport/types';
import type { ExtensionManifest } from './manifest';
import { workerBootstrapDocument } from './worker-bootstrap';

export interface Connection {
  transport: Transport;
  /** Destroy the extension's execution context. Must be safe to call more than once. */
  dispose(): void;
}

/** Starts an extension somewhere isolated and returns a channel to it. */
export type Connector = (manifest: ExtensionManifest, options: { timeoutMs: number }) => Promise<Connection>;

export interface IframeConnectorOptions {
  /** Where the hidden iframes are attached. Default `document.body`. */
  container?: HTMLElement;
  /**
   * The iframe `sandbox` attribute. Default `allow-scripts`, which gives the
   * extension an opaque origin: no access to the portal's DOM, cookies or
   * storage, and none to its own origin's either. Adding `allow-same-origin`
   * is only safe when the entry is on a different origin from the portal.
   * Applies to `entry` pages only: a `script` always gets `allow-scripts`,
   * since the page around it is the portal's own.
   */
  sandbox?: string;
  /**
   * The nonce in the `script-src` of the portal page's own
   * Content-Security-Policy. Needed if the page has such a policy: the page a
   * `script` is started from inherits it, and its inline script runs only with
   * a nonce that both allow. Not given to extensions. Default: a random one
   * for each extension.
   */
  nonce?: string;
}

/**
 * Loads each extension into a hidden sandboxed iframe and hands it one end of
 * a dedicated MessageChannel.
 *
 * The extension announces itself with a `ready` message on `window`. That
 * message is accepted only from the iframe's own window and only once; all
 * later traffic uses the private port, so no other frame can join or observe
 * the conversation.
 *
 * A manifest with an `entry` gets that page in its iframe. One with a
 * `script` gets a page of the portal's own, which starts the script in a
 * worker and does nothing else.
 */
export function createIframeConnector(options: IframeConnectorOptions = {}): Connector {
  // It is written into a policy, so it must not be able to add to one.
  if (options.nonce !== undefined && !/^[A-Za-z0-9+/_-]+={0,2}$/.test(options.nonce)) throw new Error('The nonce must be base64 text');
  return (manifest, { timeoutMs }) =>
    new Promise<Connection>((resolve, reject) => {
      const iframe = document.createElement('iframe');
      const script = manifest.script === undefined ? undefined : new URL(manifest.script, document.baseURI).href;
      iframe.setAttribute('sandbox', script === undefined ? (options.sandbox ?? 'allow-scripts') : 'allow-scripts');
      iframe.setAttribute('aria-hidden', 'true');
      iframe.setAttribute('tabindex', '-1');
      iframe.setAttribute('referrerpolicy', 'no-referrer');
      iframe.title = `sdux extension: ${manifest.id}`;
      iframe.dataset.sduxExtension = manifest.id;
      iframe.style.display = 'none';

      const cleanup = () => {
        clearTimeout(timer);
        window.removeEventListener('message', onMessage);
      };
      const timer = setTimeout(() => {
        cleanup();
        iframe.remove();
        reject(new Error(`Extension "${manifest.id}" did not become ready within ${timeoutMs}ms`));
      }, timeoutMs);

      const onMessage = (event: MessageEvent) => {
        if (event.source !== iframe.contentWindow) return;
        // Only the portal's own bootstrap page says this: the script could not be fetched, did not match, or threw.
        if (script !== undefined && isBootstrapFailed(event.data)) {
          cleanup();
          iframe.remove();
          reject(new Error(`Extension "${manifest.id}" could not be started: ${String(event.data.reason ?? 'unknown reason').slice(0, 300)}`));
          return;
        }
        if (!isBootstrapReady(event.data)) return;
        cleanup();
        const channel = new MessageChannel();
        const connect: BootstrapConnect = { sdux: 'connect', v: 1 };
        // The sandboxed document has an opaque origin, so '*' is the only
        // usable target. Delivery is still limited to this one window.
        iframe.contentWindow!.postMessage(connect, '*', [channel.port2]);
        const transport = messagePortTransport(channel.port1);
        resolve({
          transport,
          dispose() {
            transport.close();
            iframe.remove();
          },
        });
      };

      window.addEventListener('message', onMessage);
      if (script === undefined) iframe.src = manifest.entry!;
      else iframe.srcdoc = workerBootstrapDocument(manifest, script, options.nonce);
      (options.container ?? document.body).appendChild(iframe);
    });
}
