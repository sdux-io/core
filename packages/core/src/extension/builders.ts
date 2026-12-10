import type { JsonObject } from '../protocol/jsonrpc';
import type { FormConditions } from '../schema/components';
import type { ComponentDefinition } from '../schema/definition';
import type { SduxNode } from '../schema/node';

/** `id` and `context` are node fields, accepted alongside the props for brevity. */
export type NodeFields = { id?: string; context?: JsonObject };
/** Children as a builder takes them: falsy entries are dropped, so `condition && node` works. */
export type Children = (SduxNode | false | null | undefined)[];
/** What a builder accepts for a component with these props. */
export type BuilderProps<Props extends object> = Props & FormConditions & NodeFields;

/** Build a node of any type from free-form props. Nothing is checked here; the host checks what it is sent. */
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

/**
 * A typed builder for a component, from its definition:
 *
 *     const chart = builder(chartDefinition);
 *     chart({ id: 'sales', points: [1, 4, 2] });
 *
 * The standard components have theirs ready-made in `@sduxio/components`.
 * Check `ext.supports(definition.type)` first if the extension may run in a
 * portal that does not offer the component.
 */
export function builder<Props extends object>(
  definition: ComponentDefinition<Props>,
): (props: BuilderProps<Props>, children?: Children) => SduxNode {
  return (props, children) => h(definition.type, props as JsonObject & NodeFields, children);
}
