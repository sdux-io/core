import type { Json } from '../protocol/jsonrpc';
import type { SduxAction } from './node';

/**
 * The standard component vocabulary. These are contracts, not components: a
 * portal implements each one with whatever UI framework it uses, and may add
 * its own types under its own namespace.
 *
 * Where a prop is an action, the comment gives the `event` payload the portal
 * must pass to `host.invoke`.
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
  /** `onClick` event: `null`. */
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
  /** Groups inputs. `onSubmit` event: `{ values: Record<string, string | boolean> }` keyed by input `name`. */
  'sdux.form': { onSubmit?: SduxAction; submitLabel?: string };
  /** `onChange` event: `{ value: string }`. */
  'sdux.text-input': {
    name: string;
    label?: string;
    value?: string;
    placeholder?: string;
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
  /** Either navigates to `href` or fires `onClick` (event: `null`). */
  'sdux.link': { text: string; href?: string; onClick?: SduxAction };
  'sdux.alert': { text: string; title?: string; level?: 'info' | 'success' | 'warning' | 'error' };
  'sdux.divider': Record<string, never>;
};

export type StandardComponentType = keyof StandardComponents;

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
  'sdux.select',
  'sdux.checkbox',
  'sdux.table',
  'sdux.link',
  'sdux.alert',
  'sdux.divider',
] as const satisfies readonly StandardComponentType[];
