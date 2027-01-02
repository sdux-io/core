import { ErrorCode, RpcError } from '../protocol/errors';
import type { Json } from '../protocol/jsonrpc';
import type { FromSchema, SchemaLiteral } from './infer';
import { type CompileOptions, compileSchema, findSchemaProblem, type CompiledSchema, type JsonSchema, type SchemaIssue } from './json-schema';

/**
 * The contract for one method: what a caller may send and what comes back.
 * It covers methods a portal offers with `host.expose` and methods an
 * extension offers to the portal and to other extensions with `ext.expose`.
 *
 * Like a component definition it is plain data, so it can be published in a
 * package that the provider and its callers both import.
 */
export interface MethodDefinition<Params = Json | undefined, Result = Json | undefined> {
  /** The full method name, `<namespace>.<method>`: e.g. `portal.getUser`, or `billing.total` for extension `billing`. */
  readonly name: string;
  /**
   * The version of this contract, a positive whole number. Default 1. Raise
   * it when you add something callers may want to test for; a provider that
   * offers version N is taken to offer every earlier version too.
   */
  readonly version?: number;
  readonly description?: string;
  /** JSON Schema for the params. Without one the method takes no params, and a call that sends any is refused. */
  readonly params?: JsonSchema;
  /** JSON Schema for the result. Without one the method returns nothing, and whatever the provider returns is dropped. */
  readonly result?: JsonSchema;
  /** Carry the TypeScript types. Never set. */
  readonly __params?: Params;
  readonly __result?: Result;
}

/** A definition of any method, for lists that mix them. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyMethodDefinition = MethodDefinition<any, any>;

export type ParamsOf<D> = D extends MethodDefinition<infer Params, any> ? Params : never;
export type ResultOf<D> = D extends MethodDefinition<any, infer Result> ? Result : never;

/** The arguments after the definition: params are left out when the method takes none, and optional when they may be undefined. */
export type ParamsArgs<Params> = [Params] extends [undefined] ? [] : undefined extends Params ? [params?: Params] : [params: Params];

const NAME_PATTERN = /^[a-z][a-z0-9-]*\.[A-Za-z][A-Za-z0-9_.-]*$/;

/** A definition as written in source, for its types to be read from. */
export type MethodDefinitionLiteral = Omit<MethodDefinition, 'params' | 'result' | '__params' | '__result'> & {
  readonly params?: SchemaLiteral;
  readonly result?: SchemaLiteral;
};

/**
 * Declare a method contract. The schemas are what is checked at run time,
 * and the types authors on both sides see are read from them:
 *
 *     export const total = defineMethod({
 *       name: 'billing.total',
 *       params: { type: 'object', required: ['year'], properties: { year: { type: 'integer' } } },
 *       result: { type: 'object', required: ['total'], properties: { total: { type: 'number' } } },
 *     });
 *     // ext.call(total, { year: 2026 }) resolves to { total: number }
 *
 * To state the types yourself, give them as type arguments:
 * `defineMethod<{ year: number }, { total: number }>({ … })`.
 *
 * Throws if the definition itself is malformed.
 */
export function defineMethod<const D extends MethodDefinitionLiteral>(
  definition: D,
): MethodDefinition<D extends { readonly params: infer P } ? FromSchema<P> : undefined, D extends { readonly result: infer R } ? FromSchema<R> : undefined>;
export function defineMethod<Params = undefined, Result = undefined>(
  definition: Omit<MethodDefinition<Params, Result>, '__params' | '__result'>,
): MethodDefinition<Params, Result>;
export function defineMethod(definition: Omit<AnyMethodDefinition, '__params' | '__result'>): AnyMethodDefinition {
  const { name } = definition;
  const bad = (message: string): never => {
    throw new Error(`Method definition "${String(name)}": ${message}`);
  };
  if (typeof name !== 'string' || !NAME_PATTERN.test(name)) bad('name must look like "namespace.method"');
  checkContractParts(definition, bad);
  return definition as AnyMethodDefinition;
}

/** What the contracts for methods and for asks have in common. */
export interface ContractParts {
  readonly name: string;
  readonly version?: number;
  readonly params?: JsonSchema;
  readonly result?: JsonSchema;
}

/** Call `bad` with the first thing wrong with a contract's version or schemas. */
export function checkContractParts({ version, params, result }: ContractParts, bad: (message: string) => never): void {
  if (version !== undefined && (!Number.isInteger(version) || version < 1)) bad('version must be a positive whole number');
  for (const [which, schema] of [['params', params], ['result', result]] as const) {
    if (schema === undefined) continue;
    const problem = findSchemaProblem(schema);
    if (problem) bad(`${which} schema: ${problem}`);
  }
}

function describe(what: string, issue: SchemaIssue): string {
  const where = issue.path.length === 0 ? what : `${what} "${issue.path.join('.')}"`;
  if (issue.keyword === 'required') return `${where} is required`;
  return `${where} ${issue.message.charAt(0).toLowerCase()}${issue.message.slice(1)}`;
}

/** A contract made ready to check what crosses against. */
export interface Contract {
  /** Throws RpcError(InvalidParams) naming the first problem. */
  checkParams(params: unknown): void;
  /**
   * Returns the result to hand to the caller, or throws
   * RpcError(InvalidResult). The error says only that the contract was
   * broken; the detail is in its `cause`, for the portal's own logs.
   */
  checkResult(result: unknown): Json;
}

/** A definition made ready to check calls against. */
export interface MethodContract extends Contract {
  readonly definition: AnyMethodDefinition;
}

export function compileMethod(definition: AnyMethodDefinition): MethodContract {
  // Run the checks again: the definition may not have come through `defineMethod`.
  defineMethod(definition);
  return { definition, ...compileContract(definition) };
}

export function compileContract(definition: ContractParts, options?: CompileOptions): Contract {
  const { name } = definition;
  const params: CompiledSchema | undefined = definition.params === undefined ? undefined : compileSchema(definition.params, options);
  const result: CompiledSchema | undefined = definition.result === undefined ? undefined : compileSchema(definition.result, options);
  return {
    checkParams(value) {
      if (!params) {
        if (value !== undefined && value !== null) throw new RpcError(ErrorCode.InvalidParams, `"${name}" takes no params`);
        return;
      }
      const issue = params.validate(value === undefined ? null : value)[0];
      if (issue) throw new RpcError(ErrorCode.InvalidParams, `"${name}": ${describe('params', issue)}`, { path: issue.path });
    },
    checkResult(value) {
      if (!result) return null;
      const issue = result.validate(value === undefined ? null : value)[0];
      if (issue) {
        const error = new RpcError(ErrorCode.InvalidResult, `"${name}" returned a result that does not match its contract`);
        (error as Error).cause = describe('result', issue);
        throw error;
      }
      return (value ?? null) as Json;
    },
  };
}
