import type { Json, JsonObject } from '../protocol/jsonrpc';

/**
 * A JSON Schema (2020-12 subset), as produced by `z.toJSONSchema()`,
 * `@valibot/to-json-schema` or written by hand. It is the only form in which
 * validation rules cross the extension boundary.
 *
 * Supported: type, enum, const, minLength, maxLength, pattern, format,
 * minimum, maximum, exclusiveMinimum, exclusiveMaximum, multipleOf, required,
 * properties, additionalProperties, dependentRequired, items, minItems,
 * maxItems, uniqueItems, allOf, anyOf, oneOf, not, if/then/else, local `$ref`
 * into `$defs`, and `errorMessage`. Anything else is ignored, so an unknown
 * keyword makes the portal check less, never fail.
 */
export type JsonSchema = boolean | JsonObject;

export type SchemaPath = (string | number)[];

export interface SchemaIssue {
  /** Location of the offending value. For a missing property this is the property itself. */
  path: SchemaPath;
  /** The keyword that failed, e.g. `minLength`. */
  keyword: string;
  message: string;
  /** The keyword's value, e.g. `3` for `minLength: 3`. */
  limit?: Json;
}

export interface CompileOptions {
  /** Extra `format` checks, by name. Unknown formats always pass. */
  formats?: Record<string, (value: string) => boolean>;
  /** Replace a default message, e.g. to localise. Not consulted when the schema supplies `errorMessage`. */
  localize?: (issue: SchemaIssue) => string | undefined;
  /** Set to false to skip `pattern`, if running extension-supplied regular expressions is unacceptable. */
  patterns?: boolean;
}

export interface CompiledSchema {
  validate(value: unknown): SchemaIssue[];
  matches(value: unknown): boolean;
  /** Standard Schema v1, so form libraries that accept Zod or Valibot schemas accept this too. */
  readonly '~standard': {
    readonly version: 1;
    readonly vendor: 'sdux';
    readonly validate: (
      value: unknown,
    ) => { value: unknown } | { issues: { message: string; path: SchemaPath }[] };
  };
}

export const MAX_PATTERN_LENGTH = 1_000;
/** Strings longer than this fail `pattern` outright rather than being matched. */
export const MAX_PATTERN_INPUT = 10_000;
const MAX_EVAL_DEPTH = 64;

export const BUILTIN_FORMATS: Record<string, (value: string) => boolean> = {
  email: (v) => v.length <= 254 && /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(v),
  uri: (v) => /^[a-zA-Z][a-zA-Z0-9+.-]*:\S+$/.test(v),
  url: (v) => /^[a-zA-Z][a-zA-Z0-9+.-]*:\S+$/.test(v),
  uuid: (v) => /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(v),
  date: (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)),
  time: (v) => /^\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/.test(v),
  'date-time': (v) => /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}/.test(v) && !Number.isNaN(Date.parse(v)),
};

const FORMAT_LABELS: Record<string, string> = {
  email: 'email address',
  uri: 'URL',
  url: 'URL',
  uuid: 'UUID',
  date: 'date',
  time: 'time',
  'date-time': 'date and time',
};

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function matchesType(type: string, value: unknown): boolean {
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value);
  return typeOf(value) === type;
}

export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, i) => jsonEqual(item, b[i]));
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a).filter((key) => a[key] !== undefined);
    return (
      keys.length === Object.keys(b).filter((key) => b[key] !== undefined).length &&
      keys.every((key) => jsonEqual(a[key], b[key]))
    );
  }
  return false;
}

const regexCache = new Map<string, RegExp | null>();
function regex(pattern: string): RegExp | null {
  let compiled = regexCache.get(pattern);
  if (compiled === undefined) {
    try {
      compiled = new RegExp(pattern, 'u');
    } catch {
      try {
        compiled = new RegExp(pattern);
      } catch {
        compiled = null;
      }
    }
    if (regexCache.size > 500) regexCache.clear();
    regexCache.set(pattern, compiled);
  }
  return compiled;
}

/**
 * Check that an untrusted schema is safe to evaluate. Returns a description of
 * the first problem, or undefined. Size and depth are the caller's concern.
 */
