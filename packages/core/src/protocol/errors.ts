import type { Json, RpcErrorObject } from './jsonrpc';

export const ErrorCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
  /** No response arrived in time. Raised locally, never sent. */
  Timeout: -32000,
  /** The caller is not permitted to do this. */
  Forbidden: -32001,
  /** A component tree failed validation. */
  InvalidTree: -32002,
  /** Too many messages in the rate-limit window. */
  RateLimited: -32003,
  /** The surface does not exist or is not available to this extension. */
  UnknownSurface: -32004,
  /** The channel closed before a response arrived. Raised locally. */
  Closed: -32005,
  /** The target extension is not loaded or could not be loaded. */
  Unavailable: -32006,
  /** Protocol versions are incompatible. */
  IncompatibleVersion: -32007,
  /** The portal could not get the requested token. No detail is given. */
  TokenUnavailable: -32008,
  /** A method's provider returned something its contract does not allow. No detail is given. */
  InvalidResult: -32009,
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export class RpcError extends Error {
  readonly code: number;
  readonly data?: Json;

  constructor(code: number, message: string, data?: Json) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
    if (data !== undefined) this.data = data;
  }

  toObject(): RpcErrorObject {
    return this.data === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, data: this.data };
  }

  static fromObject(error: RpcErrorObject): RpcError {
    return new RpcError(error.code, error.message, error.data);
  }
}
