import { ErrorCode, RpcError } from '../protocol/errors';
import type { JsonObject } from '../protocol/jsonrpc';
import type { SduxNode } from './node';

/**
 * Patches: a change to a tree already on a surface, addressed by node id, so
 * a small change to a large tree does not send the whole tree again.
 */

/** Stands in a patch for a subtree the surface already has, by the id of its root. */
export type KeptNode = { $keep: string };
/** A node in a patch: like `SduxNode`, but any child may be a `KeptNode`. */
export type PatchNode = Omit<SduxNode, 'children'> & { children?: (PatchNode | KeptNode)[] };

export type PatchOp =
  /** Replace the node's props and context with these (absent means none). Its children stay. */
  | { op: 'set'; id: string; props?: JsonObject; context?: JsonObject }
  /**
   * Replace the node and everything under it. `{ $keep: id }` among the new
   * children, at any depth, puts back a subtree that was under the old node.
   */
  | { op: 'replace'; id: string; node: PatchNode };

/** The most operations one patch may carry. A change needing more is better sent as a render. */
export const MAX_PATCH_OPS = 500;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isKept = (value: unknown): value is KeptNode => isObject(value) && typeof value.$keep === 'string';

/** Copy the path from `root` to the node with `id`, putting `change(node)` in its place. Everything else is shared. */
function swap(root: SduxNode, id: string, change: (node: SduxNode) => SduxNode): SduxNode | undefined {
  if (root.id === id) return change(root);
  const children = root.children;
  if (!children) return undefined;
  for (let index = 0; index < children.length; index++) {
    const changed = swap(children[index]!, id, change);
    if (changed) return { ...root, children: [...children.slice(0, index), changed, ...children.slice(index + 1)] };
  }
  return undefined;
}

function index(node: SduxNode, into: Map<string, SduxNode>): Map<string, SduxNode> {
  if (node.id !== undefined && !into.has(node.id)) into.set(node.id, node);
  for (const child of node.children ?? []) index(child, into);
  return into;
}

/**
 * Apply a patch to a tree and return the new tree. The old one is not
 * touched, and the parts the patch leaves alone are shared between the two.
 *
 * Only the patch's own shape is checked here. The result is an ordinary
 * tree that came from an extension: validate it as you would a render.
 * Throws RpcError(InvalidParams) for a patch that does not fit the tree.
 */
export function applyPatch(tree: SduxNode, ops: unknown, maxDepth = 32): SduxNode {
  const bad = (message: string): never => {
    throw new RpcError(ErrorCode.InvalidParams, `Patch: ${message}`);
  };
  if (!Array.isArray(ops) || ops.length === 0) return bad('"ops" must be a list with something in it');
  if (ops.length > MAX_PATCH_OPS) bad(`too many operations (${ops.length}; the limit is ${MAX_PATCH_OPS})`);

  let current = tree;
  for (const op of ops as unknown[]) {
    if (!isObject(op) || typeof op.id !== 'string') return bad('every operation needs an "id"');
    const id = op.id;
    let next: SduxNode | undefined;
    if (op.op === 'set') {
      next = swap(current, id, (node) => {
        const { props: _props, context: _context, ...rest } = node;
        return {
          ...rest,
          ...(op.props === undefined ? {} : { props: op.props as JsonObject }),
          ...(op.context === undefined ? {} : { context: op.context as JsonObject }),
        };
      });
    } else if (op.op === 'replace') {
      next = swap(current, id, (old) => {
        const available = index(old, new Map());
        const build = (value: unknown, depth: number): SduxNode => {
          if (isKept(value)) {
            const kept = available.get(value.$keep);
            if (!kept) return bad(`nothing to keep as "${value.$keep}" under "${id}"`);
            available.delete(value.$keep);
            return kept;
          }
          // Anything else that is wrong with it is for tree validation to say, which names the place.
          if (!isObject(value) || !Array.isArray(value.children)) return value as SduxNode;
          if (depth >= maxDepth) return bad('nested too deeply');
          return { ...value, children: value.children.map((child) => build(child, depth + 1)) } as SduxNode;
        };
        if (isKept(op.node)) return bad('the replacement itself cannot be a kept node');
        return build(op.node, 1);
      });
    } else {
      return bad(`unknown operation "${String(op.op)}"`);
    }
    if (!next) return bad(`no node "${id}"`);
    current = next;
  }
  return current;
}

/**
 * Work out a patch that turns `before` into `after`, or `undefined` when
 * there is none worth having: the roots differ in id or type, or ids are
 * missing where they are needed or used twice. Then send the whole tree.
 *
 * Nodes are matched by `id`. A node that changed and has no id is sent
 * again along with its nearest ancestor that has one, so ids on the parts
 * that change, and on the items of long lists, are what make patches small.
 */
export function diffTrees(before: SduxNode, after: SduxNode): PatchOp[] | undefined {
  if (!unique(before) || !unique(after)) return undefined;
  const text = new WeakMap<object, string>();
  const json = (value: object | undefined): string => {
    if (value === undefined) return '';
    let cached = text.get(value);
    if (cached === undefined) text.set(value, (cached = JSON.stringify(value)));
    return cached;
  };
  const same = (a: SduxNode, b: SduxNode) => a === b || json(a) === json(b);
  const matches = (a: SduxNode, b: SduxNode) => a.id !== undefined && a.id === b.id && a.type === b.type;

  const ops: PatchOp[] = [];
  /** `a` and `b` match and differ somewhere. */
  const walk = (a: SduxNode, b: SduxNode): void => {
    const was = a.children ?? [];
    const now = b.children ?? [];
    const ownSame = json(a.props) === json(b.props) && json(a.context) === json(b.context);
    const aligned = (a.children === undefined) === (b.children === undefined) && was.length === now.length && now.every((child, at) => same(was[at]!, child) || matches(was[at]!, child));
    if (aligned) {
      if (!ownSame) ops.push({ op: 'set', id: b.id!, ...(b.props ? { props: b.props } : {}), ...(b.context ? { context: b.context } : {}) });
      now.forEach((child, at) => {
        if (!same(was[at]!, child)) walk(was[at]!, child);
      });
      return;
    }
    const under = index(a, new Map());
    under.delete(a.id!);
    const inside: [SduxNode, SduxNode][] = [];
    const { children: _children, ...own } = b;
    const children = now.map((child) => {
      const old = child.id === undefined ? undefined : under.get(child.id);
      if (!old || !matches(old, child)) return child;
      inside.push([old, child]);
      return { $keep: child.id! };
    });
    ops.push({ op: 'replace', id: b.id!, node: b.children === undefined ? own : { ...own, children } });
    for (const [old, child] of inside) if (!same(old, child)) walk(old, child);
  };

  if (same(before, after)) return [];
  if (!matches(before, after)) return undefined;
  walk(before, after);
  return ops.length > MAX_PATCH_OPS ? undefined : ops;
}

function unique(tree: SduxNode, seen = new Set<string>()): boolean {
  if (tree.id !== undefined) {
    if (seen.has(tree.id)) return false;
    seen.add(tree.id);
  }
  return (tree.children ?? []).every((child) => unique(child, seen));
}
