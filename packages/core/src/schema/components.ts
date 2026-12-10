import type { JsonSchema } from './json-schema';
import type { SduxAction } from './node';

/**
 * The two component types the host itself gives meaning to. Everything else
 * an extension can draw is vocabulary: contracts declared with
 * `defineComponent`, such as the standard set in `@sduxio/components`.
 *
 * Forms: any node inside an `sdux.form` that has a `name` prop is a field,
 * and any node inside a form may carry the `FormConditions` props.
 */
export type CoreComponents = {
  /**
   * Groups fields. The portal owns the values while the user edits and checks
   * them against `schema` before submitting.
   * A button or link inside the form gets the current values with its own
   * action, so it can act on them without submitting.
   * `onSubmit` event: `{ values }`, nested by dotted field name; the handler
   * returns a `FormSubmitResult`.
   */
  'sdux.form': { schema?: JsonSchema; onSubmit?: SduxAction; submitLabel?: string };
  /**
   * A slot filled by another extension. `route` selects one of the partials
   * that extension registered and is the only thing passed to it: context
   * does not cross the boundary in either direction.
   *
   * The embedding extension sends only these two props. In the tree the
   * portal receives, the host has added `status` (with `message` and `error`) and placed the
   * other extension's tree in `children`. Everything below this node belongs
   * to `extension`: its actions, its links, its form state.
   */
  'sdux.partial': { extension: string; route: string };
};

/** `status` the host sets on an `sdux.partial` node in the tree it gives the portal. */
export type PartialStatus = 'loading' | 'ready' | 'notFound' | 'forbidden' | 'error';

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
