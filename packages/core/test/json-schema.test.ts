import { toJsonSchema } from '@valibot/to-json-schema';
import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { compileSchema, findSchemaProblem, issuesToFieldErrors, validateTree, type JsonSchema } from '../src';

const errors = (schema: JsonSchema, value: unknown, options = {}) =>
  issuesToFieldErrors(compileSchema(schema, options).validate(value));

describe('compileSchema', () => {
  it('checks strings, numbers and enums', () => {
    const schema: JsonSchema = {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 2, maxLength: 5 },
        code: { type: 'string', pattern: '^[A-Z]{3}$' },
        age: { type: 'integer', minimum: 18, maximum: 99 },
        step: { type: 'number', multipleOf: 0.1, exclusiveMinimum: 0 },
        plan: { enum: ['free', 'team'] },
      },
    };
    expect(errors(schema, { name: 'Ada', code: 'ABC', age: 30, step: 0.3, plan: 'team' })).toEqual({});
    expect(errors(schema, { name: 'A', code: 'abc', age: 17.5, step: 0, plan: 'x' })).toEqual({
      name: 'Must be at least 2 characters',
      code: 'Is not in the expected format',
      age: 'Must be an integer',
      step: 'Must be greater than 0',
      plan: 'Must be one of the allowed values',
    });
    expect(errors(schema, { name: 'Adaaaaaa', age: 120, step: 0.25 })).toMatchObject({
      name: 'Must be at most 5 characters',
      age: 'Must be at most 99',
      step: 'Must be a multiple of 0.1',
    });
  });

  it('reports required on the missing property, including nested and dependent ones', () => {
    const schema: JsonSchema = {
      type: 'object',
      required: ['name', 'address'],
      properties: { address: { type: 'object', required: ['city'] } },
      dependentRequired: { card: ['cvc'] },
    };
    expect(errors(schema, { address: {}, card: '4242' })).toEqual({
      name: 'This field is required',
      'address.city': 'This field is required',
      cvc: 'This field is required',
    });
  });

  it('supports formats, custom formats and ignores unknown ones', () => {
    const schema: JsonSchema = {
      properties: {
        email: { type: 'string', format: 'email' },
        day: { type: 'string', format: 'date' },
        sku: { type: 'string', format: 'acme-sku' },
        other: { type: 'string', format: 'never-heard-of-it' },
      },
    };
    const formats = { 'acme-sku': (value: string) => value.startsWith('SKU-') };
    expect(errors(schema, { email: 'a@b.co', day: '2026-12-03', sku: 'SKU-1', other: 'x' }, { formats })).toEqual({});
    expect(errors(schema, { email: 'nope', day: '2026-13-40', sku: '1', other: 'x' }, { formats })).toEqual({
      email: 'Must be a valid email address',
      day: 'Must be a valid date',
      sku: 'Must be a valid acme-sku',
    });
    expect(errors(schema, { sku: '1' })).toEqual({});
  });

  it('handles arrays and combinators', () => {
    const schema: JsonSchema = {
      properties: {
        tags: { type: 'array', minItems: 1, maxItems: 2, uniqueItems: true, items: { type: 'string', minLength: 2 } },
        contact: { anyOf: [{ type: 'string', format: 'email' }, { type: 'string', pattern: '^\\+\\d+$' }] },
        role: { not: { const: 'root' } },
        size: { oneOf: [{ const: 's' }, { const: 'l' }] },
        both: { allOf: [{ minLength: 2 }, { maxLength: 3 }] },
      },
    };
    expect(errors(schema, { tags: ['ab'], contact: '+4712', role: 'user', size: 's', both: 'abc' })).toEqual({});
    expect(errors(schema, { tags: ['ab', 'ab', 'c'], contact: 'x', role: 'root', size: 'm', both: 'abcd' })).toEqual({
      tags: 'Must have at most 2 items',
      'tags.2': 'Must be at least 2 characters',
      contact: 'Must be a valid email address',
      role: 'Is not allowed',
      size: 'Does not match any allowed option',
      both: 'Must be at most 3 characters',
    });
    expect(errors(schema, { tags: [] })).toEqual({ tags: 'Choose at least one' });
  });

  it('applies if/then/else for conditional rules', () => {
    const schema: JsonSchema = {
      type: 'object',
      if: { properties: { plan: { const: 'team' } }, required: ['plan'] },
      then: { required: ['seats'], properties: { seats: { minimum: 2 } } },
      else: { properties: { seats: { maximum: 1 } } },
    };
    expect(errors(schema, { plan: 'team' })).toEqual({ seats: 'This field is required' });
    expect(errors(schema, { plan: 'team', seats: 1 })).toEqual({ seats: 'Must be at least 2' });
    expect(errors(schema, { plan: 'free', seats: 5 })).toEqual({ seats: 'Must be at most 1' });
    expect(errors(schema, { plan: 'free' })).toEqual({});
  });

  it('resolves local $defs, survives reference cycles and ignores unknown keywords', () => {
    const schema: JsonSchema = {
      $defs: { name: { type: 'string', minLength: 2 }, loop: { $ref: '#/$defs/loop' } },
      properties: { first: { $ref: '#/$defs/name' }, weird: { $ref: '#/$defs/loop' }, x: { futureKeyword: 123 } },
    };
    expect(errors(schema, { first: 'A', x: 1 })).toEqual({ first: 'Must be at least 2 characters' });
    expect(errors(schema, { weird: 1 })).toEqual({ weird: 'Schema is nested too deeply' });
    expect(compileSchema({ properties: 'garbage', required: 7, enum: null } as never).matches({ a: 1 })).toBe(true);
    expect(compileSchema(true).matches(1)).toBe(true);
    expect(compileSchema(false).matches(1)).toBe(false);
  });

  it('lets the schema or the portal choose messages', () => {
    const schema: JsonSchema = {
      required: ['name', 'email'],
      properties: {
        name: { type: 'string', minLength: 3, errorMessage: { minLength: 'Too short for a name', required: 'Tell us your name' } },
        email: { type: 'string', format: 'email', errorMessage: 'Enter a work email' },
        age: { type: 'number', minimum: 18 },
      },
    };
    const localize = (issue: { keyword: string; limit?: unknown }) =>
      issue.keyword === 'minimum' ? `Mindestens ${String(issue.limit)}` : undefined;
    expect(errors(schema, { name: 'Al', email: 'x', age: 3 }, { localize })).toEqual({
      name: 'Too short for a name',
      email: 'Enter a work email',
      age: 'Mindestens 18',
    });
    expect(errors(schema, { email: 'a@b.co' })).toEqual({ name: 'Tell us your name' });
  });

  it('bounds pattern evaluation and can switch it off', () => {
    const schema: JsonSchema = { type: 'string', pattern: '^a+$' };
    expect(compileSchema(schema).matches('a'.repeat(10_001))).toBe(false);
    expect(compileSchema(schema, { patterns: false }).matches('bbb')).toBe(true);
  });

  it('is a Standard Schema', () => {
    const standard = compileSchema({ type: 'object', required: ['a'] })['~standard'];
    expect(standard.version).toBe(1);
    expect(standard.validate({ a: 1 })).toEqual({ value: { a: 1 } });
    expect(standard.validate({})).toEqual({ issues: [{ message: 'This field is required', path: ['a'] }] });
  });
});

