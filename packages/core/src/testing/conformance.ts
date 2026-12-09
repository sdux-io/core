import { connect, type SduxExtension } from '../extension';
import { createHost, type ExtensionManifest, type SduxHost } from '../host';
import type { Json, JsonObject } from '../protocol/jsonrpc';
import type { AnyComponentDefinition } from '../schema/definition';
import { compileSchema } from '../schema/json-schema';
import { isAction, type SduxAction, type SduxNode } from '../schema/node';
import { createMemoryConnector } from './memory';

/**
 * A conformance harness for renderers.
 *
 * A component definition says what an extension may send and what the portal
 * sends back. Whether a portal's renderer honours that is up to the code the
 * portal wrote, in whatever UI framework it uses. This harness checks it from
 * the outside: it runs a real host with in-process extensions, has the
 * renderer draw what they send into a DOM, operates the result the way a user
 * would, and looks at what comes back.
 *
 * It needs a DOM (a browser, jsdom, happy-dom) but no particular test runner:
 * `conformance()` returns named functions that reject when a check fails.
 *
 *     for (const check of conformance(adapter, cases, { components })) it(check.name, check.run);
 */

/** A surface the renderer has drawn into the document. */
export interface MountedSurface {
  /** The element holding everything the renderer drew for the surface. */
  container: Element;
  /** Remove it and stop listening to the host. */
  unmount(): void;
}

/**
 * How the harness operates what a renderer drew. Every method is given the
 * outermost element of one node. The defaults expect native HTML controls or
 * their ARIA roles; a renderer that draws something else overrides the
 * methods that differ.
 */
export interface ConformanceDriver {
  /** The outermost element of the node with this id. Default: `[data-sdux-id="…"]`. */
  find(container: Element, id: string): Element | null;
  /** Whether the user can see the node. Default: it exists and nothing around it is `hidden`. */
  visible(element: Element | null): boolean;
  /** Whether the user can operate the node. Default: not `disabled`, and nothing around it is `inert`. */
  enabled(element: Element): boolean;
  /** What a field shows: its text, or for a checkbox whether it is ticked. */
  value(element: Element): string | boolean;
  /** Press a button or follow a link. */
  click(element: Element): void | Promise<void>;
  /** Replace a field's text and leave the field. */
  fill(element: Element, text: string): void | Promise<void>;
  /** Pick the option with this value. */
  choose(element: Element, value: string): void | Promise<void>;
  /** Tick or untick a checkbox. */
  toggle(element: Element): void | Promise<void>;
  /** Submit a form the way its own submit control does. */
  submit(element: Element): void | Promise<void>;
  /** Pick the tab with this label. */
  selectTab(element: Element, label: string): void | Promise<void>;
  /** Pick a data row of a table, counting from 0 and leaving out the header. */
  selectRow(element: Element, index: number): void | Promise<void>;
}

/** What a portal supplies to have its renderer checked. */
export interface RendererAdapter {
  /**
   * Draw the `main` surface of one extension into the document, and keep it
   * up to date as the host reports changes, exactly as the portal would.
   */
  mount(host: SduxHost, extensionId: string): MountedSurface | Promise<MountedSurface>;
  /** Resolve once the renderer has drawn everything it has been told. Default: a short wait. */
  settle?(): Promise<void>;
  /** Replacements for the default ways of finding and operating what was drawn. */
  driver?: Partial<ConformanceDriver>;
}

/** What a case works with. */
export interface ConformanceContext {
  readonly host: SduxHost;
  /** The extension whose surface is on screen. Its id is `page`. */
  readonly page: SduxExtension;
  /** A second extension, `other`, which `page` may embed partials of. */
  readonly other: SduxExtension;
  readonly container: Element;
  readonly driver: ConformanceDriver;
  /** Render a tree to the surface and wait for it to be drawn. */
  render(tree: SduxNode): Promise<void>;
  /** Merge props into one node and wait for it to be drawn. */
  update(id: string, props: JsonObject): Promise<void>;
  /** Have `other` serve a partial at `route`. Any route it was given nothing for is not found. */
  partial(route: string, tree: SduxNode): void;
  /**
   * An action of `page` (or of `other`) to put in a tree. Every event it
   * receives is recorded under `name` and checked against the event schema of
   * the component that carries it. `result` is what the handler returns.
   */
  action(name: string, options?: { owner?: 'page' | 'other'; result?: Json | ((event: Json) => Json | Promise<Json>) }): SduxAction;
  /** The events an action has received so far, oldest first. */
  events(name: string): Json[];
  /** Wait until an action has received `count` events (default 1) and return the last. */
  fired(name: string, count?: number): Promise<Json>;
  /** The element of a node. Fails if it was not drawn. */
  node(id: string): Element;
  /** The text of a node, or of the whole surface. */
  text(id?: string): string;
  /** Whether a node is drawn and visible. */
  visible(id: string): boolean;
  /** Wait for the host, the extensions and the renderer to come to rest. */
  settle(): Promise<void>;
  /** Wait until `check` returns true; fail with `message` if it does not within a second. */
  eventually(check: () => boolean, message: string): Promise<void>;
  /** Fail with `message` unless `condition` holds. */
  check(condition: unknown, message: string): void;
}

