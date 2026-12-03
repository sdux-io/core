import { SDUX_NAMESPACE } from '../protocol/messages';
import { MOUNT_PATTERN } from './routing';

/** How a portal describes an extension it is willing to load. */
export interface ExtensionManifest {
  /** Unique id and the extension's method namespace. Lowercase letters, digits and dashes. */
  id: string;
  /** URL of the extension's HTML entry page. Loaded client-side into a sandboxed iframe. */
  entry: string;
  name?: string;
  version?: string;
  /**
   * The URL prefix this extension owns, e.g. `/billing`. Default `/<id>`.
   * Everything below it is the extension's to route. `/` makes it the
   * fallback for URLs no other extension owns.
   */
  mount?: string;
  /** Surfaces this extension may render into. Omit to allow every host surface. */
  surfaces?: string[];
  permissions?: {
    /**
     * Methods of other extensions this one may call through the host,
     * as exact names (`billing.getInvoice`) or namespace wildcards (`billing.*`).
     */
    call?: string[];
    /** Ids of extensions whose partials this one may embed with `sdux.partial`. */
    embed?: string[];
  };
}

const ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;

export function validateManifest(manifest: ExtensionManifest, reserved: Iterable<string> = []): void {
  if (!ID_PATTERN.test(manifest.id)) {
    throw new Error(`Invalid extension id "${manifest.id}": use lowercase letters, digits and dashes`);
  }
  if (manifest.id === SDUX_NAMESPACE || [...reserved].includes(manifest.id)) {
    throw new Error(`Extension id "${manifest.id}" is reserved`);
  }
  if (typeof manifest.entry !== 'string' || manifest.entry.length === 0) {
    throw new Error(`Extension "${manifest.id}" has no entry URL`);
  }
  if (manifest.mount !== undefined && !MOUNT_PATTERN.test(manifest.mount)) {
    throw new Error(`Extension "${manifest.id}" mount must look like "/segment/segment"`);
  }
  const absolute = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(manifest.entry);
  if (absolute && !['http', 'https'].includes(absolute[1]!.toLowerCase())) {
    throw new Error(`Extension "${manifest.id}" entry must be an http(s) URL`);
  }
}

/** Does a `permissions.call` list allow this fully qualified method? */
export function isCallPermitted(patterns: readonly string[] | undefined, method: string): boolean {
  if (!patterns) return false;
  return patterns.some((pattern) =>
    pattern.endsWith('.*') ? method.startsWith(pattern.slice(0, -1)) : pattern === method,
  );
}
