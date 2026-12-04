import type { Json, JsonObject } from '../protocol/jsonrpc';
import {
  compileSchema,
  jsonEqual,
  type CompileOptions,
  type CompiledSchema,
  type JsonSchema,
} from '../schema/json-schema';
import type { ComponentCatalog } from '../schema/definition';
import type { SduxNode } from '../schema/node';

export interface FormOptions extends CompileOptions {
  /**
   * The portal's component definitions (`host.components`). A definition can
   * say which prop holds a field's value; without it every field's value is
   * its `value` prop.
   */
  components?: ComponentCatalog;
}

interface FieldEntry {
  node: SduxNode;
  /** The value the extension last supplied; a change to it is a push from the extension. */
  initial: Json | undefined;
  /** `visibleWhen` of the field and of every ancestor inside the form. */
  visible: CompiledSchema[];
  enabled: CompiledSchema[];
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSchema(value: unknown): value is JsonSchema {
  return typeof value === 'boolean' || isObject(value);
}

function setPath(target: JsonObject, name: string, value: Json): void {
  const keys = name.split('.');
  let cursor = target;
  for (const key of keys.slice(0, -1)) {
    const next = cursor[key];
    cursor = cursor[key] = isObject(next) ? next : {};
  }
  cursor[keys[keys.length - 1]!] = value;
}

/**
 * Framework-neutral state for one `sdux.form`: the values the user has
 * entered, which conditional parts are showing, and which errors to display.
 * A portal keeps one controller per form `id` for as long as that form is on
 * screen and calls `sync` whenever the extension renders it again.
 *
 * Rules it implements:
 * - A field is any node inside the form with a string `name` prop. Dotted
 *   names (`address.city`) produce nested values.
 * - A field's `value` prop is its initial value. Re-rendering does not
 *   overwrite what the user typed unless the extension changes that prop.
 * - `visibleWhen` / `enabledWhen` are JSON Schemas tested against the current values.
 * - Hidden fields keep their values and are submitted, but their errors do
 *   not block submission: the user could not fix them.
 * - Empty strings are left out of the values, so `required` means "filled in".
 */
export class FormController {
  private fields = new Map<string, FieldEntry>();
  private readonly values = new Map<string, Json | undefined>();
  private readonly touched = new Set<string>();
  private readonly serverErrors = new Map<string, string>();
  private clientErrors = new Map<string, string>();
  private strayErrors: string[] = [];
  private serverFormError: string | undefined;
  private schema: CompiledSchema | undefined;
  private conditions = new WeakMap<object, CompiledSchema>();
  private snapshot: JsonObject | undefined;
  private submitted = false;
  private busy = false;
  private readonly listeners = new Set<() => void>();

  constructor(
    node: SduxNode,
    private readonly options: FormOptions = {},
  ) {
    this.sync(node);
  }

  /** Adopt a newly rendered version of the form, keeping the user's input. */
  sync(node: SduxNode): void {
    const previous = this.fields;
    this.fields = new Map();
    this.conditions = new WeakMap();
    this.schema = isSchema(node.props?.schema) ? compileSchema(node.props.schema, this.options) : undefined;
    for (const child of node.children ?? []) this.collect(child, [], []);

    for (const [name, field] of this.fields) {
      const before = previous.get(name);
      if (!before || !jsonEqual(before.initial, field.initial)) this.values.set(name, field.initial);
    }
    for (const name of [...this.values.keys()]) {
      if (this.fields.has(name)) continue;
      this.values.delete(name);
      this.touched.delete(name);
      this.serverErrors.delete(name);
    }
    this.changed();
  }

  private collect(node: SduxNode, visible: CompiledSchema[], enabled: CompiledSchema[]): void {
    // Nested forms own their fields, and a partial belongs to another extension entirely.
    if (node.type === 'sdux.form' || node.type === 'sdux.partial') return;
    const show = this.condition(node.props?.visibleWhen);
    const enable = this.condition(node.props?.enabledWhen);
    if (show) visible = [...visible, show];
    if (enable) enabled = [...enabled, enable];
    const name = node.props?.name;
    if (typeof name === 'string' && name.length > 0 && !this.fields.has(name)) {
      this.fields.set(name, { node, initial: this.options.components ? this.options.components.initialValue(node) : node.props?.value, visible, enabled });
    }
    for (const child of node.children ?? []) this.collect(child, visible, enabled);
  }

  private condition(schema: unknown): CompiledSchema | undefined {
    if (!isSchema(schema)) return undefined;
    if (typeof schema === 'boolean') return compileSchema(schema);
    let compiled = this.conditions.get(schema);
    if (!compiled) this.conditions.set(schema, (compiled = compileSchema(schema, this.options)));
    return compiled;
  }

  // ---- values -------------------------------------------------------------

  get fieldNames(): string[] {
    return [...this.fields.keys()];
  }

  getValue(name: string): Json | undefined {
    return this.values.get(name);
  }

  setValue(name: string, value: Json | undefined): void {
    if (!this.fields.has(name) || jsonEqual(this.values.get(name), value)) return;
    this.values.set(name, value);
    this.serverErrors.delete(name);
    this.changed();
  }

  /** Mark a field as visited (typically on blur) so its error may be shown. */
  touch(name: string): void {
    if (this.touched.has(name)) return;
    this.touched.add(name);
    this.emit();
  }

  /** The values as submitted: nested by dotted name, without unset or empty-string entries. */
  getValues(): JsonObject {
    if (!this.snapshot) {
      this.snapshot = {};
      for (const [name, value] of this.values) {
        if (value !== undefined && value !== '') setPath(this.snapshot, name, value);
      }
    }
    return this.snapshot;
  }

