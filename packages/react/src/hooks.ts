import { isAction, isChannel, isExtensionLink, isSafeUrl, jsonEqual, type Json, type SduxChannel, type SduxNode } from '@sduxio/core';
import { bindHistory, FormController, type HistoryBinding, type HistoryOptions, type HostChannel, type HostEvents, type OverlayState, type SduxHost } from '@sduxio/core/host';
import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { FormContext, useOwner, useRuntime, type FormBinding } from './context';
import type { SduxExtensionInfo, SduxRouteState } from './store';

// ---- for the portal's own UI ------------------------------------------------

/**
 * Connect a host to the browser's address bar, for portals without a router
 * of their own. Pass the result to `<SduxProvider router={…}>`. It binds once
 * the components beneath are mounted, so none of them miss the first route;
 * until then the result is undefined. `options` are read once.
 */
export function useSduxHistory(host: SduxHost, options?: HistoryOptions): HistoryBinding | undefined {
  const [binding, setBinding] = useState<HistoryBinding>();
  const initial = useRef(options);
  useEffect(() => {
    const bound = bindHistory(host, initial.current);
    setBinding(bound);
    return () => bound.dispose();
  }, [host]);
  return binding;
}

export function useSduxHost(): SduxHost {
  return useRuntime().host;
}

/** The registered extensions and their status, kept up to date. */
export function useSduxExtensions(): SduxExtensionInfo[] {
  const { store } = useRuntime();
  return useSyncExternalStore(store.subscribe, store.extensions, store.extensions);
}

/** Where the portal is and which extension owns it. */
export function useSduxRoute(): SduxRouteState {
  const { store } = useRuntime();
  return useSyncExternalStore(store.subscribe, store.route, store.route);
}

/** The tree an extension currently has on a surface. `<SduxSurface>` is usually what you want instead. */
export function useSduxTree(extensionId: string | undefined, surface: string): SduxNode | undefined {
  const { host, store } = useRuntime();
  const read = () => (extensionId === undefined ? undefined : host.getTree(extensionId, surface));
  return useSyncExternalStore(store.subscribe, read, read);
}

/** The dialogs and asides that are open, oldest first. Draw a frame for each and put `<SduxOverlayContent>` inside. */
export function useSduxOverlays(): OverlayState[] {
  const { store } = useRuntime();
  return useSyncExternalStore(store.subscribe, store.overlays, store.overlays);
}

/** Listen to a host event for as long as the component is mounted. */
export function useSduxEvent<K extends keyof HostEvents>(event: K, listener: (payload: HostEvents[K]) => void): void {
  const { host } = useRuntime();
  const latest = useRef(listener);
  latest.current = listener;
  useEffect(() => host.on(event, (payload) => latest.current(payload)), [host, event]);
}

/** Go to a portal URL, through the router given to `<SduxProvider>`. */
export function useSduxNavigate(): (url: string) => void {
  const { host, router } = useRuntime();
  return useCallback((url) => void (router ? router.navigate(url) : host.navigate(url)), [host, router]);
}

// ---- for components ---------------------------------------------------------

/**
 * Fire an action a node carries. Returns a function that does nothing for a
 * prop that is not an action, and otherwise resolves with whatever the
 * extension's handler returned.
 */
export function useSduxAction(): (descriptor: unknown, event?: Json) => Promise<Json> {
  const { host, onActionError } = useRuntime();
  const extensionId = useOwner();
  return useCallback(
    (descriptor, event = null) => {
      if (!isAction(descriptor)) return Promise.resolve(null);
      return host.invoke(extensionId, descriptor, event).catch((error: Error) => {
        onActionError?.({ extensionId, action: descriptor, event, error });
        throw error;
      });
    },
    [host, extensionId, onActionError],
  );
}

/**
 * The portal's end of a channel a node carries, or undefined for a prop that
 * is not one. It belongs to the extension that owns the node. Subscribe in an
 * effect and return what `subscribe` gives you:
 *
 *     const channel = useSduxChannel(node.props?.content);
 *     useEffect(() => channel?.subscribe((data) => apply(data)), [channel]);
 *
 * If the extension closes the channel and opens it afresh, the component
 * re-renders with the new one.
 */
export function useSduxChannel(ref: unknown): HostChannel | undefined {
  const { host } = useRuntime();
  const extensionId = useOwner();
  const [generation, renew] = useState(0);
  const { $channel, protocol, mode } = isChannel(ref) ? ref : ({} as Partial<SduxChannel>);
  const channel = useMemo(
    () => ($channel === undefined ? undefined : host.channel(extensionId, { $channel, protocol: protocol!, mode: mode! })),
    // `generation` is here so that a closed channel is asked for again.
    [host, extensionId, $channel, protocol, mode, generation],
  );
  useEffect(() => channel?.onClose(() => renew((count) => count + 1)), [channel]);
  return channel;
}

export interface SduxLink {
  /** Safe to put on an anchor. */
  href: string;
  /** A portal URL: follow it with `navigate` instead of a page load. */
  internal: boolean;
  navigate(): void;
}

