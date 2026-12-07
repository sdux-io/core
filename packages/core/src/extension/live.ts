import { ErrorCode } from '../protocol/errors';
import type { SduxNode } from '../schema/node';
import { diffTrees, type PatchOp } from '../schema/patch';

/**
 * Live views: a surface whose tree is a function of the extension's data and
 * is rendered again whenever that data changes. Everything here runs inside
 * the extension; the portal sees ordinary renders.
 */

/** A value the extension keeps, whose changes re-render the views that read it. */
export interface State<T> {
  /** The current value. Reading it inside a view function ties that view to this state. */
  get(): T;
  /** Replace the value. Views that read it are rendered again, once, after the current task. */
  set(value: T): void;
  /** Replace the value with one computed from the current one. Return a new object rather than mutating. */
  update(change: (current: T) => T): void;
}

/**
 * State kept per key, such as one value per customer. A view is tied only to
 * the keys it reads, and a key that no view reads is forgotten after a while,
 * so the map holds what is on screen rather than everything ever shown.
 */
export interface StateMap<K, V> {
  /**
   * The value for `key`, made with the `initial` function the first time (or
   * the first time since it was forgotten). Reading it inside a view function
   * ties that view to this key.
   */
  get(key: K): V;
  /** Replace the value for `key`. Views that read that key are rendered again. */
  set(key: K, value: V): void;
  /** Replace the value for `key` with one computed from the current one. */
  update(key: K, change: (current: V) => V): void;
  /** Whether a value is being kept for `key`. Does not tie a view to it. */
  has(key: K): boolean;
  /** Forget `key` now. Views that read it are rendered again and get a fresh `initial` value. */
  delete(key: K): void;
  /** Forget every key. */
  clear(): void;
  /** How many keys are being kept. */
  readonly size: number;
}

export interface StateMapOptions {
  /**
   * How long a key is kept after the last view reading it has gone, in
   * milliseconds. Long enough to survive navigating away and back; the
   * default is 30 000. `Infinity` keeps keys until `delete`.
   */
  keepMs?: number;
}

/** A tree kept up to date on one surface. */
export interface LiveView {
  readonly surface: string;
  /** Render again now-ish, for data kept outside `ext.state`. */
  refresh(): void;
  /** Stop keeping the surface up to date. What is on screen stays. */
  dispose(): void;
}

interface View extends LiveView {
  build: () => SduxNode;
  reads: Set<Source>;
  /** The last tree sent, serialised, so an unchanged result is not sent again. */
  sent?: string;
  /** The same tree, to work out a patch from. Unset when the portal's copy may no longer match it. */
  sentTree?: SduxNode;
  stopped: boolean;
}

interface Source {
  readers: Set<View>;
  /** Called when a view starts or stops reading this source. */
  changed?(): void;
}

export interface LiveOptions {
  /** Put a tree on a surface. */
  render(surface: string, tree: SduxNode): Promise<void>;
  /** Change the tree already on a surface. Left out when the portal does not take patches. */
  patch?(surface: string, ops: PatchOp[]): Promise<void>;
  onError(error: unknown): void;
}

/** A patch is sent only if it is at most this fraction of the size of the tree. */
const PATCH_WORTH = 0.75;

export class LiveViews {
  private readonly bySurface = new Map<string, View>();
  private readonly dirty = new Set<View>();
  /** The view whose function is running, so `get()` knows who is reading. */
  private running: View | undefined;
  private scheduled = false;
  private sending: Promise<void> = Promise.resolve();

  constructor(private readonly options: LiveOptions) {}

  state<T>(initial: T): State<T> {
    let value = initial;
    const source: Source = { readers: new Set() };
    const set = (next: T) => {
      if (Object.is(next, value)) return;
      value = next;
      for (const view of source.readers) this.invalidate(view);
    };
    return {
      get: () => {
        this.read(source);
        return value;
      },
      set,
      update: (change) => set(change(value)),
    };
  }

  stateMap<K, V>(initial: (key: K) => V, options: StateMapOptions = {}): StateMap<K, V> {
    const keepMs = options.keepMs ?? 30_000;
    if (!(keepMs >= 0)) throw new Error('keepMs must be zero or more');
    interface Entry {
      value: V;
      source: Source;
      timer?: ReturnType<typeof setTimeout>;
    }
    const entries = new Map<K, Entry>();
    /** Start, restart or cancel the countdown to forgetting `key`, by whether a view reads it. */
    const settle = (key: K, entry: Entry) => {
      if (entry.timer !== undefined) clearTimeout(entry.timer);
      entry.timer = undefined;
      if (entry.source.readers.size > 0 || keepMs === Infinity || entries.get(key) !== entry) return;
      entry.timer = setTimeout(() => {
        if (entries.get(key) === entry && entry.source.readers.size === 0) entries.delete(key);
      }, keepMs);
      // Under Node (tests, server-side tools) a pending countdown should not keep the process alive.
      (entry.timer as { unref?: () => void }).unref?.();
    };
    const entryFor = (key: K): Entry => {
      let entry = entries.get(key);
      if (!entry) {
        const created: Entry = { value: initial(key), source: { readers: new Set(), changed: () => settle(key, created) } };
        entries.set(key, (entry = created));
        settle(key, created);
      }
      return entry;
    };
    const set = (key: K, next: V) => {
      const entry = entryFor(key);
      // Writing counts as use: a key nobody shows is kept for `keepMs` from its last write.
      settle(key, entry);
      if (Object.is(next, entry.value)) return;
      entry.value = next;
      for (const view of entry.source.readers) this.invalidate(view);
    };
    const remove = (key: K, entry: Entry) => {
      entries.delete(key);
      if (entry.timer !== undefined) clearTimeout(entry.timer);
      entry.timer = undefined;
      // They read a key that is gone: on the redraw they read it afresh.
      for (const view of entry.source.readers) this.invalidate(view);
    };
    return {
      get: (key) => {
        const entry = entryFor(key);
        this.read(entry.source);
        return entry.value;
      },
      set,
      update: (key, change) => set(key, change(entryFor(key).value)),
      has: (key) => entries.has(key),
      delete: (key) => {
        const entry = entries.get(key);
        if (entry) remove(key, entry);
      },
      clear: () => {
        for (const [key, entry] of [...entries]) remove(key, entry);
      },
      get size() {
        return entries.size;
      },
    };
  }

