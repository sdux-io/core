import { defineComponent, formDefinition, partialDefinition, type AnyComponentDefinition } from '@sduxio/core';
import type { StandardComponentType } from './types';

/**
 * The standard vocabulary as definitions: the contract for each component,
 * in a form the host can check. The props types in `StandardComponents` are
 * read from these schemas, so there is one place to change. Pass them to
 * `createHost({ components: [...standardDefinitions, ...yourOwn] })`.
 *
 * Everything here is built with `defineComponent`, the same call a portal
 * uses for components of its own. Nothing in this package is privileged.
 */

const string = { type: 'string' } as const;
const boolean = { type: 'boolean' } as const;
const number = { type: 'number' } as const;
const name = { type: 'string', minLength: 1 } as const;
/** An object schema, written so that the type of its values can be read from it. */
const object = <const Properties extends Record<string, unknown>, const Needed extends readonly (keyof Properties)[] = []>(
  properties: Properties,
  required: Needed = [] as unknown as Needed,
) => ({ type: 'object', properties, required }) as const;
/** What a button or link sends: nothing, or inside a form the values as they stand. */
const clicked = { anyOf: [{ type: 'null' }, object({ values: { type: 'object' } }, ['values'])] } as const;

export const standard = {
  stack: defineComponent({
    type: 'sdux.stack',
    description: 'Lays children out in a row or column.',
    props: object({
      direction: { enum: ['vertical', 'horizontal'] },
      gap: { enum: ['none', 'sm', 'md', 'lg'] },
      align: { enum: ['start', 'center', 'end', 'stretch'] },
    }),
  }),
  heading: defineComponent({ type: 'sdux.heading', props: object({ text: string, level: { enum: [1, 2, 3] } }, ['text']), children: 'none' }),
  text: defineComponent({ type: 'sdux.text', props: object({ text: string, variant: { enum: ['body', 'muted', 'code'] } }, ['text']), children: 'none' }),
  button: defineComponent({
    type: 'sdux.button',
    props: object({ label: string, variant: { enum: ['primary', 'secondary', 'danger'] }, disabled: boolean }, ['label']),
    events: { onClick: clicked },
    children: 'none',
  }),
  tabs: defineComponent({
    type: 'sdux.tabs',
    description: 'Shows one tab at a time. The extension decides which: the portal reports the choice and waits for a new `active`.',
    props: object({ active: string }),
    events: { onSelect: object({ tab: string }, ['tab']) },
    children: ['sdux.tab'],
  }),
  tab: defineComponent({ type: 'sdux.tab', description: 'A tab; its children are its content. Needs an id.', props: object({ label: string, disabled: boolean }, ['label']) }),
  card: defineComponent({ type: 'sdux.card', props: object({ title: string }) }),
  page: defineComponent({
    type: 'sdux.page',
    description:
      'A page with a title and, beside its content, a menu of the places within it. Each item is a link; `active` names the one ' +
      'the page is at. The portal draws the frame, so every page of every extension looks alike. Its children are the content.',
    props: object(
      {
        title: string,
        subtitle: string,
        menu: object(
          {
            /** What the menu is of, for assistive technology. */
            label: string,
            /** The `id` of the item the page is showing. */
            active: string,
            items: {
              type: 'array',
              maxItems: 50,
              // `group` puts consecutive items with the same one under that heading.
              items: object({ id: name, label: string, href: string, group: string }, ['id', 'label', 'href']),
            },
          },
          ['items'],
        ),
      },
      ['title'],
    ),
  }),
  // Defined by the core, which runs forms.
  form: formDefinition,
  textInput: defineComponent({
    type: 'sdux.text-input',
    props: object({ name, label: string, value: string, placeholder: string, kind: { enum: ['text', 'email', 'password', 'multiline'] } }, ['name']),
    events: { onChange: object({ value: string }, ['value']) },
    children: 'none',
  }),
  numberInput: defineComponent({
    type: 'sdux.number-input',
    props: object({ name, label: string, value: number, placeholder: string, min: number, max: number, step: number }, ['name']),
    events: { onChange: object({ value: { type: ['number', 'null'] } }, ['value']) },
    children: 'none',
  }),
  select: defineComponent({
    type: 'sdux.select',
    props: object({ name, label: string, value: string, options: { type: 'array', items: object({ value: string, label: string }, ['value', 'label']) } }, ['name', 'options']),
    events: { onChange: object({ value: string }, ['value']) },
    children: 'none',
  }),
  checkbox: defineComponent({
    type: 'sdux.checkbox',
    props: object({ name, label: string, checked: boolean }, ['name', 'label']),
    events: { onChange: object({ checked: boolean }, ['checked']) },
    children: 'none',
    // Its value is the `checked` prop, and an unticked box is `false`, not unset.
    field: { value: 'checked', default: false },
  }),
  table: defineComponent({
    type: 'sdux.table',
    props: object(
      { columns: { type: 'array', items: object({ key: string, label: string }, ['key', 'label']) }, rows: { type: 'array', items: { type: 'object' } } },
      ['columns', 'rows'],
    ),
    events: { onRowSelect: object({ index: number, row: { type: 'object' } }, ['index', 'row']) },
    children: 'none',
  }),
  link: defineComponent({ type: 'sdux.link', props: object({ text: string, href: string }, ['text']), events: { onClick: clicked }, children: 'none' }),
  alert: defineComponent({
    type: 'sdux.alert',
    props: object({ text: string, title: string, level: { enum: ['info', 'success', 'warning', 'error'] } }, ['text']),
    children: 'none',
  }),
  status: defineComponent({
    type: 'sdux.status',
    description:
      'Stands in for content that is not there: nothing yet, not found, not allowed, or failed to load. For part of a page; when the whole page is missing, say so in the route reply and the portal draws it.',
    props: object({ kind: { enum: ['empty', 'notFound', 'forbidden', 'error'] }, title: string, text: string, actionLabel: string }, ['title']),
    // The one thing the user can do about it: try again, create the first one, ask for access.
    events: { onAction: { type: 'null' } },
    children: 'none',
  }),
  divider: defineComponent({ type: 'sdux.divider', children: 'none' }),
  // Defined by the core, which fills partials.
  partial: partialDefinition,
};

