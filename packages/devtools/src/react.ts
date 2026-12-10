import { useEffect, useRef } from 'react';
import { useSduxHost } from '@sduxio/react';
import { mountDevtools, type Devtools, type DevtoolsOptions } from './panel';

export interface SduxDevtoolsProps extends DevtoolsOptions {
  /** Given the tools once they are on the page, and `undefined` when they go: to open them from a menu of your own, say. */
  onReady?: (devtools: Devtools | undefined) => void;
}

/**
 * The developer tools as a component. Put it anywhere inside `SduxProvider`;
 * it draws nothing where it stands and adds the panel to the page.
 *
 *     <SduxProvider host={host} …>
 *       <App />
 *       {import.meta.env.DEV && <SduxDevtools />}
 *     </SduxProvider>
 *
 * Options are read when it mounts.
 */
export function SduxDevtools(props: SduxDevtoolsProps): null {
  const host = useSduxHost();
  const latest = useRef(props);
  latest.current = props;
  useEffect(() => {
    const { onReady, ...options } = latest.current;
    const devtools = mountDevtools(host, options);
    onReady?.(devtools);
    return () => {
      latest.current.onReady?.(undefined);
      devtools.destroy();
    };
  }, [host]);
  return null;
}
