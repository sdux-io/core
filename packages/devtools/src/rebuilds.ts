import type { SduxHost } from '@sduxio/core/host';

/** What `sdux-dev` serves beside an extension's script: a stream of `changed` events (server-sent events). */
const EVENTS_PATH = '/_sdux/events';

/** Whether a URL is on the machine the browser runs on. */
export function isLoopback(url: string): boolean {
  try {
    const { hostname } = new URL(url);
    return hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '[::1]' || /^127(\.\d{1,3}){3}$/.test(hostname);
  } catch {
    return false;
  }
}

/** The part of `EventSource` this uses, so a test can stand in for it. */
export interface RebuildStream {
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
  close(): void;
}

export interface RebuildFollowerOptions {
  /** Called when an extension starts or stops being followed. */
  onChange?: () => void;
  /** Opens the stream. Default: `EventSource`, where there is one. */
  connect?: (url: string) => RebuildStream;
}

export interface RebuildFollower {
  /** Whether rebuilds of this extension are being heard. */
  following(extensionId: string): boolean;
  destroy(): void;
}

/**
 * Reload an extension when the copy on the developer's machine is rebuilt.
 *
 * Only for an extension that is running from a registry profile whose
 * script is on this machine: the address is the one the registry gave, and
 * nothing is asked of any other. It listens where the script is served, as
 * `sdux-dev` offers; a server that offers nothing is left alone after one
 * try, and tried again when the extension is next started.
 */
export function followRebuilds(host: SduxHost, options: RebuildFollowerOptions = {}): RebuildFollower {
  const connect = options.connect ?? (typeof EventSource === 'undefined' ? undefined : (url: string): RebuildStream => new EventSource(url) as unknown as RebuildStream);
  const streams = new Map<string, { script: string; stream: RebuildStream; open: boolean }>();
  /** Scripts that were tried and offered nothing, until the extension is started again. */
  const refused = new Map<string, string>();

  const drop = (extensionId: string) => {
    const entry = streams.get(extensionId);
    if (!entry) return;
    streams.delete(extensionId);
    entry.stream.close();
    if (entry.open) options.onChange?.();
  };

  const reload = (extensionId: string) => {
    const status = host.list().find(({ manifest }) => manifest.id === extensionId)?.status;
    // One nobody has opened will fetch the new file when it is; there is nothing to restart.
    if (status !== 'active' && status !== 'failed') return;
    host.unload(extensionId, 'rebuilt');
    host.load(extensionId).catch(() => undefined); // the host reports why, as for any start
  };

  const sync = () => {
    if (!connect) return;
    const wanted = new Map<string, string>();
    for (const { manifest } of host.list()) {
      if (manifest.profile !== undefined && manifest.script !== undefined && isLoopback(manifest.script)) wanted.set(manifest.id, manifest.script);
    }
    for (const [extensionId, entry] of streams) if (wanted.get(extensionId) !== entry.script) drop(extensionId);
    for (const [extensionId, script] of refused) if (wanted.get(extensionId) !== script) refused.delete(extensionId);
    for (const [extensionId, script] of wanted) {
      if (streams.has(extensionId) || refused.get(extensionId) === script) continue;
      const entry = { script, stream: connect(new URL(EVENTS_PATH, script).href), open: false };
      streams.set(extensionId, entry);
      entry.stream.addEventListener('open', () => {
        if (streams.get(extensionId) !== entry) return;
        entry.open = true;
        options.onChange?.();
      });
      entry.stream.addEventListener('changed', ({ data }) => {
        if (streams.get(extensionId) !== entry) return;
        let named: unknown;
        try {
          named = (JSON.parse(String(data)) as { extensions?: unknown }).extensions;
        } catch {
          // Nothing said about which: take it to be this one.
        }
        if (!Array.isArray(named) || named.includes(extensionId)) reload(extensionId);
      });
      // Not there, or gone. A browser would keep asking every few seconds; this waits for the next start instead.
      entry.stream.addEventListener('error', () => {
        if (streams.get(extensionId) !== entry) return;
        refused.set(extensionId, script);
        drop(extensionId);
      });
    }
  };

  const stops = [
    host.on('status', ({ extensionId, status }) => {
      // Being started again is the moment to look once more for something to listen to.
      if (status === 'loading') refused.delete(extensionId);
      sync();
    }),
    host.on('unregistered', () => sync()),
  ];
  sync();

  return {
    following: (extensionId) => streams.get(extensionId)?.open === true,
    destroy() {
      for (const stop of stops) stop();
      for (const extensionId of [...streams.keys()]) drop(extensionId);
    },
  };
}
