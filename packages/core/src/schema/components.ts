import type { Json } from '../protocol/jsonrpc';
import type { JsonSchema } from './json-schema';
import type { SduxAction } from './node';

/**
 * The standard component vocabulary. These are contracts, not components: a
 * portal implements each one with whatever UI framework it uses, and may add
 * its own types under its own namespace.
 *
 * Where a prop is an action, the comment gives the `event` payload the portal
 * must pass to `host.invoke`.
 *
 * Data the extension wants back with an action is not a component: put it in
 * a node's `context` field (see `SduxNode`).
 *
 * Forms: any node inside an `sdux.form` that has a `name` prop is a field,
 * and any node inside a form may carry the `FormConditions` props.
 */
export type StandardComponents = {
  /** Lays children out in a row or column. */
  'sdux.stack': {
    direction?: 'vertical' | 'horizontal';
    gap?: 'none' | 'sm' | 'md' | 'lg';
    align?: 'start' | 'center' | 'end' | 'stretch';
  };
  'sdux.heading': { text: string; level?: 1 | 2 | 3 };
  'sdux.text': { text: string; variant?: 'body' | 'muted' | 'code' };
  /**
   * `onClick` event: `null`, or inside an `sdux.form` `{ values }`: the form's
   * current values, not validated.
   */
  'sdux.button': {
    label: string;
    variant?: 'primary' | 'secondary' | 'danger';
    disabled?: boolean;
    onClick?: SduxAction;
  };
  /** Children must be `sdux.tab` nodes with ids. `onSelect` event: `{ tab: string }`. */
  'sdux.tabs': { active?: string; onSelect?: SduxAction };
  /** A tab; its children are the tab's content. */
  'sdux.tab': { label: string; disabled?: boolean };
  'sdux.card': { title?: string };
  /**
   * Groups fields. The portal owns the values while the user edits and checks
   * them against `schema` before submitting.
   * A button or link inside the form gets the current values with its own
   * action, so it can act on them without submitting.
   * `onSubmit` event: `{ values }`, nested by dotted field name; the handler
   * returns a `FormSubmitResult`.
   */
  'sdux.form': { schema?: JsonSchema; onSubmit?: SduxAction; submitLabel?: string };
  /** `onChange` event: `{ value: string }`. */
  'sdux.text-input': {
    name: string;
    label?: string;
    value?: string;
    placeholder?: string;
    kind?: 'text' | 'email' | 'password' | 'multiline';
    onChange?: SduxAction;
  };
  /** Produces a number, or nothing when empty. `onChange` event: `{ value: number | null }`. */
  'sdux.number-input': {
    name: string;
    label?: string;
    value?: number;
    placeholder?: string;
    min?: number;
    max?: number;
    step?: number;
    onChange?: SduxAction;
  };
  /** `onChange` event: `{ value: string }`. */
  'sdux.select': {
    name: string;
    label?: string;
    value?: string;
    options: { value: string; label: string }[];
    onChange?: SduxAction;
  };
  /** `onChange` event: `{ checked: boolean }`. */
  'sdux.checkbox': { name: string; label: string; checked?: boolean; onChange?: SduxAction };
  /** `onRowSelect` event: `{ index: number; row: object }`. */
  'sdux.table': {
    columns: { key: string; label: string }[];
    rows: { [key: string]: Json | undefined }[];
    onRowSelect?: SduxAction;
  };
  /** Either navigates to `href` or fires `onClick` (event: `null`, or `{ values }` inside an `sdux.form`). */
  'sdux.link': { text: string; href?: string; onClick?: SduxAction };
  'sdux.alert': { text: string; title?: string; level?: 'info' | 'success' | 'warning' | 'error' };
  'sdux.divider': Record<string, never>;
  /**
   * A slot filled by another extension. `route` selects one of the partials
   * that extension registered and is the only thing passed to it: context
   * does not cross the boundary in either direction.
   *
   * The embedding extension sends only these two props. In the tree the
   * portal receives, the host has added `status` (and `error`) and placed the
   * other extension's tree in `children`. Everything below this node belongs
   * to `extension`: its actions, its links, its form state.
   */
  'sdux.partial': { extension: string; route: string };
};

export type StandardComponentType = keyof StandardComponents;

/** `status` the host sets on an `sdux.partial` node in the tree it gives the portal. */
export type PartialStatus = 'loading' | 'ready' | 'notFound' | 'error';

/**
 * Props any node inside an `sdux.form` may carry. Each is a JSON Schema
 * tested against the form's current values, e.g.
 * `{ properties: { plan: { const: 'team' } }, required: ['plan'] }`.
 */
export type FormConditions = {
  /** Show the node only while the values match. A hidden field keeps its value and is still submitted. */
  visibleWhen?: JsonSchema;
  /** Disable the node while the values do not match. */
  enabledWhen?: JsonSchema;
};

/**
 * What a form's `onSubmit` handler returns. Nothing, or `{ ok: true }`, means
 * accepted. `errors` is keyed by field name; `formError` is for anything that
 * does not belong to one field.
 */
export type FormSubmitResult = { ok?: boolean; errors?: Record<string, string>; formError?: string } | null | void;

export const STANDARD_COMPONENT_TYPES = [
  'sdux.stack',
  'sdux.heading',
  'sdux.text',
  'sdux.button',
  'sdux.tabs',
  'sdux.tab',
  'sdux.card',
  'sdux.form',
  'sdux.text-input',
  'sdux.number-input',
  'sdux.select',
  'sdux.checkbox',
  'sdux.table',
  'sdux.link',
  'sdux.alert',
  'sdux.divider',
  'sdux.partial',
] as const satisfies readonly StandardComponentType[];
