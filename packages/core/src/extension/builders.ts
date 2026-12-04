import type { JsonObject } from '../protocol/jsonrpc';
import type { FormConditions, StandardComponents, StandardComponentType } from '../schema/components';
import type { ComponentDefinition } from '../schema/definition';
import type { SduxNode } from '../schema/node';

/** `id` and `context` are node fields, accepted alongside the props for brevity. */
type NodeFields = { id?: string; context?: JsonObject };
type Props<K extends StandardComponentType> = StandardComponents[K] & FormConditions & NodeFields;
type Children = (SduxNode | false | null | undefined)[];

/**
 * Build a node. Standard types get checked props; any other type is accepted
 * with free-form props.
 */
export function h<K extends StandardComponentType>(type: K, props?: Props<K>, children?: Children): SduxNode;
export function h(type: string, props?: JsonObject & NodeFields, children?: Children): SduxNode;
export function h(type: string, props: JsonObject & NodeFields = {}, children?: Children): SduxNode {
  const { id, context, ...rest } = props;
  const node: SduxNode = { type };
  if (id !== undefined) node.id = id;
  if (Object.keys(rest).length > 0) node.props = rest;
  if (context !== undefined) node.context = context;
  const kept = children?.filter((child): child is SduxNode => Boolean(child));
  if (kept && kept.length > 0) node.children = kept;
  return node;
}

const leaf =
  <K extends StandardComponentType>(type: K) =>
  (props: Props<K>): SduxNode =>
    h(type, props);

const container =
  <K extends StandardComponentType>(type: K) =>
  (props: Props<K>, children: Children = []): SduxNode =>
    h(type, props, children);

/**
 * A typed builder for a component a portal defined, from the definition it
 * published:
 *
 *     const chart = builder(chartDefinition);
 *     chart({ id: 'sales', points: [1, 4, 2] });
 *
 * Check `ext.supports(definition.type)` first if the extension may run in a
 * portal that does not offer it.
 */
export function builder<Props extends object>(
  definition: ComponentDefinition<Props>,
): (props: Props & FormConditions & NodeFields, children?: Children) => SduxNode {
  return (props, children) => h(definition.type, props as JsonObject & NodeFields, children);
}

/** Typed shorthands for the standard components. */
export const ui = {
  stack: container('sdux.stack'),
  card: container('sdux.card'),
  tabs: container('sdux.tabs'),
  /** A tab needs an `id`: it is what `sdux.tabs` reports and what `active` refers to. */
  tab: (props: Props<'sdux.tab'> & { id: string }, children: Children = []) => h('sdux.tab', props, children),
  form: container('sdux.form'),
  heading: leaf('sdux.heading'),
  text: leaf('sdux.text'),
  button: leaf('sdux.button'),
  textInput: leaf('sdux.text-input'),
  numberInput: leaf('sdux.number-input'),
  select: leaf('sdux.select'),
  checkbox: leaf('sdux.checkbox'),
  table: leaf('sdux.table'),
  link: leaf('sdux.link'),
  alert: leaf('sdux.alert'),
  /** Embed another extension's partial. Give it an `id` so it survives re-renders. */
  partial: leaf('sdux.partial'),
  divider: (): SduxNode => ({ type: 'sdux.divider' }),
};
