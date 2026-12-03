import type { Json, JsonObject } from '../protocol/jsonrpc';

/**
 * One node of a server-driven component tree. The portal maps `type` to a
 * concrete component; the extension never sees or touches the real UI.
 */
export type SduxNode = {
  /** Namespaced component type, e.g. `sdux.tabs` or a portal-specific `acme.chart`. */
  type: string;
  /** Stable identity, unique within the tree. Required to target the node with `sdux.update`. */
  id?: string;
  props?: JsonObject;
  children?: SduxNode[];
};

/**
 * A serialisable reference to something the extension wants to be told about.
 * The portal wires it to a real event handler; when it fires the host sends a
 * request for `$action` back to the owning extension.
 */
export type SduxAction = {
  /** Fully qualified method in the owning extension's namespace, e.g. `billing.tabSelected`. */
  $action: string;
  /** Static data echoed back on invocation. */
  params?: Json;
};

export function isAction(value: unknown): value is SduxAction {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { $action?: unknown }).$action === 'string'
  );
}

/** Depth-first search for a node by id. */
export function findNode(root: SduxNode, id: string): SduxNode | undefined {
  if (root.id === id) return root;
  for (const child of root.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return undefined;
}
