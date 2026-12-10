// @vitest-environment jsdom
import { defineComponent, type SduxChannel } from '@sduxio/core';
import { connect, type SduxExtension } from '@sduxio/core/extension';
import { createHost, type SduxHost } from '@sduxio/core/host';
import { createMemoryConnector } from '@sduxio/core/testing';
import { SduxProvider, SduxSurface, type SduxComponent } from '@sduxio/react';
import { act, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { shareDoc } from '../src/extension';
import { useSduxDoc } from '../src/react';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const notesDefinition = defineComponent<{ content: SduxChannel }>({ type: 'acme.notes', channels: { content: { protocol: 'yjs' } }, children: 'none' });

/** A stand-in for an editor: shows the document's text and appends to it on click. */
const Notes: SduxComponent = ({ node, root }) => {
  const shared = useSduxDoc(node.props?.content);
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!shared) return;
    const changed = () => redraw((count) => count + 1);
    shared.doc.on('update', changed);
    return () => shared.doc.off('update', changed);
  }, [shared]);
  if (!shared?.synced) return <button {...root}>Loading…</button>;
  const body = shared.doc.getText('body');
  return (
    <button {...root} onClick={() => body.insert(body.length, '!')}>
      {body.toString()}
    </button>
  );
};

let host: SduxHost;
let root: Root;
let page: HTMLElement;
afterEach(() => {
  act(() => root.unmount());
  page.remove();
  host.destroy();
});
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

it('useSduxDoc gives a component the shared document and keeps it in step', async () => {
  const doc = new Y.Doc();
  doc.getText('body').insert(0, 'Draft');
  let ext: SduxExtension | undefined;
  host = createHost({
    surfaces: ['main'],
    heartbeat: false,
    components: [notesDefinition],
    connector: createMemoryConnector(async (transport) => {
      const started = await connect({ transport });
      await started.render('main', { type: 'acme.notes', id: 'notes', props: { content: shareDoc(started, doc, { name: 'notes' }).ref } });
      ext = started;
    }),
  });
  host.register({ id: 'billing', script: 'https://billing.example.com/extension.js' });
  await host.load('billing');
  await vi.waitFor(() => expect(ext).toBeDefined());
  expect(ext!.host.channels).toEqual(['yjs']);

  page = document.body.appendChild(document.createElement('div'));
  root = createRoot(page);
  act(() =>
    root.render(
      <SduxProvider host={host} components={{ 'acme.notes': Notes }}>
        <SduxSurface extension="billing" />
      </SduxProvider>,
    ),
  );
  const button = () => page.querySelector<HTMLElement>('[data-sdux-id="notes"]')!;
  await settle();
  expect(button().textContent).toBe('Draft');

  act(() => button().click()); // an edit in the portal
  await settle();
  expect(doc.getText('body').toString()).toBe('Draft!');

  await act(async () => void doc.getText('body').insert(0, 'Shared ')); // an edit from elsewhere
  await settle();
  expect(button().textContent).toBe('Shared Draft!');
});
