import type { ExtensionManifest } from './manifest';

/**
 * The page the portal puts in an extension's sandboxed iframe when the
 * manifest names a `script`. It is the portal's code, not the extension's:
 * it fetches the script, starts it in a worker and relays the portal's port
 * to it, and does nothing else. The extension therefore never runs on a main
 * thread, and its worker lives under the policy set here.
 *
 * Kept as text because it runs in another document; nothing here can reach
 * this module's scope.
 */
const BOOT = `
var parentWindow = window.parent;
function tell(message) { parentWindow.postMessage(message, '*'); }
function fail(reason) { tell({ sdux: 'failed', v: 1, reason: String(reason).slice(0, 300) }); }
fetch(config.url, config.integrity ? { credentials: 'omit', integrity: config.integrity } : { credentials: 'omit' })
  .then(function (response) {
    if (!response.ok) throw new Error('the script could not be loaded (' + response.status + ')');
    return response.blob();
  })
  .then(function (body) {
    var url = URL.createObjectURL(new Blob([body], { type: 'text/javascript' }));
    var worker = new Worker(url, { name: config.id });
    worker.addEventListener('error', function (event) { fail('the script failed' + (event.message ? ': ' + event.message : '')); });
    worker.addEventListener('message', function ready(event) {
      if (!event.data || event.data.sdux !== 'ready') return;
      worker.removeEventListener('message', ready);
      URL.revokeObjectURL(url);
      tell({ sdux: 'ready', v: 1 });
    });
    window.addEventListener('message', function (event) {
      if (event.source !== parentWindow || !event.data || event.data.sdux !== 'connect' || !event.ports[0]) return;
      worker.postMessage(event.data, [event.ports[0]]);
    });
  })
  .catch(function (error) { fail(error && error.message ? error.message : error); });
`;

const escapeAttribute = (value: string): string => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** What the worker may connect to: where its script came from, plus what the manifest lists. */
export function workerConnectSources(script: string, network: readonly string[] | undefined): string[] {
  if (network?.includes('*')) return ['*'];
  return [...new Set([new URL(script).origin, ...(network ?? [])])];
}

/**
 * The content security policy of the bootstrap page. A worker started from a
 * blob inherits it, so `connect-src` is what the extension can reach:
 * `fetch`, `WebSocket`, `EventSource`. Nothing else loads at all.
 */
export function workerPolicy(script: string, network: readonly string[] | undefined, nonce: string): string {
  return [`default-src 'none'`, `script-src 'nonce-${nonce}'`, `worker-src blob:`, `connect-src ${workerConnectSources(script, network).join(' ')}`].join('; ');
}

const randomNonce = (): string => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');

/**
 * The bootstrap page for one extension, as the `srcdoc` of its iframe.
 * `script` must be an absolute URL, and `nonce` base64 text.
 */
export function workerBootstrapDocument(manifest: Pick<ExtensionManifest, 'id' | 'integrity' | 'network'>, script: string, nonce: string = randomNonce()): string {
  const config = { id: manifest.id, url: script, ...(manifest.integrity === undefined ? {} : { integrity: manifest.integrity }) };
  // In a script element: nothing in the data may end it.
  const data = JSON.stringify(config).replace(/</g, '\\u003c');
  return [
    '<!doctype html>',
    `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(workerPolicy(script, manifest.network, nonce))}">`,
    `<script nonce="${nonce}">(function (config) {${BOOT}})(${data});</script>`,
  ].join('\n');
}
