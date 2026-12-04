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
  /**
   * Data the extension wants back with every action fired by this node or
   * anything beneath it. Never rendered. The host merges it down the tree,
   * nearest node winning, and delivers the result with the action.
   */
  context?: JsonObject;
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
  /**
   * The merged `context` of the node that carries this action. Filled in by
   * the host on the tree it gives the portal; an extension cannot set it.
   */
  context?: JsonObject;
};

export function isAction(value: unknown): value is SduxAction {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { $action?: unknown }).$action === 'string'
  );
}

/** `read`: only the extension sends. `write`: the portal component may send too. */
export type ChannelMode = 'read' | 'write';

/**
 * A serialisable reference to a channel: a stream of messages between the
 * extension and whichever portal components are showing the node that carries
 * it. What the messages mean is up to `protocol`; the host only relays them.
 */
export type SduxChannel = {
  /** Fully qualified name in the owning extension's namespace, e.g. `billing.$channel/notes-7`. */
  $channel: string;
  /** What is spoken over the channel, e.g. `yjs`. The component's definition names the one it expects. */
  protocol: string;
  mode: ChannelMode;
};

export const CHANNEL_PROTOCOL_PATTERN = /^[a-z][a-z0-9.-]{0,31}$/;

export function isChannel(value: unknown): value is SduxChannel {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const { $channel, protocol, mode } = value as Record<string, unknown>;
  return typeof $channel === 'string' && typeof protocol === 'string' && (mode === 'read' || mode === 'write');
}

function withContext(value: Json | undefined, context: JsonObject): Json | undefined {
  if (typeof value !== 'object' || value === null) return value;
  if (Array.isArray(value)) return value.map((item) => withContext(item, context) as Json);
  if (isAction(value)) return { ...value, context };
  const copy: JsonObject = {};
  for (const [key, child] of Object.entries(value)) copy[key] = withContext(child, context);
  return copy;
}

/**
 * Produce the tree a portal renders from: a copy in which every action
 * descriptor carries the merged context of its node and that node's ancestors.
 * Merging is shallow; the nearest node wins.
 */
export function resolveContext(node: SduxNode, inherited: JsonObject = {}): SduxNode {
  const context = node.context ? { ...inherited, ...node.context } : inherited;
  const resolved: SduxNode = { ...node };
  if (node.props && Object.keys(context).length > 0) resolved.props = withContext(node.props, context) as JsonObject;
  if (node.children) resolved.children = node.children.map((child) => resolveContext(child, context));
  return resolved;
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
