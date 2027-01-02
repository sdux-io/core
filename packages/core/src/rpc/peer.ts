import { ErrorCode, RpcError } from '../protocol/errors';
import { isCall, isResponse, type Json, type RpcId, type RpcMessage } from '../protocol/jsonrpc';
import type { Transport } from '../transport/types';

export type RpcHandler = (
  method: string,
  params: Json | undefined,
  info: { notification: boolean },
) => Json | undefined | void | Promise<Json | undefined | void>;

export interface RpcPeerOptions {
  /** Serves inbound requests and notifications. Throw an RpcError to control the error response. */
  handler?: RpcHandler;
  /** Default time to wait for a response. Default 10 000 ms. */
  timeoutMs?: number;
  /** Called with errors that cannot be reported to the other side. */
  onError?: (error: unknown) => void;
}

export interface RequestOptions {
  /** `false` waits for as long as the channel is open: for an answer a person gives. */
  timeoutMs?: number | false;
}

interface Pending {
  resolve: (value: Json) => void;
  reject: (error: Error) => void;
  method: string;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Start the timeout from zero. */
  arm: () => void;
  /** How many holds are keeping the timeout suspended. */
  holds: number;
}

/**
 * One end of a JSON-RPC 2.0 conversation. Both ends are symmetric: each can
 * send requests and notifications, and each serves the other's.
 */
export class RpcPeer {
  private readonly pending = new Map<RpcId, Pending>();
  private readonly unsubscribe: () => void;
  private nextId = 1;
  private closed = false;

  constructor(
    private readonly transport: Transport,
    private readonly options: RpcPeerOptions = {},
  ) {
    this.unsubscribe = transport.onMessage((message) => this.receive(message));
  }

  get isClosed(): boolean {
    return this.closed;
  }

  request<T extends Json = Json>(method: string, params?: Json, options: RequestOptions = {}): Promise<T> {
    if (this.closed) return Promise.reject(new RpcError(ErrorCode.Closed, 'Channel is closed'));
    const id = this.nextId++;
    const timeoutMs = options.timeoutMs ?? this.options.timeoutMs ?? 10_000;
    return new Promise<T>((resolve, reject) => {
      const entry: Pending = {
        resolve: resolve as (value: Json) => void,
        reject,
        method,
        timer: undefined,
        holds: 0,
        arm: () => {
          if (timeoutMs === false) return;
          entry.timer = setTimeout(() => {
            this.pending.delete(id);
            reject(new RpcError(ErrorCode.Timeout, `"${method}" timed out after ${timeoutMs}ms`));
          }, timeoutMs);
        },
      };
      entry.arm();
      const timer = entry.timer;
      this.pending.set(id, entry);
      try {
        this.post(params === undefined ? { jsonrpc: '2.0', id, method } : { jsonrpc: '2.0', id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new RpcError(ErrorCode.InvalidParams, `"${method}" could not be sent: ${describe(error)}`));
      }
    });
  }

  /**
   * Suspend the timeouts of the requests that are waiting for an answer right
   * now, for as long as the other side is known to be waiting on something
   * itself (a person answering a dialog, say). Requests sent later are not
   * affected. The returned function ends the hold: each request still waiting
   * then gets its full timeout again.
   */
  hold(include: (method: string) => boolean = () => true): () => void {
    const held = [...this.pending.values()].filter((entry) => include(entry.method));
    for (const entry of held) {
      entry.holds++;
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (const entry of held) {
        // Answered or failed in the meantime: nothing to restart.
        if (--entry.holds === 0 && !this.closed && [...this.pending.values()].includes(entry)) entry.arm();
      }
    };
  }

  notify(method: string, params?: Json): void {
    if (this.closed) return;
    this.post(params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params });
  }

  close(reason = 'Channel closed'): void {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribe();
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new RpcError(ErrorCode.Closed, reason));
    }
    this.pending.clear();
    this.transport.close();
  }

  private post(message: RpcMessage): void {
    this.transport.send(message);
  }

  private receive(message: unknown): void {
    if (this.closed) return;

    if (isResponse(message)) {
      if (message.id === null) {
        if ('error' in message) this.options.onError?.(RpcError.fromObject(message.error));
        return;
      }
      const entry = this.pending.get(message.id);
      if (!entry) return; // late or unsolicited: ignore
      this.pending.delete(message.id);
      clearTimeout(entry.timer);
      if ('error' in message) entry.reject(RpcError.fromObject(message.error));
      else entry.resolve(message.result);
      return;
    }

    if (isCall(message)) {
      void this.serve(message.method, message.params, 'id' in message ? message.id : undefined);
      return;
    }

    this.safePost({
      jsonrpc: '2.0',
      id: null,
      error: { code: ErrorCode.InvalidRequest, message: 'Not a JSON-RPC 2.0 message' },
    });
  }

  private async serve(method: string, params: Json | undefined, id: RpcId | undefined): Promise<void> {
    const notification = id === undefined;
    try {
      if (!this.options.handler) throw new RpcError(ErrorCode.MethodNotFound, `Unknown method "${method}"`);
      const result = await this.options.handler(method, params, { notification });
      if (!notification) this.safePost({ jsonrpc: '2.0', id, result: result ?? null });
    } catch (error) {
      if (!(error instanceof RpcError)) this.options.onError?.(error);
      if (notification) return;
      const rpcError =
        error instanceof RpcError ? error : new RpcError(ErrorCode.InternalError, 'Internal error');
      this.safePost({ jsonrpc: '2.0', id, error: rpcError.toObject() });
    }
  }

  /** Send a response; a non-cloneable result must not take the channel down. */
  private safePost(message: RpcMessage): void {
    if (this.closed) return;
    try {
      this.post(message);
    } catch (error) {
      this.options.onError?.(error);
      if ('result' in message) {
        this.safePost({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: ErrorCode.InternalError, message: 'Result could not be serialised' },
        });
      }
    }
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
