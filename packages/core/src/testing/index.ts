import type { Connector } from '../host/connector';
import type { ExtensionManifest } from '../host/manifest';
import { createMemoryTransportPair } from '../transport/memory';
import type { Transport } from '../transport/types';

/**
 * A host connector that runs extensions in-process, for unit tests of portal
 * or extension code. `boot` plays the role of the extension's entry script:
 * pass its transport to `connect({ transport })`.
 *
 * There is no isolation here; never use it outside tests.
 */
export function createMemoryConnector(
  boot: (transport: Transport, manifest: ExtensionManifest) => void | Promise<void>,
): Connector {
  return async (manifest) => {
    const [hostSide, extensionSide] = createMemoryTransportPair();
    void Promise.resolve(boot(extensionSide, manifest)).catch((error) => {
      console.error(`[sdux] test extension "${manifest.id}" failed to boot`, error);
    });
    return {
      transport: hostSide,
      dispose() {
        hostSide.close();
        extensionSide.close();
      },
    };
  };
}

export { createMemoryTransportPair };
