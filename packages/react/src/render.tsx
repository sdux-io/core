import type { SduxNode } from '@sduxio/core';
import type { OverlayState, SduxHost } from '@sduxio/core/host';
import { Component, useContext, useMemo, useSyncExternalStore, version as reactVersion, type ReactNode } from 'react';
import {
  FormContext,
  OwnerContext,
  RuntimeContext,
  useRuntime,
  type ActionFailure,
  type Runtime,
  type SduxComponent,
  type SduxComponents,
  type SduxRootProps,
  type SduxRouter,
} from './context';
import { standardComponents, Unsupported } from './components';
import { useSduxTree } from './hooks';
import { storeFor } from './store';

export interface SduxProviderProps {
  host: SduxHost;
  /**
   * What renders each component type. Defaults to `standardComponents`;
   * spread it and replace entries to use your own design system:
   * `{ ...standardComponents, 'sdux.button': MyButton }`.
   */
  components?: SduxComponents;
  /** Rendered for a type that is not in `components`. */
  fallback?: SduxComponent;
  /** Makes extension links real: `bindHistory(host)`, or an adapter for your own router. */
  router?: SduxRouter;
  /** An action could not be delivered or its handler failed. */
  onActionError?: (failure: ActionFailure) => void;
  children: ReactNode;
}

/** Makes a host available to the SDUX components and hooks beneath it. */
export function SduxProvider({ host, components = standardComponents, fallback = Unsupported, router, onActionError, children }: SduxProviderProps) {
  const runtime = useMemo<Runtime>(
    () => ({ host, store: storeFor(host), components, fallback, router, onActionError }),
    [host, components, fallback, router, onActionError],
  );
  return <RuntimeContext.Provider value={runtime}>{children}</RuntimeContext.Provider>;
}

/** Shows a placeholder in place of one component that threw, so the rest of the page survives. */
interface ContainState {
  failed: boolean;
  node: SduxNode | undefined;
}
class Contain extends Component<{ node: SduxNode; children: ReactNode }, ContainState> {
  override state: ContainState = { failed: false, node: undefined };

  static getDerivedStateFromError(): Partial<ContainState> {
    return { failed: true };
  }
  // A newer version of the node gets another chance.
  static getDerivedStateFromProps(props: { node: SduxNode }, state: ContainState): ContainState | null {
    return state.node === props.node ? null : { failed: false, node: props.node };
  }
  override componentDidCatch(error: unknown): void {
    console.error(`Component "${this.props.node.type}" failed to render`, error);
  }
  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="unsupported" data-sdux-type={this.props.node.type}>
        Failed to render: {this.props.node.type}
      </div>
    );
  }
}

// React 19 takes `inert` as a boolean; before that it has to be written as an attribute.
const INERT = (Number.parseInt(reactVersion, 10) >= 19 ? true : '') as never;
const never = () => () => {};
const zero = () => 0;

/** Render one node with the component registered for its type. */
export function SduxNodeView({ node }: { node: SduxNode }) {
  const runtime = useRuntime();
  // Conditions only mean something inside a form, where there are values to test.
  const form = useContext(FormContext);
  const conditional = form !== undefined && node.type !== 'sdux.form' && (node.props?.visibleWhen !== undefined || node.props?.enabledWhen !== undefined);
  useSyncExternalStore(conditional ? form.subscribe : never, conditional ? form.version : zero, conditional ? form.version : zero);
  if (conditional && !form.controller.isVisible(node)) return null;
  const disabled = conditional && !form.controller.isEnabled(node);

  const Implementation = runtime.components[node.type] ?? runtime.fallback;
  const root: SduxRootProps = { 'data-sdux-type': node.type };
  if (node.id !== undefined) root['data-sdux-id'] = node.id;
  if (disabled) root.inert = INERT;
  return (
    <Contain node={node}>
      <Implementation node={node} root={root} disabled={disabled}>
        <SduxChildren node={node} />
      </Implementation>
    </Contain>
  );
}

/** Render a node's children. For components, such as tabs, that show the children of something other than themselves. */
export function SduxChildren({ node }: { node: SduxNode }) {
  return <>{node.children?.map((child, index) => <SduxNodeView key={child.id === undefined ? index : `#${child.id}`} node={child} />)}</>;
}

/** Render a tree that belongs to one extension. Its actions and links go to that extension. */
export function SduxTree({ extension, tree }: { extension: string; tree: SduxNode }) {
  return (
    <OwnerContext.Provider value={extension}>
      <FormContext.Provider value={undefined}>
        <SduxNodeView node={tree} />
      </FormContext.Provider>
    </OwnerContext.Provider>
  );
}

export interface SduxSurfaceProps {
  /** The extension to show. Undefined shows `empty`. */
  extension: string | undefined;
  /** One of the surface names given to `createHost`. Default `main`. */
  surface?: string;
  /** Shown while the extension has nothing on this surface. */
  empty?: ReactNode;
}

/**
 * What one extension has put on a surface, kept up to date. Form input and
 * focus survive the extension's re-renders, and are dropped when `extension`
 * changes.
 */
export function SduxSurface({ extension, surface = 'main', empty = null }: SduxSurfaceProps) {
  const tree = useSduxTree(extension, surface);
  if (extension === undefined || !tree) return <>{empty}</>;
  return <SduxTree key={extension} extension={extension} tree={tree} />;
}

export interface SduxOverlayContentProps {
  overlay: OverlayState;
  /** Shown instead of the content while it is `loading`, `notFound`, `forbidden` or in `error`. `message` is what the owner wants the user told. */
  placeholder?: (status: Exclude<OverlayState['status'], 'ready'>, message?: string) => ReactNode;
}

/** The inside of a dialog or aside. The frame around it, the title and who it is from are yours to draw. */
export function SduxOverlayContent({ overlay, placeholder }: SduxOverlayContentProps) {
  if (overlay.tree) return <SduxTree extension={overlay.extensionId} tree={overlay.tree} />;
  const status = overlay.status === 'ready' ? 'loading' : overlay.status;
  if (placeholder) return <>{placeholder(status, overlay.message)}</>;
  const words = status === 'loading' ? 'Loading…' : status === 'notFound' ? 'Nothing to show.' : status === 'forbidden' ? 'You do not have access to this.' : 'This could not be loaded.';
  return (
    <p className="empty" data-status={status}>
      {words}
      {overlay.message ? ` ${overlay.message}` : ''}
    </p>
  );
}
