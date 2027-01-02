import { defineAsk, defineComponent, defineMethod, type AskParamsOf, type AskResult, type AskValueOf, type FromSchema, type Json, type JsonObject, type JsonSchema, type ParamsOf, type PropsOf, type ResultOf, type SduxAction, type SduxChannel } from '../src';

/**
 * Compile-time checks: this file is type-checked with the tests and has
 * nothing to run. Each `ok` compiles only if the two types are identical.
 */
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const ok = <_T extends true>() => undefined;

// ---- FromSchema ------------------------------------------------------------

ok<Equal<FromSchema<{ type: 'string'; minLength: 1 }>, string>>();
ok<Equal<FromSchema<{ type: 'integer' }>, number>>();
ok<Equal<FromSchema<{ type: readonly ['number', 'null'] }>, number | null>>();
ok<Equal<FromSchema<{ enum: readonly ['a', 'b', 3] }>, 'a' | 'b' | 3>>();
ok<Equal<FromSchema<{ const: 'only' }>, 'only'>>();
ok<Equal<FromSchema<{ type: 'array'; items: { type: 'boolean' } }>, boolean[]>>();
ok<Equal<FromSchema<{ type: 'array' }>, Json[]>>();
ok<Equal<FromSchema<{ type: 'object' }>, { [key: string]: Json | undefined }>>();
ok<Equal<FromSchema<{ anyOf: readonly [{ type: 'null' }, { type: 'string' }] }>, string | null>>();
ok<Equal<FromSchema<{ oneOf: readonly [{ const: 1 }, { const: 2 }] }>, 1 | 2>>();
ok<Equal<FromSchema<true>, Json>>();
ok<Equal<FromSchema<false>, never>>();
ok<Equal<FromSchema<{ $ref: '#/$defs/node' }>, Json>>();
ok<Equal<FromSchema<{ minLength: 2 }>, Json>>();
ok<
  Equal<
    FromSchema<{
      type: 'object';
      required: readonly ['id', 'tags'];
      properties: { id: { type: 'string' }; tags: { type: 'array'; items: { type: 'string' } }; owner: { properties: { name: { type: 'string' } } } };
    }>,
    { id: string; tags: string[]; owner?: { name?: string } }
  >
>();

// ---- defineComponent -------------------------------------------------------

const chart = defineComponent({
  type: 'acme.chart',
  props: {
    type: 'object',
    required: ['points', 'onSelect'],
    properties: { points: { type: 'array', items: { type: 'number' } }, kind: { enum: ['line', 'bar'] } },
  },
  events: { onSelect: { type: 'object' }, onHover: true },
  channels: { live: { protocol: 'yjs' } },
  children: 'none',
});
ok<Equal<PropsOf<typeof chart>, { points: number[]; kind?: 'line' | 'bar'; onSelect: SduxAction; onHover?: SduxAction; live?: SduxChannel }>>();

// Nothing but a type: no props at all.
const divider = defineComponent({ type: 'acme.divider', children: 'none' });
ok<Equal<PropsOf<typeof divider>, {}>>();

// Pieces declared `as const` keep their shape; a schema typed loosely does not.
const label = { type: 'string', maxLength: 40 } as const;
const badge = defineComponent({ type: 'acme.badge', props: { type: 'object', required: ['text'], properties: { text: label } } });
ok<Equal<PropsOf<typeof badge>, { text: string }>>();
const loose: JsonSchema = { type: 'object', properties: { text: { type: 'string' } } };
const vague = defineComponent({ type: 'acme.vague', props: loose });
ok<Equal<PropsOf<typeof vague>, JsonObject>>();

// Stating the type by hand still works, and wins.
const stated = defineComponent<{ value: Date }>({ type: 'acme.stated', props: { type: 'object' } });
ok<Equal<PropsOf<typeof stated>, { value: Date }>>();

// ---- defineMethod ----------------------------------------------------------

const total = defineMethod({
  name: 'billing.total',
  params: { type: 'object', required: ['year'], properties: { year: { type: 'integer' }, currency: { enum: ['EUR', 'USD'] } } },
  result: { type: 'object', required: ['total'], properties: { total: { type: 'number' } } },
});
ok<Equal<ParamsOf<typeof total>, { year: number; currency?: 'EUR' | 'USD' }>>();
ok<Equal<ResultOf<typeof total>, { total: number }>>();

const ping = defineMethod({ name: 'billing.ping' });
ok<Equal<ParamsOf<typeof ping>, undefined>>();
ok<Equal<ResultOf<typeof ping>, undefined>>();

const written = defineMethod<{ at: Date }, string>({ name: 'billing.written' });
ok<Equal<ParamsOf<typeof written>, { at: Date }>>();
ok<Equal<ResultOf<typeof written>, string>>();

// A mistake in a definition is still a compile error.
// @ts-expect-error children must be 'any', 'none' or a list of types
defineComponent({ type: 'acme.bad', children: 'some' });
// @ts-expect-error a version is a number
defineMethod({ name: 'billing.bad', version: 'two' });

// ---- defineAsk -------------------------------------------------------------

const pick = defineAsk({
  name: 'pick',
  params: { type: 'object', properties: { multiple: { type: 'boolean' } } },
  result: { type: 'array', items: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } },
});
ok<Equal<AskParamsOf<typeof pick>, { multiple?: boolean }>>();
ok<Equal<AskValueOf<typeof pick>, { id: string }[]>>();
const chosen = {} as AskResult<AskValueOf<typeof pick>>;
if (!chosen.dismissed) ok<Equal<typeof chosen.value, { id: string }[]>>();
// @ts-expect-error there is no value until dismissed has been ruled out
chosen.value.length;
