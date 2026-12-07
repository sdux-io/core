import { ErrorCode, RpcError } from '../protocol/errors';
import type { Json, JsonObject } from '../protocol/jsonrpc';
import { compileSchema, findSchemaProblem, type CompiledSchema, type JsonSchema, type SchemaIssue } from './json-schema';
import type { InferProps, SchemaLiteral } from './infer';
import { CHANNEL_PROTOCOL_PATTERN, isAction, isChannel, type SduxNode } from './node';

/**
 * The contract for one component type: what an extension may send and what
 * the portal sends back. It says nothing about how the component looks or is
 * built; that is each portal's own business.
 *
 * A definition is plain data, so it can be published in a package that both
 * a portal and the authors of its extensions import.
 */
export interface ComponentDefinition<Props extends object = JsonObject> {
  /** Namespaced type, e.g. `sdux.button` or a portal's own `acme.chart`. */
  readonly type: string;
  /**
   * The version of this contract, a positive whole number. Default 1. Raise
   * it when you add something extensions may want to test for; a portal that
   * offers version N is taken to offer every earlier version too.
   */
  readonly version?: number;
  readonly description?: string;
  /**
   * JSON Schema for the node's `props`, leaving out the action props listed
   * in `events`. Props the schema does not mention are allowed and ignored,
   * so a contract can grow without breaking older extensions.
   */
  readonly props?: JsonSchema;
  /**
   * The props that are actions, each with a JSON Schema for the `event`
   * payload the portal passes to `host.invoke` when it fires.
   */
  readonly events?: Readonly<Record<string, JsonSchema>>;
  /**
   * The props that are channels, each with the protocol the component speaks
   * over it, e.g. `{ content: { protocol: 'yjs' } }`. What flows through a
   * channel is not checked by the host: the component must treat it as it
   * would anything else an extension sends.
   */
  readonly channels?: Readonly<Record<string, ChannelContract>>;
  /** Which children are allowed: `any` (the default), `none`, or a list of component types. */
  readonly children?: 'any' | 'none' | readonly string[];
  /**
   * For a component that is a form field (inside an `sdux.form`, any node
   * with a `name` prop is one). Says which prop holds the value the extension
   * supplies, and what the value is when that prop is absent. Without this, a
   * field's value comes from its `value` prop and is unset when there is none.
   */
  readonly field?: FieldContract;
  /** Carries the TypeScript type of the props. Never set. */
  readonly __props?: Props;
}

export interface ChannelContract {
  /** The protocol spoken over the channel. A reference naming another is refused. */
  readonly protocol: string;
}

export interface FieldContract {
  /** The prop holding the field's value. Default `value`. */
  readonly value?: string;
  /** The value when that prop is absent, e.g. `false` for a checkbox. Default: unset. */
  readonly default?: Json;
}

/** A definition of any component, for lists that mix them. */
export type AnyComponentDefinition = ComponentDefinition<any>;

/** The props type a definition was declared with. */
export type PropsOf<D> = D extends ComponentDefinition<infer Props> ? Props : never;

const TYPE_PATTERN = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/;

/** A definition as written in source, for its props type to be read from. */
export type ComponentDefinitionLiteral = Omit<ComponentDefinition, 'props' | 'events' | '__props'> & {
  readonly props?: SchemaLiteral;
  readonly events?: Readonly<Record<string, SchemaLiteral>>;
};

/**
 * Declare a component contract. The schema is what is checked at run time,
 * and the props type extension authors see is read from it:
 *
 *     export const chart = defineComponent({
 *       type: 'acme.chart',
 *       props: { type: 'object', required: ['points'], properties: { points: { type: 'array', items: { type: 'number' } } } },
 *       events: { onSelect: { type: 'object', properties: { index: { type: 'number' } } } },
 *       children: 'none',
 *     });
 *     // PropsOf<typeof chart> is { points: number[]; onSelect?: SduxAction }
 *
 * An event or channel is optional unless the props schema lists it in
 * `required`. To state the type yourself, where the schema cannot say it or
 * is not written out here, give it as a type argument:
 * `defineComponent<{ points: number[] }>({ … })`.
 *
 * Throws if the definition itself is malformed.
 */
export function defineComponent<const D extends ComponentDefinitionLiteral>(definition: D): ComponentDefinition<InferProps<D>>;
export function defineComponent<Props extends object = JsonObject>(definition: Omit<ComponentDefinition<Props>, '__props'>): ComponentDefinition<Props>;
export function defineComponent(definition: Omit<ComponentDefinition<object>, '__props'>): ComponentDefinition<object> {
  const { type, version, props, events, channels, children, field } = definition;
  const bad = (message: string): never => {
    throw new Error(`Component definition "${String(type)}": ${message}`);
  };
  if (typeof type !== 'string' || !TYPE_PATTERN.test(type)) bad('type must look like "namespace.component"');
  if (version !== undefined && (!Number.isInteger(version) || version < 1)) bad('version must be a positive whole number');
  if (props !== undefined) {
    const problem = findSchemaProblem(props);
    if (problem) bad(`props schema: ${problem}`);
  }
  for (const [name, schema] of Object.entries(events ?? {})) {
    const problem = findSchemaProblem(schema);
    if (problem) bad(`event "${name}" schema: ${problem}`);
  }
  for (const [name, contract] of Object.entries(channels ?? {})) {
    if (typeof contract?.protocol !== 'string' || !CHANNEL_PROTOCOL_PATTERN.test(contract.protocol)) bad(`channel "${name}" must name its protocol`);
    if (events && name in events) bad(`"${name}" cannot be both an event and a channel`);
  }
  if (children !== undefined && children !== 'any' && children !== 'none') {
    if (!Array.isArray(children) || children.some((child) => typeof child !== 'string' || !TYPE_PATTERN.test(child))) {
      bad('children must be "any", "none" or a list of component types');
    }
  }
  if (field !== undefined && (typeof field !== 'object' || field === null || (field.value !== undefined && (typeof field.value !== 'string' || field.value.length === 0)))) {
    bad('field must be an object, and field.value the name of a prop');
  }
  return definition as ComponentDefinition<object>;
}