export interface ConformanceCase {
  /** What the renderer must do, as a sentence starting with the component: `sdux.button reports a click`. */
  name: string;
  run(context: ConformanceContext): Promise<void>;
}

export interface ConformanceOptions {
  /** The portal's component list, as given to `createHost`. Event payloads are checked against the definitions in it. */
  components: readonly (string | AnyComponentDefinition)[];
  /** Names of cases to leave out, e.g. for a component this portal does not offer. */
  skip?: readonly string[];
}

export interface ConformanceCheck {
  name: string;
  /** Rejects with an Error saying what the renderer did wrong. */
  run(): Promise<void>;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const within = (element: Element, selector: string): Element | null => (element.matches(selector) ? element : element.querySelector(selector));

function need<T extends Element>(found: Element | null, what: string, method: keyof ConformanceDriver, element: Element): T {
  if (found) return found as T;
  throw new Error(
    `found no ${what} in <${element.tagName.toLowerCase()} data-sdux-type="${element.getAttribute('data-sdux-type') ?? ''}">; ` +
      `if this renderer draws it another way, give the adapter its own driver.${method}`,
  );
}

function fire(element: Element, type: string, bubbles = true): void {
  const view = element.ownerDocument.defaultView ?? globalThis;
  element.dispatchEvent(new (view as typeof globalThis).Event(type, { bubbles }));
}

/** Set a control's value through the element's own setter, as typing does, so a framework that tracks the value notices. */
function setValue(control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control), 'value')?.set;
  if (setter) setter.call(control, value);
  else control.value = value;
}

/** The default driver: native HTML controls, or elements with the matching ARIA role. */
export const domDriver: ConformanceDriver = {
  find: (container, id) => container.querySelector(`[data-sdux-id="${id.replace(/["\\]/g, '\\$&')}"]`),

  visible(element) {
    for (let current = element; current; current = current.parentElement) {
      if (current.hasAttribute('hidden') || (current as HTMLElement).style?.display === 'none') return false;
    }
    return element !== null;
  },

  enabled(element) {
    const control = within(element, 'button, input, select, textarea, a, [role="button"]') ?? element;
    if ((control as HTMLButtonElement).disabled === true || control.getAttribute('aria-disabled') === 'true') return false;
    for (let current: Element | null = element; current; current = current.parentElement) {
      if (current.hasAttribute('inert') || (current as HTMLElement).inert === true) return false;
    }
    return true;
  },

  value(element) {
    const control = need<HTMLInputElement>(within(element, 'input, textarea, select'), 'input, textarea or select', 'value', element);
    return control.type === 'checkbox' ? control.checked : control.value;
  },

  click(element) {
    need<HTMLElement>(within(element, 'button, a, [role="button"], [role="link"]'), 'button or link', 'click', element).click();
  },

  fill(element, text) {
    const control = need<HTMLInputElement>(within(element, 'input, textarea'), 'input or textarea', 'fill', element);
    control.focus();
    setValue(control, text);
    fire(control, 'input');
    fire(control, 'change');
    if (control.ownerDocument.activeElement === control) control.blur();
    else {
      fire(control, 'blur', false);
      fire(control, 'focusout');
    }
  },

  choose(element, value) {
    const control = need<HTMLSelectElement>(within(element, 'select'), 'select', 'choose', element);
    setValue(control, value);
    fire(control, 'input');
    fire(control, 'change');
  },

  toggle(element) {
    need<HTMLElement>(within(element, 'input[type="checkbox"], [role="checkbox"], [role="switch"]'), 'checkbox', 'toggle', element).click();
  },

  submit(element) {
    const form = need<HTMLFormElement>(within(element, 'form'), 'form', 'submit', element);
    const button = form.querySelector<HTMLElement>('button[type="submit"], input[type="submit"]');
    if (button) button.click();
    else form.requestSubmit();
  },

  selectTab(element, label) {
    const tabs = [...element.querySelectorAll<HTMLElement>('[role="tab"]')];
    need<HTMLElement>(tabs.find((tab) => tab.textContent?.trim() === label) ?? null, `tab labelled "${label}"`, 'selectTab', element).click();
  },

  selectRow(element, index) {
    const cells = 'td, [role="cell"], [role="gridcell"]';
    const rows = [...element.querySelectorAll<HTMLElement>('tr, [role="row"]')].filter((row) => row.querySelector(cells));
    need<HTMLElement>(rows[index] ?? null, `data row ${index}`, 'selectRow', element).click();
  },
};

interface Recorded {
  action: SduxAction;
  events: Json[];
}

const grants: Record<string, Partial<ExtensionManifest>> = {
  page: { requires: { embed: ['other:*'] } },
  other: { permits: { embed: { '/*': ['page'] } } },
};

