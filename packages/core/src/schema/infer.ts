import type { Json, JsonObject } from '../protocol/jsonrpc';
import type { SduxAction, SduxChannel } from './node';

/**
 * The TypeScript type of the values a JSON Schema allows, worked out from
 * the schema itself, so a contract is written once and its type cannot
 * drift from what is checked.
 *
 * It reads the keywords that give a value its shape: `type`, `properties`
 * and `required`, `items`, `enum`, `const`, `anyOf` and `oneOf`. Keywords
 * that only narrow a value (`minLength`, `pattern`, `format`…) are checked at
 * run time and do not change the type. Where the shape cannot be read, such
 * as a `$ref` or a schema that is not written out literally, the type is
 * `Json`.
 */
export type FromSchema<S> = S extends true
  ? Json
  : S extends false
    ? never
    : S extends { readonly $ref: string }
      ? Json
      : S extends { readonly const: infer Value }
        ? Value
        : S extends { readonly enum: readonly (infer Value)[] }
          ? Value
          : S extends { readonly anyOf: readonly (infer Member)[] }
            ? Member extends unknown
              ? FromSchema<Member>
              : never
            : S extends { readonly oneOf: readonly (infer Member)[] }
              ? Member extends unknown
                ? FromSchema<Member>
                : never
              : S extends { readonly type: infer Type }
                ? Type extends readonly (infer Each)[]
                  ? Each extends unknown
                    ? OfType<Each, S>
                    : never
                  : OfType<Type, S>
                : S extends { readonly properties: object }
                  ? OfType<'object', S>
                  : Json;

type OfType<Type, S> = Type extends 'string'
  ? string
  : Type extends 'number' | 'integer'
    ? number
    : Type extends 'boolean'
      ? boolean
      : Type extends 'null'
        ? null
        : Type extends 'array'
          ? S extends { readonly items: infer Items }
            ? FromSchema<Items>[]
            : Json[]
          : Type extends 'object'
            ? S extends { readonly properties: infer Properties }
              ? Shape<Properties, Required<S>>
              : { [key: string]: Json | undefined }
            : Json;

/** The names a schema lists in `required`. */
type Required<S> = S extends { readonly required: readonly (infer Name)[] } ? Name : never;

type Shape<Properties, Needed> = Simplify<
  { -readonly [K in keyof Properties as K extends Needed ? K : never]: FromSchema<Properties[K]> } & {
    -readonly [K in keyof Properties as K extends Needed ? never : K]?: FromSchema<Properties[K]>;
  }
>;

/** Flattens an intersection so editors show the properties, not the arithmetic. */
export type Simplify<T> = { [K in keyof T]: T[K] } & {};

/** A schema as it is written in source: any depth of it may be read-only, as `const` type parameters make it. */
export type SchemaLiteral = boolean | { readonly [keyword: string]: unknown };

/** Props that are something other than data: each is optional unless the props schema lists it in `required`. */
type Special<Names, Needed, Value> = { -readonly [K in keyof Names as K extends Needed ? K : never]: Value } & {
  -readonly [K in keyof Names as K extends Needed ? never : K]?: Value;
};

/** A schema whose type has lost its shape (`JsonSchema`, say) allows any props; otherwise what the schema says, if that is an object. */
type DataProps<Props> = [boolean] extends [Props]
  ? JsonObject
  : string extends keyof Props
    ? JsonObject
    : FromSchema<Props> extends infer Data
      ? Data extends object
        ? Data
        : {}
      : {};

/**
 * The props type of a component definition as written: what its `props`
 * schema allows, plus an action for each of its `events` and a channel
 * reference for each of its `channels`.
 */
export type InferProps<D> = Simplify<
  (D extends { readonly props: infer Props } ? DataProps<Props> : {}) &
    (D extends { readonly events: infer Events } ? Special<Events, D extends { readonly props: infer Props } ? Required<Props> : never, SduxAction> : {}) &
    (D extends { readonly channels: infer Channels } ? Special<Channels, D extends { readonly props: infer Props } ? Required<Props> : never, SduxChannel> : {})
>;
