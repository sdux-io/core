// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { createHost } from '@sduxio/core/host';
import { createMemoryConnector } from '@sduxio/core/testing';
import { SduxProvider } from '@sduxio/react';
import type { Devtools } from '../src';
import { SduxDevtools } from '../src/react';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => localStorage.clear());

describe('SduxDevtools', () => {
  it('adds the panel for the provider’s host, and removes it when unmounted', async () => {
    const host = createHost({ surfaces: ['main'], heartbeat: false, connector: createMemoryConnector(async () => {}) });
    host.register({ id: 'billing', script: 'https://billing.example.com/extension.js', name: 'Billing' });
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    let devtools: Devtools | undefined;

    await act(async () => {
      root.render(
        <SduxProvider host={host} components={{}}>
          <SduxDevtools open onReady={(ready) => (devtools = ready)} />
        </SduxProvider>,
      );
    });
    expect(container.innerHTML).toBe('');
    expect(devtools?.inspector.host).toBe(host);
    const element = document.querySelector('[data-sdux-devtools]')!;
    expect(element.shadowRoot!.querySelector('.card h3')!.textContent).toContain('Billing');

    await act(async () => root.unmount());
    expect(document.querySelector('[data-sdux-devtools]')).toBeNull();
    expect(devtools).toBeUndefined();
    host.destroy();
  });
});
