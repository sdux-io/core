import { ErrorCode, RpcError } from '../protocol/errors';
import { splitMethod, type JsonObject } from '../protocol/jsonrpc';
import { findSchemaProblem } from './json-schema';
import { CHANNEL_PROTOCOL_PATTERN, type SduxNode } from './node';

export interface TreeLimits {
  /** Maximum nesting of component nodes. Default 32. */
  maxDepth: number;
  /** Maximum number of component nodes. Default 5 000. */
  maxNodes: number;
  /** Maximum number of JSON values across all props. Default 100 000. */
  maxValues: number;
  /** Maximum length of any single string. Default 100 000. */
  maxStringLength: number;
}

export const DEFAULT_TREE_LIMITS: TreeLimits = {
  maxDepth: 32,
  maxNodes: 5_000,
  maxValues: 100_000,
  maxStringLength: 100_000,
};

export interface ValidateOptions {
  /** Actions in the tree must target this namespace. */
  extensionId: string;
  limits?: Partial<TreeLimits>;
}

const TYPE_PATTERN = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/;
const URL_KEY_PATTERN = /^(href|src|url)$|(Href|Src|Url)$/;
// `extension:` never reaches a browser as it is: the host turns it into a portal URL, or the link goes nowhere.
const SAFE_SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:', 'extension:']);
const MAX_PROP_DEPTH = 64;
/** Props that hold a JSON Schema the portal will evaluate. */
const SCHEMA_PROPS = new Set(['schema', 'visibleWhen', 'enabledWhen']);

/**
 * True for relative URLs and for absolute URLs with a harmless scheme.
 * Rejects `javascript:`, `data:`, `vbscript:` and anything else executable.
 */
export function isSafeUrl(value: string): boolean {
  // Browsers strip tabs/newlines and leading control characters before parsing.
  const cleaned = value.replace(/[\u0000- ]+/g, '');
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(cleaned);
  if (!scheme) return true; // relative, or protocol-relative (inherits http/https)
  return SAFE_SCHEMES.has(`${scheme[1]!.toLowerCase()}:`);
}

interface Budget {
  nodes: number;
  values: number;
  ids: Set<string>;
  limits: TreeLimits;
  extensionId: string;
}

function fail(path: string, message: string): never {
  throw new RpcError(ErrorCode.InvalidTree, `${message} (at ${path})`, { path });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function checkValue(value: unknown, key: string | undefined, path: string, depth: number, budget: Budget): void {
  if (++budget.values > budget.limits.maxValues) fail(path, 'Props are too large');
  if (depth > MAX_PROP_DEPTH) fail(path, 'Props are nested too deeply');

  switch (typeof value) {
    case 'undefined':
    case 'boolean':
      return;
    case 'number':
      if (!Number.isFinite(value)) fail(path, 'Numbers must be finite');
      return;
    case 'string':
      if (value.length > budget.limits.maxStringLength) fail(path, 'String is too long');
      if (key !== undefined && URL_KEY_PATTERN.test(key) && !isSafeUrl(value)) {
        fail(path, 'URL scheme is not allowed');
      }
      return;
    case 'object':
      break;
    default:
      fail(path, `Values of type ${typeof value} are not allowed`);
  }

  if (value === null) return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => checkValue(item, key, `${path}[${index}]`, depth + 1, budget));
    return;
  }
  if (!isPlainObject(value)) fail(path, 'Only plain objects are allowed');

  if ('$action' in value) {
    const method = value.$action;
    const parts = typeof method === 'string' ? splitMethod(method) : undefined;
    if (!parts) fail(path, 'Action must name a "<namespace>.<method>"');
    if (parts.namespace !== budget.extensionId) {
      fail(path, `Action must target the "${budget.extensionId}" namespace`);
    }
    for (const extra of Object.keys(value)) {
      if (extra !== '$action' && extra !== 'params') fail(path, `Unexpected action field "${extra}"`);
    }
  }
  if ('$channel' in value) {
    const name = value.$channel;
    const parts = typeof name === 'string' ? splitMethod(name) : undefined;
    if (!parts) fail(path, 'Channel must name a "<namespace>.<channel>"');
    if (parts.namespace !== budget.extensionId) {
      fail(path, `Channel must be in the "${budget.extensionId}" namespace`);
    }
    if (typeof value.protocol !== 'string' || !CHANNEL_PROTOCOL_PATTERN.test(value.protocol)) fail(path, 'Channel must name its protocol');
    if (value.mode !== 'read' && value.mode !== 'write') fail(path, 'Channel mode must be "read" or "write"');
    for (const extra of Object.keys(value)) {
      if (extra !== '$channel' && extra !== 'protocol' && extra !== 'mode') fail(path, `Unexpected channel field "${extra}"`);
    }
  }
  for (const [childKey, child] of Object.entries(value)) {
    checkValue(child, childKey, `${path}.${childKey}`, depth + 1, budget);
  }
}