async function runCase(adapter: RendererAdapter, test: ConformanceCase, options: ConformanceOptions): Promise<void> {
  const driver: ConformanceDriver = { ...domDriver, ...adapter.driver };
  const settle = async () => {
    await sleep(5);
    await (adapter.settle ? adapter.settle() : sleep(10));
  };
  const check: (condition: unknown, message: string) => asserts condition = (condition, message) => {
    if (!condition) throw new Error(`${test.name}: ${message}`);
  };

  const extensions: Record<string, SduxExtension> = {};
  const host = createHost({
    surfaces: ['main'],
    heartbeat: false,
    components: options.components,
    connector: createMemoryConnector(async (transport, manifest) => {
      extensions[manifest.id] = await connect({ transport });
    }),
  });
  let mounted: MountedSurface | undefined;
  try {
    for (const id of ['page', 'other']) {
      host.register({ id, script: `https://${id}.example.com/extension.js`, ...grants[id] });
      await host.load(id);
    }
    for (let waited = 0; !(extensions.page && extensions.other); waited += 5) {
      check(waited < 1000, 'the test extensions did not start');
      await sleep(5);
    }
    const page = extensions.page;
    const other = extensions.other;
    mounted = await adapter.mount(host, 'page');
    const container = mounted.container;

    const partials = new Map<string, SduxNode>();
    other.partial('/*', ({ params }) => partials.get(`/${params['*']}`) ?? { notFound: true });

    const recorded = new Map<string, Recorded>();
    const names = new Map<string, string>();
    /** Which component and prop carry each action, so its events can be checked against that component's contract. */
    const carriers = new Map<string, { type: string; prop: string }>();
    const problems: string[] = [];

    const track = (tree: SduxNode): SduxNode => {
      const walk = (node: SduxNode) => {
        for (const [prop, value] of Object.entries(node.props ?? {})) {
          if (!isAction(value)) continue;
          const name = names.get(value.$action);
          if (name !== undefined) carriers.set(name, { type: node.type, prop });
        }
        node.children?.forEach(walk);
      };
      walk(tree);
      return tree;
    };

    const eventually: ConformanceContext['eventually'] = async (test_, message) => {
      for (let waited = 0; !test_(); waited += 15) {
        check(waited < 1000, message);
        await settle();
      }
    };

    const context: ConformanceContext = {
      host,
      page,
      other,
      container,
      driver,
      settle,
      eventually,
      check,
      async render(tree) {
        await page.render('main', track(tree));
        await settle();
      },
      async update(id, props) {
        await page.update('main', id, props);
        await settle();
      },
      partial(route, tree) {
        partials.set(route, track(tree));
      },
      action(name, { owner = 'page', result = null } = {}) {
        const existing = recorded.get(name);
        if (existing) return existing.action;
        const events: Json[] = [];
        const action = (owner === 'page' ? page : other).action((event: Json) => {
          events.push(event);
          const carrier = carriers.get(name);
          const schema = carrier && host.components.definition(carrier.type)?.events?.[carrier.prop];
          const issue = schema === undefined ? undefined : compileSchema(schema).validate(event)[0];
          if (issue) {
            const where = issue.path.length > 0 ? ` at "${issue.path.join('.')}"` : '';
            problems.push(`${carrier!.type} sent ${JSON.stringify(event)} for ${carrier!.prop}, which its definition does not allow: ${issue.message}${where}`);
          }
          return typeof result === 'function' ? result(event) : result;
        });
        names.set(action.$action, name);
        recorded.set(name, { action, events });
        return action;
      },
      events: (name) => [...(recorded.get(name)?.events ?? [])],
      async fired(name, count = 1) {
        await eventually(
          () => (recorded.get(name)?.events.length ?? 0) >= count,
          `expected "${name}" to have fired ${count === 1 ? 'once' : `${count} times`}, but it fired ${recorded.get(name)?.events.length ?? 0} times`,
        );
        const events = recorded.get(name)!.events;
        check(events.length === count, `expected "${name}" to have fired ${count === 1 ? 'once' : `${count} times`}, but it fired ${events.length} times`);
        return events[events.length - 1]!;
      },
      node(id) {
        const element = driver.find(container, id);
        check(element, `the node with id "${id}" was not drawn (looked for it with driver.find)`);
        return element;
      },
      text: (id) => (id === undefined ? container : context.node(id)).textContent ?? '',
      visible: (id) => driver.visible(driver.find(container, id)),
    };

    await test.run(context);
    await settle();
    check(problems.length === 0, problems.join('; '));
  } finally {
    mounted?.unmount();
    host.destroy();
  }
}

/**
 * Turn cases into checks of one renderer. Each check starts a fresh host with
 * two in-process extensions, mounts the renderer and runs the case. Hand them
 * to your test runner:
 *
 *     for (const check of conformance(adapter, standardConformance, { components })) it(check.name, check.run);
 */
export function conformance(adapter: RendererAdapter, cases: readonly ConformanceCase[], options: ConformanceOptions): ConformanceCheck[] {
  const skip = new Set(options.skip ?? []);
  const unknown = [...skip].filter((name) => !cases.some((test) => test.name === name));
  if (unknown.length > 0) throw new Error(`No conformance case is named ${unknown.map((name) => `"${name}"`).join(', ')}`);
  return cases.filter((test) => !skip.has(test.name)).map((test) => ({ name: test.name, run: () => runCase(adapter, test, options) }));
}
