import type { AnyAskDefinition, AskParamsOf, AskValueOf } from '@sduxio/core';
import type { AskContext } from '@sduxio/core/host';
import { createElement, useSyncExternalStore, type ComponentType, type ReactNode } from 'react';

/** What a picker is given. `SduxAnswerProps<typeof lookupIdentities>` types it from the ask it answers. */
export interface SduxAnswerProps<D extends AnyAskDefinition = AnyAskDefinition> {
  /** What the extension sent, checked against the contract. Any text in it is the extension's own. */
  params: AskParamsOf<D>;
  /** The id of the extension that asked. Show its name, so the user knows who will get the answer. */
  askedBy: string;
  /** The user chose this. Closes the picker. */
  answer(value: AskValueOf<D>): void;
  /** The user chose nothing. Closes the picker. */
  dismiss(): void;
}

export interface SduxAnswers {
  /**
   * A handler for `host.answer` that shows this component until the user is
   * done, or until the host no longer wants the answer.
   */
  show<Params, Value>(
    component: ComponentType<{ params: Params; askedBy: string; answer(value: Value): void; dismiss(): void }>,
  ): (params: Params, context: AskContext) => Promise<Value | undefined>;
  /** Draws whatever is being asked. Render it once, near the root of the portal and inside `<SduxProvider>`. */
  Outlet: ComponentType;
}

/**
 * Lets a portal answer asks with React components:
 *
 *     const pickers = createAnswers();
 *     host.answer(lookupIdentities, pickers.show(IdentityPicker));
 *     // and once, near the root of the portal:
 *     <pickers.Outlet />
 */
export function createAnswers(): SduxAnswers {
  let open: readonly { key: number; element: ReactNode }[] = [];
  let next = 0;
  const outlets = new Set<() => void>();
  const change = (to: typeof open) => {
    open = to;
    for (const redraw of [...outlets]) redraw();
  };
  const subscribe = (redraw: () => void) => {
    outlets.add(redraw);
    return () => void outlets.delete(redraw);
  };
  const current = () => open;

  return {
    show: (component) => (params, { askedBy, signal }) =>
      new Promise((resolve, reject) => {
        // Otherwise the extension would wait for an answer that nobody can give.
        if (outlets.size === 0) return reject(new Error('Nothing can show this: render the Outlet of createAnswers() in the portal'));
        if (signal.aborted) return resolve(undefined);
        const key = next++;
        // The first of these to happen counts; a promise ignores the rest.
        const finish = (value?: Parameters<typeof resolve>[0]) => {
          signal.removeEventListener('abort', dismiss);
          if (open.some((each) => each.key === key)) change(open.filter((each) => each.key !== key));
          resolve(value);
        };
        const dismiss = () => finish();
        signal.addEventListener('abort', dismiss);
        change([...open, { key, element: createElement(component, { key, params, askedBy, answer: finish, dismiss }) }]);
      }),
    Outlet: function SduxAnswersOutlet() {
      return <>{useSyncExternalStore(subscribe, current, current).map(({ element }) => element)}</>;
    },
  };
}
