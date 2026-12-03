import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, RpcError, RpcPeer, createMemoryTransportPair } from '../src';

function pair(handler?: ConstructorParameters<typeof RpcPeer>[1]) {
  const [a, b] = createMemoryTransportPair();
  return { client: new RpcPeer(a, { timeoutMs: 50 }), server: new RpcPeer(b, handler), raw: a };
}

describe('RpcPeer', () => {
  it('correlates concurrent requests with their responses', async () => {
    const { client } = pair({
      handler: async (method, params) => {
        if (method === 'math.slow') await new Promise((r) => setTimeout(r, 10));
        return { method, params: params ?? null };
      },
    });
    const [slow, fast] = await Promise.all([client.request('math.slow', 1), client.request('math.fast', 2)]);
    expect(slow).toEqual({ method: 'math.slow', params: 1 });
    expect(fast).toEqual({ method: 'math.fast', params: 2 });
  });

  it('propagates RpcError codes and hides other errors', async () => {
    const onError = vi.fn();
    const { client } = pair({
      onError,
      handler: (method) => {
        if (method === 'a.forbidden') throw new RpcError(ErrorCode.Forbidden, 'no', { why: 'test' });
        throw new Error('secret detail');
      },
    });
    await expect(client.request('a.forbidden')).rejects.toMatchObject({ code: ErrorCode.Forbidden, data: { why: 'test' } });
    await expect(client.request('a.boom')).rejects.toMatchObject({ code: ErrorCode.InternalError, message: 'Internal error' });
    expect(onError).toHaveBeenCalledOnce();
  });

  it('answers unknown methods when no handler is set', async () => {
    const { client } = pair();
    await expect(client.request('x.y')).rejects.toMatchObject({ code: ErrorCode.MethodNotFound });
  });

  it('delivers notifications without replying', async () => {
    const seen: unknown[] = [];
    const { client } = pair({ handler: (method, params, info) => void seen.push([method, params, info.notification]) });
    client.notify('log.line', { text: 'hi' });
    await new Promise((r) => setTimeout(r, 5));
    expect(seen).toEqual([['log.line', { text: 'hi' }, true]]);
  });

  it('times out and rejects pending requests on close', async () => {
    const { client } = pair({ handler: () => new Promise(() => {}) });
    await expect(client.request('never.returns')).rejects.toMatchObject({ code: ErrorCode.Timeout });
    const pending = client.request('never.returns', undefined, { timeoutMs: 5_000 });
    client.close();
    await expect(pending).rejects.toMatchObject({ code: ErrorCode.Closed });
    await expect(client.request('after.close')).rejects.toMatchObject({ code: ErrorCode.Closed });
  });

  it('rejects malformed messages and non-cloneable params', async () => {
    const [a, b] = createMemoryTransportPair();
    const replies: unknown[] = [];
    a.onMessage((m) => replies.push(m));
    new RpcPeer(b);
    a.send({ hello: 'world' });
    await new Promise((r) => setTimeout(r, 5));
    expect(replies).toMatchObject([{ id: null, error: { code: ErrorCode.InvalidRequest } }]);

    const { client } = pair();
    await expect(client.request('x.y', { fn: (() => {}) as never })).rejects.toMatchObject({ code: ErrorCode.InvalidParams });
  });
});