function checkProps(props: unknown, path: string, budget: Budget): void {
  if (props === undefined) return;
  if (!isPlainObject(props)) fail(path, 'props must be an object');
  for (const [key, value] of Object.entries(props)) {
    checkValue(value, key, `${path}.${key}`, 1, budget);
    if (SCHEMA_PROPS.has(key) && value !== undefined) {
      const problem = findSchemaProblem(value);
      if (problem) fail(`${path}.${key}`, problem);
    }
  }
}

function checkContext(context: unknown, path: string, budget: Budget): void {
  if (!isPlainObject(context)) fail(path, 'context must be an object');
  for (const [key, value] of Object.entries(context)) checkValue(value, undefined, `${path}.${key}`, 1, budget);
}

function checkNode(node: unknown, path: string, depth: number, budget: Budget): void {
  if (!isPlainObject(node)) fail(path, 'Node must be an object');
  if (depth > budget.limits.maxDepth) fail(path, 'Tree is nested too deeply');
  if (++budget.nodes > budget.limits.maxNodes) fail(path, 'Tree has too many nodes');

  for (const key of Object.keys(node)) {
    if (key !== 'type' && key !== 'id' && key !== 'props' && key !== 'context' && key !== 'children') {
      fail(path, `Unexpected node field "${key}"`);
    }
  }
  if (typeof node.type !== 'string' || !TYPE_PATTERN.test(node.type)) {
    fail(path, 'Node type must look like "namespace.component"');
  }
  if (node.id !== undefined) {
    if (typeof node.id !== 'string' || node.id.length === 0 || node.id.length > 256) {
      fail(path, 'Node id must be a non-empty string');
    }
    if (budget.ids.has(node.id)) fail(path, `Duplicate node id "${node.id}"`);
    budget.ids.add(node.id);
  }
  checkProps(node.props, `${path}.props`, budget);
  if (node.context !== undefined) checkContext(node.context, `${path}.context`, budget);
  if (node.children !== undefined) {
    if (!Array.isArray(node.children)) fail(path, 'children must be an array');
    node.children.forEach((child, index) => checkNode(child, `${path}.children[${index}]`, depth + 1, budget));
  }
}

function budgetFor(options: ValidateOptions): Budget {
  return {
    nodes: 0,
    values: 0,
    ids: new Set(),
    limits: { ...DEFAULT_TREE_LIMITS, ...options.limits },
    extensionId: options.extensionId,
  };
}

/** Validate an untrusted component tree. Throws RpcError(InvalidTree) with the offending path. */
export function validateTree(tree: unknown, options: ValidateOptions): asserts tree is SduxNode {
  checkNode(tree, '$', 1, budgetFor(options));
}

/** Validate an untrusted context object, e.g. the payload of `sdux.update`. */
export function validateContext(context: unknown, options: ValidateOptions): asserts context is JsonObject {
  checkContext(context, '$.context', budgetFor(options));
}

/** Validate an untrusted props object, e.g. the payload of `sdux.update`. */
export function validateProps(props: unknown, options: ValidateOptions): asserts props is JsonObject {
  if (!isPlainObject(props)) fail('$.props', 'props must be an object');
  checkProps(props, '$.props', budgetFor(options));
}
