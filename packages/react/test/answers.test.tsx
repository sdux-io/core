// @vitest-environment jsdom
import { defineAsk, type AskResult } from '@sduxio/core';
import { connect, type SduxExtension } from '@sduxio/core/extension';
import { createHost, type SduxHost } from '@sduxio/core/host';
import { createMemoryConnector } from '@sduxio/core/testing';
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAnswers, type SduxAnswerProps, type SduxAnswers } from '../src';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pickColour = defineAsk({
  name: 'pickColour',
  params: { type: 'object', required: ['from'], properties: { from: { type: 'array', items: { type: 'string' } } } },
  result: { type: 'string' },
});

function ColourPicker({ params, askedBy, answer, dismiss }: SduxAnswerProps<typeof pickColour>) {
  return (
    <div role="dialog" aria-label={`A colour for ${askedBy}`}>
      {params.from.map((colour) => (
        <button key={colour} onClick={() => answer(colour)}>
          {colour}
        </button>
      ))}
      <button onClick={dismiss}>Cancel</button>
    </div>
  );
}

let host: SduxHost;
let root: Root;
let page: HTMLElement;
let pickers: SduxAnswers;
let ext: Record<string, SduxExtension>;

beforeEach(async () => {
  page = document.body.appendChild(document.createElement('div'));
  root = createRoot(page);
  ext = {};
  pickers = createAnswers();
  host = createHost({
    surfaces: ['main'],
    heartbeat: false,
    connector: createMemoryConnector(async (transport, manifest) => {
      const extension = await connect({ transport });
      extension.route('/*', () => undefined);
      ext[manifest.id] = extension;
    }),
  });
  host.answer(pickColour, pickers.show(ColourPicker));
  for (const id of ['paint', 'wiki']) {
    host.register({ id, script: `https://${id}.example.com/extension.js` });
    await host.load(id);
    await vi.waitFor(() => expect(ext[id]).toBeDefined());
  }
});
afterEach(() => {
  act(() => root.unmount());
  page.remove();
  host.destroy();
  vi.restoreAllMocks();
});

const draw = () => act(() => root.render(<StrictMode><pickers.Outlet /></StrictMode>));
const dialogs = () => [...page.querySelectorAll('[role="dialog"]')].map((each) => each.getAttribute('aria-label'));
const press = (text: string) => act(async () => [...page.querySelectorAll('button')].find((each) => each.textContent === text)!.click());
/** Ask, and wait until `count` pickers are drawn. */
async function ask(from: string[], count = 1, id = 'paint'): Promise<Promise<AskResult<string>>[]> {
  const answer = ext[id]!.portal.ask(pickColour, { from });
  await act(() => vi.waitFor(() => expect(host.asks()).toHaveLength(count)));
  await vi.waitFor(() => expect(dialogs()).toHaveLength(count));
  return [answer]; // in an array, so that awaiting this does not await the answer
}

describe('createAnswers', () => {
  it('shows the component with what was asked, and gives back what the user chose', async () => {
    draw();
    const [answer] = await ask(['red', 'green']);
    expect(dialogs()).toEqual(['A colour for paint']);
    await press('green');
    expect(await answer).toEqual({ dismissed: false, value: 'green' });
    expect(dialogs()).toEqual([]);
  });

  it('says so when the user chose nothing, and can be asked again', async () => {
    draw();
    const [first] = await ask(['red']);
    await press('Cancel');
    expect(await first).toEqual({ dismissed: true });
    const [second] = await ask(['blue']);
    await press('blue');
    expect(await second).toEqual({ dismissed: false, value: 'blue' });
  });

  it('closes when the host no longer wants the answer', async () => {
    draw();
    await act(() => host.navigate('/paint'));
    const [answer] = await ask(['red']);
    await act(() => host.navigate('/paint/other'));
    expect(await answer).toEqual({ dismissed: true });
    expect(dialogs()).toEqual([]);
  });

  it('shows two at once, each with its own answer', async () => {
    draw();
    const [paint] = await ask(['red'], 1);
    const [wiki] = await ask(['blue'], 2, 'wiki');
    expect(dialogs()).toEqual(['A colour for paint', 'A colour for wiki']);
    await press('red');
    expect(await paint).toEqual({ dismissed: false, value: 'red' });
    expect(dialogs()).toEqual(['A colour for wiki']);
    await press('blue');
    expect(await wiki).toEqual({ dismissed: false, value: 'blue' });
  });

  it('fails at once when nothing in the portal can show it', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(ext.paint!.portal.ask(pickColour, { from: ['red'] })).rejects.toThrow();
    expect(JSON.stringify(logged.mock.calls.map((call) => call.map(String)))).toContain('render the Outlet');
  });
});
