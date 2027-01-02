import { standardDefinitions } from '@sduxio/components';
import { compileAsk, isAction, type AnyAskDefinition, type AnyComponentDefinition, type AnyMethodDefinition, type Json, type JsonObject, type RpcError, type SduxNode, type Transport } from '@sduxio/core';
import { TEST_TRANSPORT, connect, type SduxExtension } from '@sduxio/core/extension';
import {
  FormController,
  createHost,
  type AskState,
  type ExtensionManifest,
  type HostMethodHandler,
  type HostOptions,
  type LinkTarget,
  type OverlayState,
  type RouteOutcome,
  type SduxHost,
} from '@sduxio/core/host';
import { createMemoryTransportPair } from '@sduxio/core/testing';

// ---- what a test describes ------------------------------------------------

/** The parts of a manifest a test may set. Where the extension runs from is the harness's business. */
export type TestManifest = Omit<ExtensionManifest, 'id' | 'entry' | 'script' | 'integrity' | 'network'>;

/** An extension to run inside the test portal. Give `start` or `load`. */
export interface TestExtension {
  /** Its id, as a portal would register it. */
  id: string;
  /** The rest of its manifest: mount, requires, permits, methods, tokens. */
  manifest?: TestManifest;
  /**
   * The extension's code, as a function of the connection. Write the
   * extension so its entry file is `connect().then(start)`, and tests can
   * pass the same `start` here.
   */
  start?: (ext: SduxExtension) => unknown;
  /**
   * Run the extension's entry file as it is: `() => import('../src/main')`.
   * Its own `connect()` is given the test portal's channel. The file must
   * call `connect()` while it loads, and a module only loads once per test
   * file unless the test runner's module cache is reset.
   */
  load?: () => unknown;
}

export interface TestPortalOptions {
  /** The extension under test. */
  extension: TestExtension;
  /** Other extensions it works with: stand-ins for the ones it embeds, calls or is embedded by. */
  others?: TestExtension[];
  /** Surfaces the portal offers. Default `['main']`; the first is the one `portal.screen` reads. */
  surfaces?: string[];
  /** The component contracts the portal offers. Default: the standard ones from `@sduxio/components`. */
  components?: AnyComponentDefinition[];
  /** Portal methods the extension may call, by name: `{ 'portal.getUser': () => ({ name: 'Ada' }) }`. More can be added with `portal.host.expose`. */
  methods?: Record<string, HostMethodHandler>;
  /** What the test portal answers when asked with `ext.portal.ask`. The test gives each answer: see `portal.ask`. */
  asks?: AnyAskDefinition[];
  /** Anything else `createHost` takes, e.g. `tokens` or `metadata`. */
  host?: Partial<HostOptions>;
  /** How long `find`, `waitFor` and their like wait before failing. Default 1000 ms. */
  timeoutMs?: number;
}

/** What to look for in a tree: text (see `TestScreen.all`), or a node's id, type and props. */
export type NodeQuery = string | RegExp | { id?: string; type?: string; text?: string | RegExp; props?: JsonObject };

export interface WaitOptions {
  timeoutMs?: number;
}

/** A node of the tree as it stood when it was found. Query again after anything that changes the tree. */
export interface TestNode {
  readonly node: SduxNode;
  readonly type: string;
  readonly id: string | undefined;
  readonly props: JsonObject;
  /** The extension the node belongs to: inside an embedded partial, that partial's owner. */
  readonly owner: string;
  /** The nodes below it, as they are now: it follows the tree as a slot fills or a list grows. */
  readonly within: TestScreen;
  /** Fire the action in `prop`, as the portal would on a user event. Resolves to what the handler returned. */
  fire(prop: string, event?: Json): Promise<Json>;
  /** `fire('onClick')`. Inside a form the event carries the form's values, as it does in a portal. */
  click(): Promise<Json>;
  /**
   * Follow the link in `prop` (default `href`): the portal goes there if it is a place in the portal. Resolves to where it led.
   * A link to a page of an extension that is not there is drawn as text, so it is `missing` and goes nowhere.
   */
  follow(prop?: string): Promise<LinkTarget>;
}