export function findSchemaProblem(schema: unknown): string | undefined {
  if (typeof schema === 'boolean') return undefined;
  if (!isObject(schema)) return 'A schema must be an object or a boolean';
  const pending: unknown[] = [schema];
  while (pending.length > 0) {
    const current = pending.pop();
    if (Array.isArray(current)) pending.push(...current);
    if (!isObject(current)) continue;
    if (typeof current.pattern === 'string') {
      if (current.pattern.length > MAX_PATTERN_LENGTH) return 'A pattern is too long';
      if (!regex(current.pattern)) return `"${current.pattern}" is not a valid pattern`;
    }
    if ('$ref' in current && (typeof current.$ref !== 'string' || !/^#(\/\$defs\/[^/]+)?$/.test(current.$ref))) {
      return 'Only local "#/$defs/<name>" references are supported';
    }
    pending.push(...Object.values(current));
  }
  return undefined;
}

interface Env {
  root: JsonSchema;
  formats: Record<string, (value: string) => boolean>;
  patterns: boolean;
}

function customMessage(schema: JsonObject | undefined, keyword: string): string | undefined {
  const custom = schema?.errorMessage;
  if (typeof custom === 'string') return custom;
  if (isObject(custom) && typeof custom[keyword] === 'string') return custom[keyword];
  return undefined;
}

function evaluate(schema: unknown, value: unknown, path: SchemaPath, env: Env, depth: number): SchemaIssue[] {
  if (schema === false) return [{ path, keyword: 'false', message: 'Is not allowed' }];
  if (!isObject(schema)) return [];
  if (depth > MAX_EVAL_DEPTH) return [{ path, keyword: '$ref', message: 'Schema is nested too deeply' }];

  const issues: SchemaIssue[] = [];
  const fail = (keyword: string, message: string, limit?: Json, at: SchemaPath = path, owner: JsonObject = schema) => {
    const custom = customMessage(owner, keyword) ?? (owner === schema ? undefined : customMessage(schema, keyword));
    issues.push({ path: at, keyword, message: custom ?? message, ...(limit === undefined ? {} : { limit }), ...(custom ? { custom: true } : {}) } as SchemaIssue);
  };
  const sub = (child: unknown, childValue: unknown = value, at: SchemaPath = path) =>
    evaluate(child, childValue, at, env, depth + 1);

  if (typeof schema.$ref === 'string') {
    const name = /^#\/\$defs\/(.+)$/.exec(schema.$ref)?.[1];
    const defs = isObject(env.root) && isObject(env.root.$defs) ? env.root.$defs : undefined;
    const target = schema.$ref === '#' ? env.root : name !== undefined ? defs?.[name] : undefined;
    if (target !== undefined) issues.push(...sub(target));
  }

  const types = typeof schema.type === 'string' ? [schema.type] : Array.isArray(schema.type) ? schema.type : undefined;
  if (types && !types.some((type) => typeof type === 'string' && matchesType(type, value))) {
    const wanted = String(types[0]);
    fail('type', `Must be ${/^[aeiou]/.test(wanted) ? 'an' : 'a'} ${wanted}`, schema.type);
    return issues; // further keywords would only add noise
  }

  if (Array.isArray(schema.enum) && !schema.enum.some((option) => jsonEqual(option, value))) {
    fail('enum', 'Must be one of the allowed values', schema.enum);
  }
  if ('const' in schema && schema.const !== undefined && !jsonEqual(schema.const, value)) {
    fail('const', 'Does not have the expected value', schema.const);
  }

  if (typeof value === 'string') {
    const length = [...value].length;
    if (typeof schema.minLength === 'number' && length < schema.minLength) {
      fail('minLength', schema.minLength === 1 ? 'This field is required' : `Must be at least ${schema.minLength} characters`, schema.minLength);
    }
    if (typeof schema.maxLength === 'number' && length > schema.maxLength) {
      fail('maxLength', `Must be at most ${schema.maxLength} characters`, schema.maxLength);
    }
    // `format` first: when both fail, its message is the one worth showing.
    let formatFailed = false;
    if (typeof schema.format === 'string') {
      const check = env.formats[schema.format];
      if (check && !check(value)) {
        formatFailed = true;
        fail('format', `Must be a valid ${FORMAT_LABELS[schema.format] ?? schema.format}`, schema.format);
      }
    }
    if (!formatFailed && env.patterns && typeof schema.pattern === 'string' && schema.pattern.length <= MAX_PATTERN_LENGTH) {
      const compiled = regex(schema.pattern);
      if (compiled && (value.length > MAX_PATTERN_INPUT || !compiled.test(value))) {
        fail('pattern', 'Is not in the expected format', schema.pattern);
      }
    }
  }

  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) fail('minimum', `Must be at least ${schema.minimum}`, schema.minimum);
    if (typeof schema.maximum === 'number' && value > schema.maximum) fail('maximum', `Must be at most ${schema.maximum}`, schema.maximum);
    if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum) {
      fail('exclusiveMinimum', `Must be greater than ${schema.exclusiveMinimum}`, schema.exclusiveMinimum);
    }
    if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum) {
      fail('exclusiveMaximum', `Must be less than ${schema.exclusiveMaximum}`, schema.exclusiveMaximum);
    }
    if (typeof schema.multipleOf === 'number' && schema.multipleOf > 0) {
      const ratio = value / schema.multipleOf;
      if (Math.abs(ratio - Math.round(ratio)) > 1e-9) fail('multipleOf', `Must be a multiple of ${schema.multipleOf}`, schema.multipleOf);
    }
  }

  if (isObject(value)) {
    const properties = isObject(schema.properties) ? schema.properties : {};
    const has = (key: string) => value[key] !== undefined;
    const requireKey = (key: unknown) => {
      if (typeof key !== 'string' || has(key)) return;
      const child = properties[key];
      fail('required', 'This field is required', undefined, [...path, key], isObject(child) ? child : schema);
    };
    if (Array.isArray(schema.required)) schema.required.forEach(requireKey);
    if (isObject(schema.dependentRequired)) {
      for (const [trigger, needed] of Object.entries(schema.dependentRequired)) {
        if (has(trigger) && Array.isArray(needed)) needed.forEach(requireKey);
      }
    }
    for (const [key, child] of Object.entries(properties)) {
      if (has(key)) issues.push(...sub(child, value[key], [...path, key]));
    }
    const extra = schema.additionalProperties;
    if (extra === false || isObject(extra)) {
      for (const key of Object.keys(value)) {
        if (!has(key) || key in properties) continue;
        if (extra === false) fail('additionalProperties', 'Unknown field', undefined, [...path, key]);
        else issues.push(...sub(extra, value[key], [...path, key]));
      }
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      fail('minItems', schema.minItems === 1 ? 'Choose at least one' : `Must have at least ${schema.minItems} items`, schema.minItems);
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      fail('maxItems', `Must have at most ${schema.maxItems} items`, schema.maxItems);
    }
    if (schema.uniqueItems === true && value.some((item, i) => value.slice(0, i).some((other) => jsonEqual(item, other)))) {
      fail('uniqueItems', 'Must not contain duplicates');
    }
    if (isObject(schema.items) || schema.items === false) {
      value.forEach((item, index) => issues.push(...sub(schema.items, item, [...path, index])));
    }
  }

  if (Array.isArray(schema.allOf)) for (const part of schema.allOf) issues.push(...sub(part));
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    const attempts = schema.anyOf.map((option) => sub(option));
    if (!attempts.some((attempt) => attempt.length === 0)) {
      const custom = customMessage(schema, 'anyOf');
      // With no better message, the errors of the closest option are the most useful.
      if (custom) fail('anyOf', custom);
      else issues.push(...attempts.reduce((best, attempt) => (attempt.length < best.length ? attempt : best)));
    }
  }
  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    const matched = schema.oneOf.filter((option) => sub(option).length === 0).length;
    if (matched !== 1) fail('oneOf', matched === 0 ? 'Does not match any allowed option' : 'Matches more than one option');
  }
  if ('not' in schema && schema.not !== undefined && sub(schema.not).length === 0) fail('not', 'Is not allowed');
  if ('if' in schema && schema.if !== undefined) {
    const branch = sub(schema.if).length === 0 ? schema.then : schema.else;
    if (branch !== undefined) issues.push(...sub(branch));
  }

  return issues;
}

