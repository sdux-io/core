import type { StandardComponents } from '../src';
import type { CoreComponents, Json, SduxAction } from '@sduxio/core';

// The props as they were written by hand before they were read from the schemas. Kept to show the two agree.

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
type Written = CoreComponents & {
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
  'sdux.status': { title: string; kind?: 'empty' | 'notFound' | 'forbidden' | 'error'; text?: string; actionLabel?: string; onAction?: SduxAction };
  'sdux.divider': {};
  'sdux.page': {
    title: string;
    subtitle?: string;
    menu?: { label?: string; active?: string; items: { id: string; label: string; href: string; group?: string }[] };
  };
};


type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
/** Per component, so that a mismatch names the one that is wrong. */
type Agreement = { [K in keyof Written]: K extends keyof StandardComponents ? Equal<StandardComponents[K], Written[K]> : false };
type Extra = Exclude<keyof StandardComponents, keyof Written>;

// These lines compile only if every component's inferred props are exactly the hand-written ones.
export const agreement: { [K in keyof Written]: true } = {} as Agreement;
export const nothingExtra: never = undefined as unknown as Extra;
