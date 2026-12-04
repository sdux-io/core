import type { SduxNode } from '../schema/node';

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
  stopped: boolean;
}

interface Source {
  readers: Set<View>;
}

export interface LiveOptions {
  /** Put a tree on a surface. */
  render(surface: string, tree: SduxNode): Promise<void>;
  onError(error: unknown): void;
}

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
        if (this.running) {
          source.readers.add(this.running);
          this.running.reads.add(source);
        }
        return value;
      },
      set,
      update: (change) => set(change(value)),
    };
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
    for (const source of view.reads) source.readers.delete(view);
    view.reads.clear();
    const outer = this.running;
    this.running = view;
    let tree: SduxNode;
    try {
      tree = view.build();
    } finally {
      this.running = outer;
    }
    const serialised = JSON.stringify(tree);
    if (!first && serialised === view.sent) return;
    await this.options.render(view.surface, tree);
    view.sent = serialised;
  }

  private stop(view: View): void {
    view.stopped = true;
    this.dirty.delete(view);
    for (const source of view.reads) source.readers.delete(view);
    view.reads.clear();
    if (this.bySurface.get(view.surface) === view) this.bySurface.delete(view.surface);
  }
}
