import { describe, expect, it } from 'vitest';
import { ErrorCode, isSafeUrl, validateProps, validateTree, type SduxNode } from '../src';

const opts = { extensionId: 'billing' };
const invalid = (tree: unknown, extra = {}) => {
  try {
    validateTree(tree, { ...opts, ...extra });
  } catch (error) {
    return error as { code: number; message: string; data: { path: string } };
  }
  throw new Error('expected validation to fail');
};

describe('validateTree', () => {
  it('accepts a well-formed tree', () => {
    const tree: SduxNode = {
      type: 'sdux.tabs',
      id: 'tabs',
      props: { active: 'a', onSelect: { $action: 'billing.select', params: { x: 1 } } },
      children: [{ type: 'sdux.tab', id: 'a', props: { label: 'A' }, children: [{ type: 'acme.chart' }] }],
    };
    expect(() => validateTree(tree, opts)).not.toThrow();
  });

  it('reports the path of the problem', () => {
    const error = invalid({ type: 'sdux.stack', children: [{ type: 'sdux.text' }, { type: 'Bad Type' }] });
    expect(error.code).toBe(ErrorCode.InvalidTree);
    expect(error.data.path).toBe('$.children[1]');
  });

  it('rejects structural problems', () => {
    expect(invalid('nope').message).toMatch(/object/);
    expect(invalid({ type: 'tabs' }).message).toMatch(/type/);
    expect(invalid({ type: 'sdux.x', extra: 1 }).message).toMatch(/Unexpected node field/);
    expect(invalid({ type: 'sdux.x', children: {} }).message).toMatch(/array/);
    expect(invalid({ type: 'sdux.x', props: [] }).message).toMatch(/props/);
    expect(invalid({ type: 'sdux.x', id: 'a', children: [{ type: 'sdux.y', id: 'a' }] }).message).toMatch(/Duplicate/);
  });

  it('rejects values that are not JSON', () => {
    expect(invalid({ type: 'sdux.x', props: { n: Infinity } }).message).toMatch(/finite/);
    expect(invalid({ type: 'sdux.x', props: { d: new Date() } }).message).toMatch(/plain/);
    expect(invalid({ type: 'sdux.x', props: { f: () => 1 } }).message).toMatch(/function/);
  });

  it('enforces limits', () => {
    let deep: SduxNode = { type: 'sdux.x' };
    for (let i = 0; i < 5; i++) deep = { type: 'sdux.x', children: [deep] };
    expect(invalid(deep, { limits: { maxDepth: 3 } }).message).toMatch(/deeply/);
    const wide = { type: 'sdux.x', children: Array.from({ length: 10 }, () => ({ type: 'sdux.y' })) };
    expect(invalid(wide, { limits: { maxNodes: 5 } }).message).toMatch(/too many/);
    expect(invalid({ type: 'sdux.x', props: { s: 'abcdef' } }, { limits: { maxStringLength: 3 } }).message).toMatch(/long/);
  });

  it('only allows actions in the extension namespace', () => {
    expect(invalid({ type: 'sdux.button', props: { onClick: { $action: 'other.steal' } } }).message).toMatch(/namespace/);
    expect(invalid({ type: 'sdux.button', props: { onClick: { $action: 'nodot' } } }).message).toMatch(/Action/);
    expect(invalid({ type: 'sdux.button', props: { onClick: { $action: 'billing.x', sneaky: 1 } } }).message).toMatch(/Unexpected action/);
    expect(invalid({ type: 'sdux.x', props: { rows: [{ onClick: { $action: 'sdux.render' } }] } }).message).toMatch(/namespace/);
  });

  it('rejects dangerous URLs wherever they appear', () => {
    expect(invalid({ type: 'sdux.link', props: { href: 'javascript:alert(1)' } }).message).toMatch(/URL/);
    expect(invalid({ type: 'sdux.x', props: { items: [{ imageSrc: ' JaVa\tScript:alert(1)' }] } }).message).toMatch(/URL/);
    expect(() => validateTree({ type: 'sdux.link', props: { href: '/invoices/1?x=a:b' } }, opts)).not.toThrow();
  });
});

describe('validateProps / isSafeUrl', () => {
  it('validates update payloads', () => {
    expect(() => validateProps({ label: 'ok' }, opts)).not.toThrow();
    expect(() => validateProps(null, opts)).toThrow();
    expect(() => validateProps({ href: 'data:text/html,x' }, opts)).toThrow();
  });

  it('classifies URLs', () => {
    for (const ok of ['https://a.b', 'http://a.b', 'mailto:a@b.c', '/path', 'path/a:b', '#frag', '?q=1', '//cdn.x/y']) {
      expect(isSafeUrl(ok), ok).toBe(true);
    }
    for (const bad of ['javascript:1', 'JAVASCRIPT:1', '\u0001javascript:1', 'data:text/html,1', 'vbscript:1', 'blob:x', 'file:///etc']) {
      expect(isSafeUrl(bad), bad).toBe(false);
    }
  });
});