  /**
   * The event payload for an action fired inside the form by anything other
   * than submitting it, such as a button: the values as they stand. Nothing
   * is validated and the form's state does not change.
   */
  actionEvent(): { values: JsonObject } {
    return { values: structuredClone(this.getValues()) };
  }

  // ---- conditions ---------------------------------------------------------

  /** Whether a node inside the form should be shown, by its own `visibleWhen`. */
  isVisible(node: SduxNode): boolean {
    return this.condition(node.props?.visibleWhen)?.matches(this.getValues()) ?? true;
  }

  /** Whether a node inside the form should be interactive, by its own `enabledWhen`. */
  isEnabled(node: SduxNode): boolean {
    return this.condition(node.props?.enabledWhen)?.matches(this.getValues()) ?? true;
  }

  /** Whether a field is shown, taking conditional ancestors into account. */
  isFieldVisible(name: string): boolean {
    const values = this.getValues();
    return this.fields.get(name)?.visible.every((condition) => condition.matches(values)) ?? false;
  }

  /** Whether the schema currently requires this field. Drives the "required" marker. */
  isRequired(name: string): boolean {
    if (!this.schema || this.values.get(name) === undefined || this.values.get(name) === '') {
      return this.clientErrorKeywords.get(name) === 'required';
    }
    // Filled in: ask what would happen without it.
    const without: JsonObject = {};
    for (const [other, value] of this.values) {
      if (other !== name && value !== undefined && value !== '') setPath(without, other, value);
    }
    return this.schema.validate(without).some((issue) => issue.keyword === 'required' && issue.path.join('.') === name);
  }

  // ---- errors -------------------------------------------------------------

  private clientErrorKeywords = new Map<string, string>();

  /** The error to display for a field right now, if any. */
  errorFor(name: string): string | undefined {
    const fromExtension = this.serverErrors.get(name);
    if (fromExtension !== undefined) return fromExtension;
    return this.submitted || this.touched.has(name) ? this.clientErrors.get(name) : undefined;
  }

  /** An error that belongs to the form as a whole, or to a field that is not on screen. */
  get formError(): string | undefined {
    if (this.serverFormError !== undefined) return this.serverFormError;
    return this.submitted && this.strayErrors.length > 0 ? this.strayErrors.join(' ') : undefined;
  }

  /** True while the extension is handling a submit. Disable the submit control. */
  get pending(): boolean {
    return this.busy;
  }

  /** True when declarative validation passes for everything the user can see. */
  get valid(): boolean {
    return this.clientErrors.size === 0 && this.strayErrors.length === 0;
  }

  private revalidate(): void {
    this.clientErrors = new Map();
    this.clientErrorKeywords = new Map();
    this.strayErrors = [];
    if (!this.schema) return;
    for (const issue of this.schema.validate(this.getValues())) {
      // Attribute the issue to the nearest enclosing field: `tags.0` belongs to field `tags`.
      let name: string | undefined;
      for (let length = issue.path.length; length > 0 && name === undefined; length--) {
        const candidate = issue.path.slice(0, length).join('.');
        if (this.fields.has(candidate)) name = candidate;
      }
      if (name === undefined) {
        const where = issue.path.join('.');
        this.strayErrors.push(where ? `${where}: ${issue.message}` : issue.message);
      } else if (this.isFieldVisible(name) && !this.clientErrors.has(name)) {
        this.clientErrors.set(name, issue.message);
        this.clientErrorKeywords.set(name, issue.keyword);
      }
    }
  }

  // ---- submit -------------------------------------------------------------

  /**
   * Validate and, if clean, mark the form pending. Returns the event payload
   * for the form's `onSubmit` action, or undefined when errors must be fixed first.
   */
  beginSubmit(): { values: JsonObject } | undefined {
    if (this.busy) return undefined;
    this.submitted = true;
    this.revalidate();
    if (!this.valid) {
      this.emit();
      return undefined;
    }
    this.busy = true;
    this.serverErrors.clear();
    this.serverFormError = undefined;
    this.emit();
    return { values: structuredClone(this.getValues()) };
  }

  /**
   * Apply what the `onSubmit` action returned: nothing or `{ ok: true }` for
   * success, or `{ errors: { field: message }, formError }`.
   * Returns true if the extension accepted the submission.
   */
  endSubmit(result: unknown): boolean {
    this.busy = false;
    const stray: string[] = [];
    if (isObject(result)) {
      if (isObject(result.errors)) {
        for (const [name, message] of Object.entries(result.errors)) {
          if (typeof message !== 'string') continue;
          if (this.fields.has(name) && this.isFieldVisible(name)) this.serverErrors.set(name, message);
          else stray.push(name ? `${name}: ${message}` : message);
        }
      }
      if (typeof result.formError === 'string') stray.unshift(result.formError);
    }
    this.serverFormError = stray.length > 0 ? stray.join(' ') : undefined;
    const accepted = this.serverErrors.size === 0 && stray.length === 0 && !(isObject(result) && result.ok === false);
    this.emit();
    return accepted;
  }

  /** The submit could not be delivered (timeout, extension unloaded...). */
  failSubmit(message: string): void {
    this.busy = false;
    this.serverFormError = message;
    this.emit();
  }

  // ---- change notification ------------------------------------------------

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    this.snapshot = undefined;
    this.revalidate();
    this.emit();
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener();
  }
}
