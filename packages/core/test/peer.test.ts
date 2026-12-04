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

  it('suspends the timeout of requests held while they wait, and restarts it on release', async () => {
    const answers = new Map<string, () => void>();
    const { client } = pair({
      handler: (method) => new Promise((resolve) => answers.set(method, () => resolve(method))),
    });
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const held = client.request('a.held');
    const skipped = client.request('a.ping').catch((error: unknown) => error);
    const abandoned = client.request('a.abandoned').catch((error: unknown) => error);
    const release = client.hold((method) => method !== 'a.ping');
    const later = client.request('a.later').catch((error: unknown) => error); // sent after the hold: not covered

    await wait(120);
    expect(await skipped).toMatchObject({ code: ErrorCode.Timeout });
    expect(await later).toMatchObject({ code: ErrorCode.Timeout });
    answers.get('a.held')!();
    expect(await held).toBe('a.held');

    // Released: what is still waiting gets its full timeout again, then fails as usual.
    let failed = false;
    void abandoned.then(() => (failed = true));
    release();
    release();
    await wait(25);
    expect(failed).toBe(false);
    expect(await abandoned).toMatchObject({ code: ErrorCode.Timeout });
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
