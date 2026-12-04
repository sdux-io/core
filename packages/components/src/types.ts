import type { CoreComponents, Json, SduxAction } from '@sdux/core';

/**
 * The standard component vocabulary: the props of each type. These are
 * contracts, not components: a portal implements each one with whatever UI
 * framework it uses.
 *
 * Where a prop is an action, the comment gives the `event` payload the portal
 * must pass to `host.invoke`.
 *
 * `sdux.form` and `sdux.partial` come from the core, which gives them their
 * meaning; they are part of the vocabulary all the same.
 */
export type StandardComponents = CoreComponents & {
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
};

export type StandardComponentType = keyof StandardComponents;
