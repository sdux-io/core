import { isBootstrapReady, type BootstrapConnect } from '../protocol/messages';
import { messagePortTransport } from '../transport/message-port';
import type { Transport } from '../transport/types';
import type { ExtensionManifest } from './manifest';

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
   */
  sandbox?: string;
}

/**
 * Loads each extension into a hidden sandboxed iframe and hands it one end of
 * a dedicated MessageChannel.
 *
 * The extension announces itself with a `ready` message on `window`. That
 * message is accepted only from the iframe's own window and only once; all
 * later traffic uses the private port, so no other frame can join or observe
 * the conversation.
 */
export function createIframeConnector(options: IframeConnectorOptions = {}): Connector {
  return (manifest, { timeoutMs }) =>
    new Promise<Connection>((resolve, reject) => {
      const iframe = document.createElement('iframe');
      iframe.setAttribute('sandbox', options.sandbox ?? 'allow-scripts');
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
        if (event.source !== iframe.contentWindow || !isBootstrapReady(event.data)) return;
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
      iframe.src = manifest.entry;
      (options.container ?? document.body).appendChild(iframe);
    });
}
