import { ASK_NAME_PATTERN } from '../protocol/ask';
import type { Json } from '../protocol/jsonrpc';
import type { FromSchema, SchemaLiteral } from './infer';
import type { CompileOptions, JsonSchema } from './json-schema';
import { checkContractParts, compileContract, type Contract } from './method';

/**
 * The contract for one ask: what the asker may send, and what it gets when
 * the user answers. Plain data, like a method contract, so it can be
 * published in a package that whoever answers and whoever asks both import.
 */
export interface AskDefinition<Params = Json | undefined, Value = Json> {
  /** What is asked for, e.g. `lookupIdentities`. It does not say who answers. */
  readonly name: string;
  /**
   * The version of this contract, a positive whole number. Default 1. Raise
   * it when you add something askers may want to test for; whoever answers
   * version N is taken to answer every earlier version too.
   */
  readonly version?: number;
  readonly description?: string;
  /** JSON Schema for the params. Without one the ask takes none, and one that sends any is refused. */
  readonly params?: JsonSchema;
  /**
   * JSON Schema for the value the user's answer gives. Properties it does not
   * mention are let through unless it says `additionalProperties: false`, so
   * say that wherever the answer comes from something private.
   */
  readonly result: JsonSchema;
  /** Carry the TypeScript types. Never set. */
  readonly __params?: Params;
  readonly __value?: Value;
}

/** A definition of any ask, for lists that mix them. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyAskDefinition = AskDefinition<any, any>;

export type AskParamsOf<D> = D extends AskDefinition<infer Params, any> ? Params : never;
export type AskValueOf<D> = D extends AskDefinition<any, infer Value> ? Value : never;

/** A definition as written in source, for its types to be read from. */
export type AskDefinitionLiteral = Omit<AskDefinition, 'params' | 'result' | '__params' | '__value'> & {
  readonly params?: SchemaLiteral;
  readonly result: SchemaLiteral;
};

/**
 * Declare an ask. As with `defineMethod`, the schemas are what is checked at
 * run time and the types on both sides are read from them:
 *
 *     export const pickColour = defineAsk({
 *       name: 'pickColour',
 *       params: { type: 'object', properties: { current: { type: 'string' } } },
 *       result: { type: 'string' },
 *     });
 *     // ext.portal.ask(pickColour, { current: 'red' }) resolves to { dismissed, value?: string }
 *
 * To state the types yourself, give them as type arguments. Throws if the
 * definition itself is malformed.
 */
export function defineAsk<const D extends AskDefinitionLiteral>(
  definition: D,
): AskDefinition<D extends { readonly params: infer P } ? FromSchema<P> : undefined, FromSchema<D['result']>>;
export function defineAsk<Params = undefined, Value = Json>(
  definition: Omit<AskDefinition<Params, Value>, '__params' | '__value'>,
): AskDefinition<Params, Value>;
export function defineAsk(definition: Omit<AnyAskDefinition, '__params' | '__value'>): AnyAskDefinition {
  const bad = (message: string): never => {
    throw new Error(`Ask definition "${String(definition.name)}": ${message}`);
  };
  if (typeof definition.name !== 'string' || !ASK_NAME_PATTERN.test(definition.name)) bad('name must be words joined by dots, such as "lookupIdentities"');
  if (definition.result === undefined) bad('result is required: say what an answer looks like');
  checkContractParts(definition, bad);
  return definition as AnyAskDefinition;
}

/** An ask made ready to check params and answers against. */
export function compileAsk(definition: AnyAskDefinition, options?: CompileOptions): Contract {
  // Run the checks again: the definition may not have come through `defineAsk`.
  defineAsk(definition);
  return compileContract(definition, options);
}
