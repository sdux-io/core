/**
 * JSON-RPC 2.0 message shapes used on every SDUX channel.
 *
 * Batches are intentionally not supported: one postMessage carries one message.
 */

export type Json = null | boolean | number | string | Json[] | JsonObject;
/** `undefined` members are tolerated so typed prop objects are assignable; they are never meaningful on the wire. */
export type JsonObject = { [key: string]: Json | undefined };

export type RpcId = number | string;

export type RpcRequest = { jsonrpc: '2.0'; id: RpcId; method: string; params?: Json };
export type RpcNotification = { jsonrpc: '2.0'; method: string; params?: Json };
export type RpcErrorObject = { code: number; message: string; data?: Json };
export type RpcSuccess = { jsonrpc: '2.0'; id: RpcId; result: Json };
export type RpcFailure = { jsonrpc: '2.0'; id: RpcId | null; error: RpcErrorObject };
export type RpcResponse = RpcSuccess | RpcFailure;
export type RpcMessage = RpcRequest | RpcNotification | RpcResponse;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isId(value: unknown): value is RpcId {
  return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
}

/** A request (has `id`) or a notification (no `id`). */
export function isCall(value: unknown): value is RpcRequest | RpcNotification {
  return (
    isRecord(value) &&
    value.jsonrpc === '2.0' &&
    typeof value.method === 'string' &&
    (!('id' in value) || isId(value.id))
  );
}

export function isResponse(value: unknown): value is RpcResponse {
  if (!isRecord(value) || value.jsonrpc !== '2.0' || 'method' in value) return false;
  if ('result' in value) return isId(value.id);
  if (!isRecord(value.error)) return false;
  return (
    (value.id === null || isId(value.id)) &&
    typeof value.error.code === 'number' &&
    typeof value.error.message === 'string'
  );
}

/**
 * Methods are `<namespace>.<name>`. The namespace is everything before the
 * first dot; `sdux` is reserved for the framework, every other namespace is
 * either an extension id or a portal-defined API.
 */
export function splitMethod(method: string): { namespace: string; name: string } | undefined {
  const dot = method.indexOf('.');
  if (dot <= 0 || dot === method.length - 1) return undefined;
  return { namespace: method.slice(0, dot), name: method.slice(dot + 1) };
}