/**
 * Resolve a link an extension wrote. Undefined when it leads nowhere: draw
 * its text without a link. That is so for a page of an extension that is not
 * in the portal, and for one nobody has asked about yet; the hook asks, and
 * the component is drawn again when the answer comes or later changes.
 */
export function useSduxLink(to: unknown): SduxLink | undefined {
  const { host, router, store } = useRuntime();
  const extensionId = useOwner();
  const shared = typeof to === 'string' && isExtensionLink(to) ? to : undefined;
  // Extensions come and go while a link to one is on screen, so what it stands for is something to subscribe to.
  const read = () => {
    if (shared === undefined) return '';
    const { kind, url } = host.resolveLink(extensionId, shared);
    return `${kind} ${url}`;
  };
  const state = useSyncExternalStore(store.subscribe, read, read);
  const pending = state.startsWith('pending ');
  useEffect(() => {
    if (pending && shared !== undefined) void host.findLink(shared);
  }, [host, pending, shared]);

  if (typeof to !== 'string') return undefined;
  const target = host.resolveLink(extensionId, to);
  if (target.kind === 'invalid' || target.kind === 'missing' || target.kind === 'pending') return undefined;
  if (target.kind === 'internal') {
    const url = target.url;
    return { href: router ? router.href(url) : url, internal: true, navigate: () => void (router ? router.navigate(url) : host.navigate(url)) };
  }
  // The host already rejected unsafe schemes; checking again here is cheap defence in depth.
  if (!isSafeUrl(target.url)) return undefined;
  const url = target.url;
  return { href: url, internal: false, navigate: () => void window.open(url, '_blank', 'noopener,noreferrer') };
}

const never = () => () => {};
const zero = () => 0;

/** The form the component is inside, if any. Re-renders the component when the form's state changes. */
export function useSduxForm(): FormController | undefined {
  const binding = useContext(FormContext);
  useSyncExternalStore(binding?.subscribe ?? never, binding?.version ?? zero, binding?.version ?? zero);
  return binding?.controller;
}

/** Create the state for an `sdux.form` node and keep it across re-renders of the tree. */
export function useSduxFormBinding(node: SduxNode): FormBinding {
  const { host } = useRuntime();
  const ref = useRef<FormBinding | undefined>(undefined);
  if (!ref.current) {
    // The host's definitions say where each kind of field keeps its value.
    const controller = new FormController(node, { components: host.components });
    const listeners = new Set<() => void>();
    let version = 0;
    let quiet = false;
    controller.subscribe(() => {
      version++;
      if (!quiet) for (const listener of [...listeners]) listener();
    });
    const binding: FormBinding = {
      controller,
      node,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      version: () => version,
      sync(next) {
        // Called while the form renders: everything inside is about to render too, so nobody needs telling.
        quiet = true;
        try {
          controller.sync(next);
        } finally {
          quiet = false;
        }
        binding.node = next;
      },
    };
    ref.current = binding;
  } else if (ref.current.node !== node) {
    ref.current.sync(node);
  }
  return ref.current;
}

export interface SduxField<T extends Json> {
  name: string;
  /** The current value: the form's while inside one, otherwise the component's own. */
  value: T | undefined;
  /** Record what the user entered. */
  setValue(value: T | undefined): void;
  /** Tell the extension, if the node has an `onChange` action. Call it when the user has finished a change. */
  commit(event: Json): void;
  /** Call on blur so the form may start showing this field's error. */
  touch(): void;
  /** The message to show under the field, if any. */
  error: string | undefined;
  /** Whether the form's schema requires the field right now. */
  required: boolean;
  /** Attributes for the control: name, validity and the link to the error message. */
  control: { name: string; 'data-sdux-field': string; 'aria-invalid'?: boolean; 'aria-describedby'?: string };
  /** The id to give the element that shows `error`. */
  errorId: string;
}

/**
 * The plumbing every input needs: where its value lives, how it reports, and
 * what to show about validity. `initial` is the value the extension supplied
 * (`props.value`, or `props.checked` for a checkbox).
 */
export function useSduxField<T extends Json>(node: SduxNode, initial: T | undefined): SduxField<T> {
  const name = typeof node.props?.name === 'string' ? node.props.name : '';
  const form = useSduxForm();
  const invoke = useSduxAction();
  const errorId = useId();

  // Outside a form the control stands alone; a new value from the extension replaces what is there.
  const [own, setOwn] = useState(initial);
  const [supplied, setSupplied] = useState(initial);
  if (!jsonEqual(supplied, initial)) {
    setSupplied(initial);
    setOwn(initial);
  }

  const error = form?.errorFor(name);
  const onChange = node.props?.onChange;
  return {
    name,
    value: form ? (form.getValue(name) as T | undefined) : own,
    setValue: (value) => (form ? form.setValue(name, value) : setOwn(value)),
    commit: (event) => void invoke(onChange, event).catch(() => {}),
    touch: () => form?.touch(name),
    error,
    required: form?.isRequired(name) ?? false,
    control: {
      name,
      'data-sdux-field': name,
      ...(form ? { 'aria-invalid': error !== undefined } : {}),
      ...(error !== undefined ? { 'aria-describedby': errorId } : {}),
    },
    errorId,
  };
}
