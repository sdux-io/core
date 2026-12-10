import type { Json, SduxAction, SduxNode } from '@sduxio/core';
import type { FormController, SduxHost } from '@sduxio/core/host';
import { createContext, useContext, type ComponentType, type ReactNode } from 'react';
import type { HostStore } from './store';

/** Attributes a component should spread onto its outermost element, so tools and tests can find the node. */
export interface SduxRootProps {
  'data-sdux-type': string;
  'data-sdux-id'?: string;
  /** Set while a form's `enabledWhen` says the node is not usable. */
  inert?: never;
}

export interface SduxComponentProps {
  node: SduxNode;
  /** Spread on the outermost element. */
  root: SduxRootProps;
  /** True while a form's `enabledWhen` condition disables this node. `root` already carries `inert` for it. */
  disabled: boolean;
  /** The node's children, rendered. Use `<SduxChildren node={…} />` to render some other node's. */
  children: ReactNode;
}

/** What a portal maps a component type to. */
export type SduxComponent = ComponentType<SduxComponentProps>;
export type SduxComponents = Record<string, SduxComponent>;

/** How the portal turns its URLs into links and follows them. `bindHistory` from `@sduxio/core/host` returns one. */
export interface SduxRouter {
  /** The `href` to put on an anchor for a portal URL. */
  href(url: string): string;
  navigate(url: string): unknown;
}

export interface ActionFailure {
  extensionId: string;
  action: SduxAction;
  event: Json;
  error: Error;
}

export interface Runtime {
  host: SduxHost;
  store: HostStore;
  components: SduxComponents;
  fallback: SduxComponent;
  router: SduxRouter | undefined;
  onActionError: ((failure: ActionFailure) => void) | undefined;
}

/** One form's state, with a version React can subscribe to. */
export interface FormBinding {
  controller: FormController;
  node: SduxNode;
  subscribe(listener: () => void): () => void;
  version(): number;
  sync(node: SduxNode): void;
}

export const RuntimeContext = createContext<Runtime | undefined>(undefined);
/** The extension that owns the nodes being rendered. Inside a partial, that is the partial's owner. */
export const OwnerContext = createContext<string | undefined>(undefined);
export const FormContext = createContext<FormBinding | undefined>(undefined);

export function useRuntime(): Runtime {
  const runtime = useContext(RuntimeContext);
  if (!runtime) throw new Error('SDUX hooks and components must be used inside <SduxProvider>');
  return runtime;
}

export function useOwner(): string {
  const owner = useContext(OwnerContext);
  if (owner === undefined) throw new Error('This can only be used inside a rendered SDUX tree');
  return owner;
}
