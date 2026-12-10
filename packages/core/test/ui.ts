import type { JsonObject, SduxNode } from '../src';
import { h, type Children, type NodeFields } from '../src/extension';

/**
 * Loosely typed builders for the tests. The core does not depend on the
 * standard vocabulary (that is `@sduxio/components`); these only save typing.
 */
type Loose = Record<string, any> & NodeFields;
const make =
  (type: string) =>
  (props: Loose = {}, children?: Children): SduxNode =>
    h(type, props as JsonObject & NodeFields, children);

export const ui = {
  stack: make('sdux.stack'),
  card: make('sdux.card'),
  tabs: make('sdux.tabs'),
  tab: make('sdux.tab'),
  form: make('sdux.form'),
  heading: make('sdux.heading'),
  text: make('sdux.text'),
  button: make('sdux.button'),
  textInput: make('sdux.text-input'),
  numberInput: make('sdux.number-input'),
  select: make('sdux.select'),
  checkbox: make('sdux.checkbox'),
  table: make('sdux.table'),
  link: make('sdux.link'),
  alert: make('sdux.alert'),
  partial: make('sdux.partial'),
  divider: (): SduxNode => ({ type: 'sdux.divider' }),
};
