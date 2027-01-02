import type { PropsOf } from '@sduxio/core';
import type { optional, standard } from './definitions';

/**
 * The standard component vocabulary: the props of each type, read from the
 * definitions in `standard`. These are contracts, not components: a portal
 * implements each one with whatever UI framework it uses.
 *
 * Where a prop is an action, the definition's `events` gives the `event`
 * payload the portal must pass to `host.invoke`.
 *
 * `sdux.form` and `sdux.partial` come from the core, which gives them their
 * meaning; they are part of the vocabulary all the same.
 */
export type StandardComponents = {
  'sdux.form': PropsOf<typeof standard.form>;
  'sdux.partial': PropsOf<typeof standard.partial>;
  /** Lays children out in a row or column. */
  'sdux.stack': PropsOf<typeof standard.stack>;
  'sdux.heading': PropsOf<typeof standard.heading>;
  'sdux.text': PropsOf<typeof standard.text>;
  /** `onClick` event: `null`, or inside an `sdux.form` `{ values }`: the form's current values, not validated. */
  'sdux.button': PropsOf<typeof standard.button>;
  /** Children must be `sdux.tab` nodes with ids. `onSelect` event: `{ tab: string }`. */
  'sdux.tabs': PropsOf<typeof standard.tabs>;
  /** A tab; its children are the tab's content. */
  'sdux.tab': PropsOf<typeof standard.tab>;
  'sdux.card': PropsOf<typeof standard.card>;
  /** A titled page with an optional side menu of links; `menu.active` is the id of the current item. Children are the content. */
  'sdux.page': PropsOf<typeof standard.page>;
  /** `onChange` event: `{ value: string }`. */
  'sdux.text-input': PropsOf<typeof standard.textInput>;
  /** Produces a number, or nothing when empty. `onChange` event: `{ value: number | null }`. */
  'sdux.number-input': PropsOf<typeof standard.numberInput>;
  /** `onChange` event: `{ value: string }`. */
  'sdux.select': PropsOf<typeof standard.select>;
  /** `onChange` event: `{ checked: boolean }`. */
  'sdux.checkbox': PropsOf<typeof standard.checkbox>;
  /** `onRowSelect` event: `{ index: number; row: object }`. */
  'sdux.table': PropsOf<typeof standard.table>;
  /** Either navigates to `href` or fires `onClick` (event: `null`, or `{ values }` inside an `sdux.form`). */
  'sdux.link': PropsOf<typeof standard.link>;
  'sdux.alert': PropsOf<typeof standard.alert>;
  /** `onAction` event: `null`. Shown as a button labelled `actionLabel`. */
  'sdux.status': PropsOf<typeof standard.status>;
  'sdux.divider': PropsOf<typeof standard.divider>;
};

export type StandardComponentType = keyof StandardComponents;

/** The controls a portal may leave out: see `optional`. */
export type OptionalComponents = {
  /** `onChange` event: `{ value: Identity[] }`. Inside a form its value is the same list, and unset when nobody is chosen. */
  'sdux.identity-input': PropsOf<typeof optional.identityInput>;
};

/** One of those an `sdux.identity-input` holds. Whoever the user chose has all three; whoever the extension supplied has what it supplied. */
export type Identity = NonNullable<OptionalComponents['sdux.identity-input']['value']>[number];