  /** Note that the view being built, if any, depends on `source`. */
  private read(source: Source): void {
    const view = this.running;
    if (!view) return;
    view.reads.add(source);
    if (source.readers.has(view)) return;
    source.readers.add(view);
    source.changed?.();
  }

  /** Start keeping `surface` up to date with `build`. Resolves once the first render has been accepted. */
  async view(surface: string, build: () => SduxNode): Promise<LiveView> {
    this.drop(surface);
    const view: View = {
      surface,
      build,
      reads: new Set(),
      stopped: false,
      refresh: () => this.invalidate(view),
      dispose: () => this.stop(view),
    };
    this.bySurface.set(surface, view);
    try {
      await this.draw(view, true);
    } catch (error) {
      this.stop(view);
      throw error;
    }
    return view;
  }

  /** The surface is being rendered some other way, or is gone: stop any live view on it. */
  drop(surface: string): void {
    const view = this.bySurface.get(surface);
    if (view) this.stop(view);
  }

  /** Render everything that is waiting now, and resolve when the portal has taken it. */
  flush(): Promise<void> {
    this.scheduled = false;
    const views = [...this.dirty];
    this.dirty.clear();
    for (const view of views) {
      if (view.stopped) continue;
      // One at a time, in order, so a later tree never lands before an earlier one.
      this.sending = this.sending.then(() => this.draw(view, false)).catch((error) => this.options.onError(error));
    }
    return this.sending;
  }

  private invalidate(view: View): void {
    if (view.stopped) return;
    this.dirty.add(view);
    if (this.scheduled) return;
    this.scheduled = true;
    // After the current task's microtasks, so several changes in one handler make one render.
    queueMicrotask(() => {
      if (this.scheduled) void this.flush();
    });
  }

  private async draw(view: View, first: boolean): Promise<void> {
    if (view.stopped) return;
    const before = view.reads;
    view.reads = new Set();
    const outer = this.running;
    this.running = view;
    let tree: SduxNode;
    try {
      tree = view.build();
    } finally {
      this.running = outer;
      // Only what this run did not read again is let go, so a source read every time never sees its reader leave.
      for (const source of before) if (!view.reads.has(source)) this.release(source, view);
    }
    const serialised = JSON.stringify(tree);
    if (!first && serialised === view.sent) return;
    const previous = first ? undefined : view.sentTree;
    view.sentTree = undefined;
    if (!(previous && (await this.patch(view, previous, tree, serialised.length)))) await this.options.render(view.surface, tree);
    view.sent = serialised;
    view.sentTree = tree;
  }

  /** Send the change as a patch if that is possible and smaller. False means: send the whole tree. */
  private async patch(view: View, previous: SduxNode, tree: SduxNode, size: number): Promise<boolean> {
    if (!this.options.patch) return false;
    const ops = diffTrees(previous, tree);
    if (!ops || ops.length === 0 || JSON.stringify(ops).length > size * PATCH_WORTH) return false;
    try {
      await this.options.patch(view.surface, ops);
      return true;
    } catch (error) {
      // The patch did not fit: the portal's copy is not what we think, so send the tree.
      if ((error as { code?: unknown }).code === ErrorCode.InvalidParams) return false;
      // Anything else is about the tree itself, and a render would be refused the same way. The portal still has the old one.
      view.sentTree = previous;
      throw error;
    }
  }

  /** The surface was changed behind its view's back (`ext.update`): the next redraw sends the whole tree. */
  touched(surface: string): void {
    const view = this.bySurface.get(surface);
    if (view) view.sentTree = undefined;
  }

  private stop(view: View): void {
    view.stopped = true;
    this.dirty.delete(view);
    for (const source of view.reads) this.release(source, view);
    view.reads.clear();
    if (this.bySurface.get(view.surface) === view) this.bySurface.delete(view.surface);
  }

  private release(source: Source, view: View): void {
    if (source.readers.delete(view)) source.changed?.();
  }
}
