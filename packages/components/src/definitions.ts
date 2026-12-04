import {
  defineComponent,
  formDefinition,
  partialDefinition,
  type AnyComponentDefinition,
  type ComponentDefinition,
  type JsonSchema,
} from '@sdux/core';
import type { StandardComponents, StandardComponentType } from './types';

/**
 * The standard vocabulary as definitions: the same contracts as the
 * `StandardComponents` types, in a form the host can check. Pass them to
 * `createHost({ components: [...standardDefinitions, ...yourOwn] })`.
 *
 * Everything here is built with `defineComponent`, the same call a portal
 * uses for components of its own. Nothing in this package is privileged.
 */

const string: JsonSchema = { type: 'string' };
const boolean: JsonSchema = { type: 'boolean' };
const number: JsonSchema = { type: 'number' };
const name: JsonSchema = { type: 'string', minLength: 1 };
const object = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({
  type: 'object',
  properties,
  ...(required.length > 0 ? { required } : {}),
});
/** What a button or link sends: nothing, or inside a form the values as they stand. */
const clicked: JsonSchema = { anyOf: [{ type: 'null' }, object({ values: { type: 'object' } }, ['values'])] };

const define = <K extends StandardComponentType>(
  type: K,
  rest: Omit<ComponentDefinition<StandardComponents[K]>, 'type' | '__props'>,
): ComponentDefinition<StandardComponents[K]> => defineComponent<StandardComponents[K]>({ type, ...rest });

export const standard = {
  stack: define('sdux.stack', {
    description: 'Lays children out in a row or column.',
    props: object({
      direction: { enum: ['vertical', 'horizontal'] },
      gap: { enum: ['none', 'sm', 'md', 'lg'] },
      align: { enum: ['start', 'center', 'end', 'stretch'] },
    }),
  }),
  heading: define('sdux.heading', { props: object({ text: string, level: { enum: [1, 2, 3] } }, ['text']), children: 'none' }),
  text: define('sdux.text', { props: object({ text: string, variant: { enum: ['body', 'muted', 'code'] } }, ['text']), children: 'none' }),
  button: define('sdux.button', {
    props: object({ label: string, variant: { enum: ['primary', 'secondary', 'danger'] }, disabled: boolean }, ['label']),
    events: { onClick: clicked },
    children: 'none',
  }),
  tabs: define('sdux.tabs', {
    description: 'Shows one tab at a time. The extension decides which: the portal reports the choice and waits for a new `active`.',
    props: object({ active: string }),
    events: { onSelect: object({ tab: string }, ['tab']) },
    children: ['sdux.tab'],
  }),
  tab: define('sdux.tab', { description: 'A tab; its children are its content. Needs an id.', props: object({ label: string, disabled: boolean }, ['label']) }),
  card: define('sdux.card', { props: object({ title: string }) }),
  // Defined by the core, which runs forms.
  form: formDefinition,
  textInput: define('sdux.text-input', {
    props: object({ name, label: string, value: string, placeholder: string, kind: { enum: ['text', 'email', 'password', 'multiline'] } }, ['name']),
    events: { onChange: object({ value: string }, ['value']) },
    children: 'none',
  }),
  numberInput: define('sdux.number-input', {
    props: object({ name, label: string, value: number, placeholder: string, min: number, max: number, step: number }, ['name']),
    events: { onChange: object({ value: { type: ['number', 'null'] } }, ['value']) },
    children: 'none',
  }),
  select: define('sdux.select', {
    props: object({ name, label: string, value: string, options: { type: 'array', items: object({ value: string, label: string }, ['value', 'label']) } }, ['name', 'options']),
    events: { onChange: object({ value: string }, ['value']) },
    children: 'none',
  }),
  checkbox: define('sdux.checkbox', {
    props: object({ name, label: string, checked: boolean }, ['name', 'label']),
    events: { onChange: object({ checked: boolean }, ['checked']) },
    children: 'none',
    // Its value is the `checked` prop, and an unticked box is `false`, not unset.
    field: { value: 'checked', default: false },
  }),
  table: define('sdux.table', {
    props: object(
      { columns: { type: 'array', items: object({ key: string, label: string }, ['key', 'label']) }, rows: { type: 'array', items: { type: 'object' } } },
      ['columns', 'rows'],
    ),
    events: { onRowSelect: object({ index: number, row: { type: 'object' } }, ['index', 'row']) },
    children: 'none',
  }),
  link: define('sdux.link', { props: object({ text: string, href: string }, ['text']), events: { onClick: clicked }, children: 'none' }),
  alert: define('sdux.alert', {
    props: object({ text: string, title: string, level: { enum: ['info', 'success', 'warning', 'error'] } }, ['text']),
    children: 'none',
  }),
  divider: define('sdux.divider', { children: 'none' }),
  // Defined by the core, which fills partials.
  partial: partialDefinition,
};

/** Every standard component definition, the core's two included. */
export const standardDefinitions: AnyComponentDefinition[] = Object.values(standard);

/** The type names, for code that only needs to list them. */
export const STANDARD_COMPONENT_TYPES = standardDefinitions.map((definition) => definition.type) as StandardComponentType[];
