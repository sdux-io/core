import { useSduxChannel } from '@sduxio/react';
import { useEffect, useState } from 'react';
import { bindDoc, type DocBinding } from './portal';

export type SduxDoc = Pick<DocBinding, 'doc' | 'awareness' | 'mode' | 'synced'>;

/**
 * The portal's copy of the Yjs document a node's channel prop carries, for a
 * component in an `@sduxio/react` portal. Undefined until the component has
 * mounted, and for a prop that is not a channel.
 *
 *     const shared = useSduxDoc(node.props?.content);
 *     const editor = useEditor({ extensions: shared ? [Collaboration.configure({ document: shared.doc })] : [] }, [shared?.doc]);
 */
export function useSduxDoc(ref: unknown): SduxDoc | undefined {
  const channel = useSduxChannel(ref);
  const [current, setCurrent] = useState<SduxDoc>();
  useEffect(() => {
    if (!channel || channel.closed) return;
    const binding = bindDoc(channel);
    const describe = (): SduxDoc => ({ doc: binding.doc, awareness: binding.awareness, mode: binding.mode, synced: binding.synced });
    setCurrent(describe());
    const stop = binding.onSynced(() => setCurrent(describe()));
    return () => {
      stop();
      binding.release();
      setCurrent(undefined);
    };
  }, [channel]);
  return current;
}