/** One `sdux.form`, driven the way a portal drives it: values are checked against its schema before anything is sent. */
export interface TestForm {
  readonly node: SduxNode;
  /** The names of its fields. */
  readonly fields: string[];
  /** Type into one field. */
  set(name: string, value: Json | undefined): TestForm;
  /** Type into several. */
  fill(values: JsonObject): TestForm;
  /** The values as they would be submitted. */
  values(): JsonObject;
  /** The message shown under a field, if any. Shown once the user has left the field or tried to submit. */
  error(name: string): string | undefined;
  /** Every field with a message showing. */
  errors(): Record<string, string>;
  /** The message shown for the form as a whole. */
  readonly formError: string | undefined;
  isVisible(name: string): boolean;
  isRequired(name: string): boolean;
  /**
   * Press submit. `sent` is false when the portal's own checks stopped it:
   * nothing reached the extension, and `errors()` says why. Otherwise
   * `accepted` is whether the extension took the values.
   */
  submit(): Promise<{ sent: boolean; accepted: boolean; result?: Json }>;
}

/** A tree on screen, and ways to find things in it. Every call reads the tree as it is now. */
export interface TestScreen {
  /** The tree, or undefined when nothing is drawn. */
  readonly tree: SduxNode | undefined;
  /**
   * Every node that matches. A string or regular expression is looked for in
   * the node's own props, at any depth: a button's label, a table's cell.
   * A string must be the whole text; use a regular expression for part of it.
   */
  all(query: NodeQuery): TestNode[];
  /** The one node that matches. Throws, showing the tree, if there is none or more than one. */
  get(query: NodeQuery): TestNode;
  /** The one node that matches, or undefined. Throws if there is more than one. */
  query(query: NodeQuery): TestNode | undefined;
  /** `get`, waiting for the node to appear. */
  find(query: NodeQuery, options?: WaitOptions): Promise<TestNode>;
  /** Whether anything matches. */
  has(query: NodeQuery): boolean;
  /** The form that matches, or the only form on screen. */
  form(query?: NodeQuery): TestForm;
  /** The tree as indented text, for a failing test's message or a snapshot. */
  print(): string;
}

export interface TestOverlay extends OverlayState {
  /** Its content. */
  readonly screen: TestScreen;
  /** Close it as the user would, with the portal's own close button. */
  dismiss(): void;
}

/** Something the extension asked the portal for, still waiting. The test is the user. */
export interface TestAsk extends AskState {
  readonly params: Json | undefined;
  /** Answer it. Throws if the value does not fit the contract, as a real portal's own picker never should. */
  answer(value: Json): void;
  /** Close it without an answer. */
  dismiss(): void;
}