interface Compiled {
  definition: ComponentDefinition<object>;
  props: CompiledSchema | undefined;
  events: string[];
  channels: [prop: string, protocol: string][];
  children: ReadonlySet<string> | 'none' | undefined;
}

function describe(issue: SchemaIssue): string {
  const where = issue.path.length === 0 ? 'props' : `prop "${issue.path.join('.')}"`;
  if (issue.keyword === 'required') return `${where} is required`;
  return `${where} ${issue.message.charAt(0).toLowerCase()}${issue.message.slice(1)}`;
}

/**
 * The component types a portal offers. Types given as definitions are checked
 * whenever an extension sends them; types given only by name are advertised
 * and passed through unchecked.
 */
export class ComponentCatalog {
  private readonly names: string[] = [];
  private readonly compiled = new Map<string, Compiled>();

  constructor(components: readonly (string | AnyComponentDefinition)[] = []) {
    for (const entry of components) {
      const type = typeof entry === 'string' ? entry : entry.type;
      if (this.names.includes(type)) throw new Error(`Component "${type}" is listed more than once`);
      this.names.push(type);
      if (typeof entry === 'string') continue;
      // Run the checks again: the definition may not have come through `defineComponent`.
      const definition = defineComponent(entry as ComponentDefinition<object>);
      this.compiled.set(type, {
        definition,
        props: definition.props === undefined ? undefined : compileSchema(definition.props),
        events: Object.keys(definition.events ?? {}),
        channels: Object.entries(definition.channels ?? {}).map(([prop, contract]) => [prop, contract.protocol]),
        children: definition.children === undefined || definition.children === 'any' ? undefined : definition.children === 'none' ? 'none' : new Set(definition.children),
      });
    }
  }

  /** Every type offered, in the order given. */
  types(): string[] {
    return [...this.names];
  }

  /** The contract version of each type that has a definition. */
  versions(): Record<string, number> {
    const versions: Record<string, number> = {};
    for (const [type, { definition }] of this.compiled) versions[type] = definition.version ?? 1;
    return versions;
  }

  /** Every channel protocol some definition speaks. */
  protocols(): string[] {
    return [...new Set([...this.compiled.values()].flatMap((entry) => entry.channels.map(([, protocol]) => protocol)))];
  }

  definition(type: string): ComponentDefinition<object> | undefined {
    return this.compiled.get(type)?.definition;
  }

  /** The value a form field starts with: what the extension supplied, read as the node's definition says. */
  initialValue(node: SduxNode): Json | undefined {
    const field = this.compiled.get(node.type)?.definition.field;
    return node.props?.[field?.value ?? 'value'] ?? field?.default;
  }

  /**
   * Check every node of a tree against the definition for its type. Throws
   * RpcError(InvalidTree) naming the first problem. Nodes of a type with no
   * definition are left alone.
   */
  check(tree: SduxNode): void {
    if (this.compiled.size > 0) this.walk(tree, '$');
  }

  /** Check one node's own props, e.g. after `sdux.update` has merged new ones in. */
  checkProps(node: SduxNode, path = '$'): void {
    const entry = this.compiled.get(node.type);
    if (!entry) return;
    const fail = (message: string): never => {
      throw new RpcError(ErrorCode.InvalidTree, `${node.type}: ${message} (at ${path})`, { path, type: node.type });
    };
    const props = node.props ?? {};
    for (const name of entry.events) {
      if (props[name] !== undefined && !isAction(props[name])) fail(`prop "${name}" must be an action`);
    }
    for (const [name, protocol] of entry.channels) {
      const value = props[name];
      if (value === undefined) continue;
      if (!isChannel(value)) fail(`prop "${name}" must be a channel`);
      else if (value.protocol !== protocol) fail(`prop "${name}" must be a "${protocol}" channel, not "${value.protocol}"`);
    }
    const issue = entry.props?.validate(props)[0];
    if (issue) fail(describe(issue));
  }

  private walk(node: SduxNode, path: string): void {
    this.checkProps(node, path);
    const allowed = this.compiled.get(node.type)?.children;
    const children = node.children ?? [];
    if (allowed !== undefined && children.length > 0) {
      const wrong = allowed === 'none' ? 0 : children.findIndex((child) => !allowed.has(child.type));
      if (wrong >= 0) {
        const message = allowed === 'none' ? 'takes no children' : `cannot contain "${children[wrong]!.type}"; its children must be ${[...allowed].join(' or ')}`;
        throw new RpcError(ErrorCode.InvalidTree, `${node.type}: ${message} (at ${path}.children[${wrong}])`, { path, type: node.type });
      }
    }
    children.forEach((child, index) => this.walk(child, `${path}.children[${index}]`));
  }
}