describe('schemas exported by other libraries', () => {
  const good = { name: 'Ada', email: 'ada@example.com', plan: 'team', seats: 3 };
  const bad = { name: '', email: 'nope', plan: 'gold', seats: 0 };

  it('evaluates Zod output the way Zod does', () => {
    const Schema = z.object({
      name: z.string().min(1),
      email: z.email(),
      plan: z.enum(['free', 'team']),
      seats: z.number().int().min(1).optional(),
      address: z.object({ city: z.string().min(2) }).optional(),
    });
    const compiled = compileSchema(z.toJSONSchema(Schema) as JsonSchema);
    expect(compiled.validate(good)).toEqual([]);
    const ours = issuesToFieldErrors(compiled.validate({ ...bad, address: {} }));
    const theirs = issuesToFieldErrors(Schema.safeParse({ ...bad, address: {} }).error!.issues);
    expect(Object.keys(ours).sort()).toEqual(Object.keys(theirs).sort());
    expect(Object.keys(ours).sort()).toEqual(['address.city', 'email', 'name', 'plan', 'seats']);
  });

  it('evaluates Valibot output the way Valibot does', () => {
    const Schema = v.object({
      name: v.pipe(v.string(), v.minLength(1)),
      email: v.pipe(v.string(), v.email()),
      plan: v.picklist(['free', 'team']),
      seats: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
    });
    const compiled = compileSchema(toJsonSchema(Schema) as JsonSchema);
    expect(compiled.validate(good)).toEqual([]);
    const ours = issuesToFieldErrors(compiled.validate(bad));
    const theirs = issuesToFieldErrors(v.safeParse(Schema, bad).issues!);
    expect(Object.keys(ours).sort()).toEqual(Object.keys(theirs).sort());
  });
});

describe('schemas in a tree', () => {
  const tree = (props: Record<string, unknown>) => ({ type: 'sdux.form', props });
  const opts = { extensionId: 'x' };

  it('accepts sound schemas and rejects unsafe ones before they reach the portal', () => {
    expect(() => validateTree(tree({ schema: { properties: { a: { pattern: '^a$' } } }, visibleWhen: true }), opts)).not.toThrow();
    expect(() => validateTree(tree({ schema: 'nope' }), opts)).toThrow(/must be an object/);
    expect(() => validateTree(tree({ schema: { pattern: '(' } }), opts)).toThrow(/not a valid pattern/);
    expect(() => validateTree(tree({ enabledWhen: { pattern: 'a'.repeat(1_001) } }), opts)).toThrow(/too long/);
    expect(() => validateTree(tree({ visibleWhen: { $ref: 'https://evil.example/schema.json' } }), opts)).toThrow(/local/);
    expect(findSchemaProblem({ anyOf: [{ properties: { a: { $ref: '#/$defs/a' } } }] })).toBeUndefined();
  });
});