export interface TestPortal {
  /** The real host underneath, for anything this interface does not cover. */
  readonly host: SduxHost;
  /** Go to a URL, as the address bar would. Resolves once the owner has handled the route. */
  goto(url: string, options?: { state?: Json }): Promise<RouteOutcome>;
  /** Start an extension without going anywhere, and wait for its code to finish starting. Default: the one under test. */
  load(id?: string): Promise<void>;
  /** Where the portal is. */
  readonly url: string | undefined;
  /** Everywhere it has been, oldest first. */
  readonly history: string[];
  /** How the last route ended: its status, title, breadcrumbs and message. */
  readonly outcome: RouteOutcome | undefined;
  /** What the page's owner has drawn on the first surface. */
  readonly screen: TestScreen;
  /** What an extension has drawn on a surface. Default extension: the page's owner. */
  surface(name: string, extensionId?: string): TestScreen;
  /** The overlays that are open, oldest first. */
  overlays(): TestOverlay[];
  /** The only open overlay. Throws if there is none or several. */
  overlay(): TestOverlay;
  /** The asks waiting for an answer, oldest first. */
  asks(): TestAsk[];
  /** The only ask waiting. Throws if there is none or several. */
  ask(): TestAsk;
  /**
   * Show one of the extension's partials the way another extension would
   * embed it, and wait for it to settle. `route` is the partial's route as
   * the extension registered it. `as` is the embedding extension's id, which
   * the partial's `permits` must allow (default `embedder`); `of` is the
   * partial's owner (default: the extension under test).
   * `screen.tree.props.status` says how it ended.
   */
  embed(route: string, options?: { as?: string; of?: string }): Promise<TestScreen>;
  /** Call a method the extension offers, as the portal. */
  call(method: string | AnyMethodDefinition, params?: Json): Promise<Json>;
  /** The connection of an extension given by `start`, once it has started. Default: the one under test. */
  extension(id?: string): SduxExtension | undefined;
  /** What extensions have asked the portal to tell the user. */
  readonly notifications: { extensionId: string; message: string; level: string; title?: string }[];
  /** Links and navigation requests that led out of the portal. They are recorded, not followed. */
  readonly external: { extensionId: string; url: string }[];
  /** What extensions sent that the host refused: an unknown component, a bad prop, a call they are not permitted. A healthy extension causes none. */
  readonly violations: { extensionId: string; method: string; error: RpcError }[];
  /** Wait until `check` returns without throwing, and return what it returned. */
  waitFor<T>(check: () => T | Promise<T>, options?: WaitOptions): Promise<T>;
  /** Unload everything. Call it after each test. */
  close(): void;
}

// ---- reading a tree -------------------------------------------------------

const describeQuery = (query: NodeQuery): string => (typeof query === 'string' ? JSON.stringify(query) : query instanceof RegExp ? String(query) : JSON.stringify(query, (_key, value: unknown) => (value instanceof RegExp ? String(value) : value)));

function holdsText(value: unknown, wanted: string | RegExp): boolean {
  if (typeof value === 'string') return typeof wanted === 'string' ? value === wanted : wanted.test(value);
  if (Array.isArray(value)) return value.some((item) => holdsText(item, wanted));
  if (typeof value === 'object' && value !== null && !isAction(value)) return Object.values(value).some((item) => holdsText(item, wanted));
  return false;
}

function matches(node: SduxNode, query: NodeQuery): boolean {
  if (typeof query === 'string' || query instanceof RegExp) return holdsText(node.props ?? {}, query);
  if (query.id !== undefined && node.id !== query.id) return false;
  if (query.type !== undefined && node.type !== query.type) return false;
  if (query.text !== undefined && !holdsText(node.props ?? {}, query.text)) return false;
  for (const [key, value] of Object.entries(query.props ?? {})) {
    if (JSON.stringify(node.props?.[key]) !== JSON.stringify(value)) return false;
  }
  return true;
}