/** Every standard component definition, the core's two included. */
export const standardDefinitions: AnyComponentDefinition[] = Object.values(standard);

/** The type names, for code that only needs to list them. */
export const STANDARD_COMPONENT_TYPES = standardDefinitions.map((definition) => definition.type) as StandardComponentType[];

/** Who somebody is, as the user's own portal knows them. */
const identity = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', minLength: 1, maxLength: 200 }, displayName: string, kind: { enum: ['user', 'group', 'service'] } },
} as const;

/**
 * Controls with a standard contract that a portal may leave out, because it
 * needs something of its own to draw them. They are not in
 * `standardDefinitions`: a portal that has what it takes adds them one by one,
 *
 *     createHost({ components: [...standardDefinitions, optional.identityInput] })
 *
 * and an extension asks `ext.supports('sdux.identity-input')` before using one.
 */
export const optional = {
  identityInput: defineComponent({
    type: 'sdux.identity-input',
    description:
      'A field for people, groups and services, which the portal finds in its own directory. The extension is not told what was ' +
      'typed or offered, only whom the user chose. Those in `value` are shown by the name the directory has for them, not by the ' +
      '`displayName` they came with, and go back as they came: an id is not a way to learn a name.',
    props: object(
      {
        name,
        label: string,
        /** A list even when only one may be chosen. Each needs only an `id`. */
        value: { type: 'array', maxItems: 200, items: identity },
        placeholder: string,
        /** Whether more than one may be chosen. */
        multiple: boolean,
        /** What may be chosen. Everything, if left out. */
        kinds: { type: 'array', items: { enum: ['user', 'group', 'service'] } },
      },
      ['name'],
    ),
    // Nothing else the directory knows belongs in it.
    events: { onChange: object({ value: { type: 'array', items: { ...identity, additionalProperties: false } } }, ['value']) },
    children: 'none',
  }),
};