/** Prepare a schema for repeated validation. Never throws on a malformed schema; bad keywords are ignored. */
export function compileSchema(schema: JsonSchema, options: CompileOptions = {}): CompiledSchema {
  const env: Env = {
    root: schema,
    formats: { ...BUILTIN_FORMATS, ...options.formats },
    patterns: options.patterns !== false,
  };
  const validate = (value: unknown): SchemaIssue[] =>
    evaluate(schema, value, [], env, 0).map((raw) => {
      const { custom, ...issue } = raw as SchemaIssue & { custom?: boolean };
      const localized = custom ? undefined : options.localize?.(issue);
      return localized === undefined ? issue : { ...issue, message: localized };
    });
  return {
    validate,
    matches: (value) => evaluate(schema, value, [], env, 0).length === 0,
    '~standard': {
      version: 1,
      vendor: 'sdux',
      validate: (value) => {
        const issues = validate(value);
        return issues.length === 0 ? { value } : { issues: issues.map(({ message, path }) => ({ message, path })) };
      },
    },
  };
}

/**
 * Turn validation issues into `{ "field.path": "message" }`, the shape a form's
 * `onSubmit` handler returns. Accepts this module's issues and those of any
 * Standard Schema library (Zod's `error.issues`, Valibot's `issues`).
 */
export function issuesToFieldErrors(
  issues: readonly { message: string; path?: readonly unknown[] | undefined }[],
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const issue of issues) {
    const name = (issue.path ?? [])
      .map((segment) => (typeof segment === 'object' && segment !== null ? (segment as { key: unknown }).key : segment))
      .join('.');
    errors[name] ??= issue.message;
  }
  return errors;
}

/**
 * Accept the output of a schema library (`z.toJSONSchema(...)`,
 * `toJsonSchema(...)`) as a wire schema. Throws straight away, in the
 * extension, if it uses something the portal would refuse.
 */
export function asJsonSchema(schema: unknown): JsonSchema {
  const problem = findSchemaProblem(schema);
  if (problem) throw new Error(`Unsupported JSON Schema: ${problem}`);
  return schema as JsonSchema;
}