function printNode(node: SduxNode, depth: number, lines: string[]): void {
  const props = Object.entries(node.props ?? {})
    .map(([key, value]) => `${key}=${isAction(value) ? '<action>' : JSON.stringify(value)}`)
    .join(' ');
  lines.push(`${'  '.repeat(depth)}${node.type}${node.id === undefined ? '' : `#${node.id}`}${props ? ` ${props}` : ''}`);
  for (const child of node.children ?? []) printNode(child, depth + 1, lines);
}

interface Placed {
  node: SduxNode;
  owner: string;
  /** Where it stands: which child of which child, from the top of the tree searched. */
  path: number[];
  /** The form it stands in, if any, and that form's owner. */
  form?: { node: SduxNode; owner: string };
}

/** Every node at or below `root`, with whose it is. Below a filled partial, everything is the partial owner's. */
function walk(root: SduxNode, owner: string, form: Placed['form'], out: Placed[], includeRoot: boolean, path: number[] = []): Placed[] {
  if (includeRoot) out.push({ node: root, owner, path, ...(form ? { form } : {}) });
  let inner = owner;
  let innerForm = form;
  if (root.type === 'sdux.partial' && typeof root.props?.extension === 'string') {
    inner = root.props.extension;
    innerForm = undefined;
  } else if (root.type === 'sdux.form') {
    innerForm = { node: root, owner };
  }
  (root.children ?? []).forEach((child, index) => walk(child, inner, innerForm, out, true, [...path, index]));
  return out;
}

// ---- the portal -----------------------------------------------------------

/**
 * A portal for tests: a real host, with the extension running in the same
 * process. Everything the extension sends is validated as a portal would
 * validate it, and its routes, actions, forms, partials, overlays, grants
 * and method contracts behave as they do in a browser. What is missing is
 * only what a browser adds: the sandbox, and pixels.
 */
export function createTestPortal(options: TestPortalOptions): TestPortal {
  const timeoutMs = options.timeoutMs ?? 1_000;
  const declared = [options.extension, ...(options.others ?? [])];
  const byId = new Map(declared.map((extension) => [extension.id, extension]));
  if (byId.size !== declared.length) throw new Error('Two test extensions have the same id');
  for (const extension of declared) {
    if ((extension.start === undefined) === (extension.load === undefined)) throw new Error(`Test extension "${extension.id}" needs a start function or a load function, and not both`);
  }

  const connections = new Map<string, SduxExtension>();
  /** Settles when an extension's own code has finished starting; rejects with what it threw. */
  const boots = new Map<string, Promise<void>>();
  /** One entry file at a time: each takes the channel left for it while it loads. */
  let loading: Promise<unknown> = Promise.resolve();
  let closed = false;

  const boot = async (id: string, transport: Transport): Promise<void> => {
    const extension = byId.get(id)!;
    if (extension.start) {
      const ext = await connect({ transport });
      connections.set(id, ext);
      await extension.start(ext);
      return;
    }
    const turn = loading.then(async () => {
      const scope = globalThis as { [TEST_TRANSPORT]?: () => Transport | undefined };
      let taken = false;
      scope[TEST_TRANSPORT] = () => (taken ? undefined : ((taken = true), transport));
      try {
        await extension.load!();
        if (!taken) throw new Error(`Test extension "${id}": its entry file did not call connect() while it loaded. Was it already imported in this test file?`);
      } finally {
        delete scope[TEST_TRANSPORT];
      }
    });
    loading = turn.catch(() => undefined);
    await turn;
  };

  const host = createHost({
    surfaces: options.surfaces ?? ['main'],
    components: options.components ?? standardDefinitions,
    heartbeat: false,
    rateLimit: false,
    overlays: { dialog: true, aside: true },
    ...options.host,
    connector: async (manifest) => {
      const [hostSide, extensionSide] = createMemoryTransportPair();
      const started = boot(manifest.id, extensionSide);
      // `load` and `goto` report it. An extension that failed before it connected would otherwise be waited for forever.
      started.catch(() => host.unload(manifest.id, 'failed to start'));
      boots.set(manifest.id, started);
      return {
        transport: hostSide,
        dispose() {
          hostSide.close();
          extensionSide.close();
          connections.delete(manifest.id);
        },
      };
    },
  });
  for (const [method, handler] of Object.entries(options.methods ?? {})) host.expose(method, handler);
  const waiting = new Map<string, TestAsk>();
  host.on('askClosed', ({ id }) => void waiting.delete(id));
  for (const definition of options.asks ?? []) {
    const contract = compileAsk(definition);
    host.answer(
      definition,
      (params, { askedBy }) =>
        new Promise((resolve) => {
          const state = host.asks().find((ask) => ask.askedBy === askedBy)!;
          waiting.set(state.id, {
            ...state,
            params,
            answer(value) {
              try {
                contract.checkResult(value);
              } catch (error) {
                throw new Error(`That is not an answer to "${definition.name}": ${String((error as Error).cause)}`);
              }
              resolve(value);
            },
            dismiss: () => resolve(undefined),
          });
        }),
    );
  }
  const register = (id: string, manifest: TestManifest = {}) => host.register({ ...manifest, id, script: `https://${id}.test/extension.js` });
  for (const extension of declared) register(extension.id, extension.manifest);

  const history: string[] = [];
  const notifications: TestPortal['notifications'] = [];
  const external: TestPortal['external'] = [];
  const violations: TestPortal['violations'] = [];
  /** Navigations extensions asked for that are still on their way. */
  const moving = new Set<Promise<unknown>>();
  let outcome: RouteOutcome | undefined;

  host.on('route', ({ url }) => void history.push(url));
  host.on('routed', (result) => void (outcome = result));
  host.on('notify', (event) => void notifications.push(event));
  host.on('violation', (event) => void violations.push(event));
  // What `bindHistory` does in a portal: an extension asks, and the portal goes.
  host.on('navigate', ({ extensionId, target, state }) => {
    if (target.kind === 'external') return void external.push({ extensionId, url: target.url });
    if (target.kind === 'invalid') return;
    const going = host.navigate(target.url, state === undefined ? {} : { state }).catch(() => undefined);
    moving.add(going);
    void going.finally(() => moving.delete(going));
  });

  /** Let everything already set in motion finish: navigations asked for, and extensions still starting. */
  const settle = async (): Promise<void> => {
    while (moving.size > 0) await Promise.all([...moving]);
    await Promise.all([...boots.values()]);
  };
  /** Do something that may start extensions; if one failed to start, that is what went wrong, whatever else did. */
  const starting = async <T>(work: () => Promise<T>): Promise<T> => {
    let result: T;
    try {
      result = await work();
    } catch (error) {
      await settle();
      throw error;
    }
    await settle();
    return result;
  };

  const waitFor = async <T>(check: () => T | Promise<T>, wait: WaitOptions = {}): Promise<T> => {
    const deadline = Date.now() + (wait.timeoutMs ?? timeoutMs);
    for (;;) {
      try {
        return await check();
      } catch (error) {
        if (Date.now() >= deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    }
  };

  const controllers = new Map<string, FormController>();

  const makeForm = (surfaceKey: string, placed: Pick<Placed, 'node' | 'owner'>, read: () => Pick<Placed, 'node' | 'owner'> | undefined): TestForm => {
    const key = `${surfaceKey}|${placed.owner}|${placed.node.id ?? ''}`;
    let controller = controllers.get(key);
    if (controller) controller.sync(placed.node);
    else controllers.set(key, (controller = new FormController(placed.node, { components: host.components })));
    const form: TestForm = {
      node: placed.node,
      get fields() {
        return controller.fieldNames;
      },
      set(name, value) {
        if (!controller.fieldNames.includes(name)) throw new Error(`The form has no field "${name}". It has: ${controller.fieldNames.join(', ') || 'none'}`);
        controller.setValue(name, value);
        controller.touch(name);
        return form;
      },
      fill(values) {
        for (const [name, value] of Object.entries(values)) form.set(name, value);
        return form;
      },
      values: () => controller.getValues(),
      error: (name) => controller.errorFor(name),
      errors: () => Object.fromEntries(controller.fieldNames.flatMap((name) => (controller.errorFor(name) === undefined ? [] : [[name, controller.errorFor(name)!]]))),
      get formError() {
        return controller.formError;
      },
      isVisible: (name) => controller.isFieldVisible(name),
      isRequired: (name) => controller.isRequired(name),
      async submit() {
        const payload = controller.beginSubmit();
        if (!payload) return { sent: false, accepted: false };
        const action = placed.node.props?.onSubmit;
        if (!isAction(action)) return { sent: true, accepted: controller.endSubmit(null) };
        let result: Json;
        try {
          result = await host.invoke(placed.owner, action, payload);
        } catch (error) {
          controller.failSubmit(`Could not submit: ${(error as Error).message}`);
          throw error;
        }
        const accepted = controller.endSubmit(result);
        await settle();
        // The extension may have drawn the form again while handling it.
        const now = read();
        if (now) controller.sync(now.node);
        return { sent: true, accepted, result };
      },
    };
    return form;
  };

  /** `root()` gives the tree and whose it is; `inside` leaves the root itself out of what is searched. */
  const makeScreen = (surfaceKey: string, root: () => { tree: SduxNode; owner: string; form?: Placed['form'] } | undefined, inside = false): TestScreen => {
    const placedNodes = (): Placed[] => {
      const top = root();
      return top ? walk(top.tree, top.owner, top.form, [], !inside) : [];
    };
    const wrap = (placed: Placed): TestNode => {
      const fire = async (prop: string, event?: Json): Promise<Json> => {
        const action = placed.node.props?.[prop];
        if (!isAction(action)) throw new Error(`${placed.node.type}${placed.node.id ? `#${placed.node.id}` : ''} has no action in "${prop}"`);
        const result = await host.invoke(placed.owner, action, event ?? null);
        await settle();
        return result;
      };
      return {
        node: placed.node,
        type: placed.node.type,
        id: placed.node.id,
        props: placed.node.props ?? {},
        owner: placed.owner,
        // What is below it now, not when it was found: a slot fills, a list grows.
        within: makeScreen(
          surfaceKey,
          () => {
            const now = placedNodes().find((other) => other.path.join('.') === placed.path.join('.'));
            return now && now.node.type === placed.node.type && now.node.id === placed.node.id ? { tree: now.node, owner: now.owner, ...(now.form ? { form: now.form } : {}) } : undefined;
          },
          true,
        ),
        fire,
        async click() {
          if (placed.node.props?.disabled === true) throw new Error(`${placed.node.type}${placed.node.id ? `#${placed.node.id}` : ''} is disabled`);
          // Inside a form, a button's action carries the values as they stand.
          const form = placed.form ? makeForm(surfaceKey, placed.form, () => undefined) : undefined;
          return fire('onClick', form ? { values: form.values() } : null);
        },
        async follow(prop = 'href') {
          const to = placed.node.props?.[prop];
          if (typeof to !== 'string') throw new Error(`${placed.node.type}${placed.node.id ? `#${placed.node.id}` : ''} has no link in "${prop}"`);
          let target = host.resolveLink(placed.owner, to);
          // A page of another extension's: find out where it is, as the portal does when it draws the link.
          if (target.kind === 'pending') target = await starting(() => host.findLink(target.url));
          if (target.kind === 'external') external.push({ extensionId: placed.owner, url: target.url });
          else if (target.kind === 'internal') {
            await host.navigate(target.url);
            await settle();
          }
          return target;
        },
      };
    };
    const found = (query: NodeQuery): Placed[] => placedNodes().filter(({ node }) => matches(node, query));
    const screen: TestScreen = {
      get tree() {
        return root()?.tree;
      },
      all: (query) => found(query).map(wrap),
      get(query) {
        const list = found(query);
        if (list.length === 1) return wrap(list[0]!);
        throw new Error(`${list.length === 0 ? 'Nothing matches' : `${list.length} nodes match`} ${describeQuery(query)}. On screen:\n${screen.print()}`);
      },
      query(query) {
        const list = found(query);
        if (list.length > 1) throw new Error(`${list.length} nodes match ${describeQuery(query)}. On screen:\n${screen.print()}`);
        return list[0] ? wrap(list[0]) : undefined;
      },
      find: (query, wait) => waitFor(() => screen.get(query), wait),
      has: (query) => found(query).length > 0,
      form(query) {
        const forms = placedNodes().filter(({ node }) => node.type === 'sdux.form' && (query === undefined || matches(node, query)));
        if (forms.length !== 1) throw new Error(`${forms.length === 0 ? 'No form' : `${forms.length} forms`}${query === undefined ? '' : ` matching ${describeQuery(query)}`}. On screen:\n${screen.print()}`);
        const placed = forms[0]!;
        return makeForm(surfaceKey, placed, () => placedNodes().find(({ node, owner }) => node.type === 'sdux.form' && node.id === placed.node.id && owner === placed.owner));
      },
      print() {
        const top = root();
        if (!top) return '(nothing)';
        const lines: string[] = [];
        printNode(top.tree, 0, lines);
        return lines.join('\n');
      },
    };
    return screen;
  };

  const surface = (name: string, extensionId?: string): TestScreen =>
    makeScreen(`${extensionId ?? ''}:${name}`, () => {
      const owner = extensionId ?? host.location?.extensionId;
      const tree = owner === undefined ? undefined : host.getTree(owner, name);
      return tree && owner !== undefined ? { tree, owner } : undefined;
    });

  const overlays = (): TestOverlay[] =>
    host.overlays().map((state) => ({
      ...state,
      screen: makeScreen(`overlay:${state.id}`, () => {
        const now = host.overlays().find((overlay) => overlay.id === state.id);
        return now?.tree ? { tree: now.tree, owner: now.extensionId } : undefined;
      }),
      dismiss: () => host.closeOverlay(state.id),
    }));

  /** Stand-in extensions that embed a partial for `portal.embed`, by id. */
  const embedders = new Map<string, number>();

  const portal: TestPortal = {
    host,
    async goto(url, navigation = {}) {
      return starting(() => host.navigate(url, navigation));
    },
    async load(id = options.extension.id) {
      await starting(() => host.load(id));
    },
    get url() {
      return host.location?.url;
    },
    history,
    get outcome() {
      return outcome;
    },
    screen: surface((options.surfaces ?? ['main'])[0]!),
    surface,
    overlays,
    overlay() {
      const open = overlays();
      if (open.length !== 1) throw new Error(open.length === 0 ? 'No overlay is open' : `${open.length} overlays are open`);
      return open[0]!;
    },
    asks: () => [...waiting.values()],
    ask() {
      const open = [...waiting.values()];
      if (open.length !== 1) throw new Error(open.length === 0 ? 'Nothing is being asked' : `${open.length} asks are open`);
      return open[0]!;
    },
    async embed(route, { as = 'embedder', of = options.extension.id } = {}) {
      const target = { extensionId: of };
      if (byId.has(as) && !embedders.has(as)) throw new Error(`"${as}" is one of the test's own extensions. Give embed() the id of an extension that is not declared; the harness stands in for it.`);
      if (!embedders.has(as)) {
        // What it requires is everything the owner permits it: the owner's manifest is the one under test.
        const permitted = Object.entries(host.list().find(({ manifest }) => manifest.id === target.extensionId)?.manifest.permits?.embed ?? {})
          .filter(([, who]) => who === '*' || who.includes(as))
          .map(([pattern]) => `${target.extensionId}:${pattern}`);
        byId.set(as, { id: as, start: () => undefined });
        register(as, { requires: { embed: permitted } });
        embedders.set(as, 0);
      }
      await starting(() => host.load(as));
      const slot = `slot-${embedders.set(as, embedders.get(as)! + 1).get(as)!}`;
      const name = (options.surfaces ?? ['main'])[0]!;
      await connections.get(as)!.render(name, { type: 'sdux.partial', id: slot, props: { extension: target.extensionId, route } });
      const screen = makeScreen(`embed:${as}:${slot}`, () => {
        const tree = host.getTree(as, name);
        return tree ? { tree, owner: as } : undefined;
      });
      await waitFor(() => {
        if (screen.tree?.props?.status === 'loading' || screen.tree?.props?.status === undefined) throw new Error(`The partial at ${route} is still loading`);
      });
      await settle();
      return screen;
    },
    call(method, params) {
      const call = host.call as (...args: unknown[]) => Promise<Json>;
      const rest = params === undefined ? [] : [params];
      if (typeof method !== 'string') return call.call(host, method, ...rest);
      // `storage.total`: the extension, then its method.
      const dot = method.indexOf('.');
      if (dot < 1) throw new Error(`"${method}" is not a method name: expected "<extension>.<method>"`);
      return call.call(host, method.slice(0, dot), method.slice(dot + 1), ...rest);
    },
    extension: (id = options.extension.id) => connections.get(id),
    notifications,
    external,
    violations,
    waitFor,
    close() {
      if (closed) return;
      closed = true;
      host.destroy();
    },
  };
  return portal;
}
