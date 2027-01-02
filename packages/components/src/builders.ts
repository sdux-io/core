import type { SduxNode } from '@sduxio/core';
import { builder, type BuilderProps, type Children } from '@sduxio/core/extension';
import { optional, standard } from './definitions';
import type { StandardComponents } from './types';

const tab = builder(standard.tab);

/**
 * Typed builders for the standard components, each made from its definition
 * with the core's `builder`:
 *
 *     ui.stack({ gap: 'md' }, [ui.heading({ text: 'Invoices' }), ui.button({ label: 'New', onClick })]);
 */
export const ui = {
  stack: builder(standard.stack),
  card: builder(standard.card),
  /** A titled page with a side menu. Give each menu item the `href` of a route, and set `active` from the route. */
  page: builder(standard.page),
  tabs: builder(standard.tabs),
  /** A tab needs an `id`: it is what `sdux.tabs` reports and what `active` refers to. */
  tab: (props: BuilderProps<StandardComponents['sdux.tab']> & { id: string }, children?: Children): SduxNode => tab(props, children),
  form: builder(standard.form),
  heading: builder(standard.heading),
  text: builder(standard.text),
  button: builder(standard.button),
  textInput: builder(standard.textInput),
  numberInput: builder(standard.numberInput),
  select: builder(standard.select),
  checkbox: builder(standard.checkbox),
  table: builder(standard.table),
  link: builder(standard.link),
  alert: builder(standard.alert),
  status: builder(standard.status),
  /** Embed another extension's partial. Give it an `id` so it survives re-renders. */
  partial: builder(standard.partial),
  /** People, groups and services from the portal's directory. Optional: check `ext.supports('sdux.identity-input')` first. */
  identityInput: builder(optional.identityInput),
  divider: (): SduxNode => ({ type: standard.divider.type }),
};
