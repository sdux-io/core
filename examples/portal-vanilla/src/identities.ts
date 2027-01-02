import type { Identity, LookupParams } from '../../portal-shared/asks';
import { identitiesOf, searchDirectory, startingIds } from '../../portal-shared/directory';

/** Create an element, with its properties and children. */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const element = Object.assign(document.createElement(tag), props);
  element.append(...children);
  return element;
}

/**
 * This portal's identity picker, as an aside. The React portal answers the
 * same ask with a dialog. Resolves with what the user chose, or with
 * undefined if they chose nothing or `signal` says it is no longer wanted.
 */
export async function openIdentityPicker(root: HTMLElement, params: LookupParams, asker: { name: string; signal: AbortSignal }): Promise<Identity[] | undefined> {
  const { name, signal } = asker;
  const chosen = await startingIds(params);
  if (signal.aborted) return undefined;
  const before = document.activeElement;

  const search = el('input', { type: 'text', placeholder: 'Search', ariaLabel: 'Search the directory' });
  const list = el('div', { className: 'picker-list' });
  const cancel = el('button', { type: 'button', textContent: 'Cancel' });
  const choose = el('button', { type: 'submit' });
  const form = el('form', { className: 'overlay-body picker' });
  // The extension's own words, so they are marked as its.
  if (params.reason !== undefined) form.append(el('p', { className: 'muted', textContent: `${name} says: “${params.reason}”` }));
  form.append(search, list, el('div', { className: 'picker-actions' }, cancel, choose));
  const frame = el(
    'aside',
    { className: 'overlay', ariaLabel: 'Choose from the directory' },
    el('div', { className: 'overlay-head' }, el('div', { className: 'overlay-title', textContent: 'Choose from the directory' }), el('div', { className: 'overlay-from', textContent: `for ${name}` })),
    form,
  );
  frame.dataset.ask = 'lookupIdentities';

  const count = () => (choose.textContent = `Choose ${chosen.size}`);
  const draw = async () => {
    const text = search.value;
    const found = await searchDirectory(text, params.kinds);
    if (text !== search.value) return; // the user has typed more since
    list.replaceChildren(
      ...found.map(({ id, displayName, detail }) => {
        const box = el('input', { type: params.multiple ? 'checkbox' : 'radio', name: 'identity', checked: chosen.has(id) });
        box.addEventListener('change', () => {
          if (!params.multiple) chosen.clear();
          if (box.checked) chosen.add(id);
          else chosen.delete(id);
          count();
        });
        return el('label', { className: 'check' }, box, `${displayName} `, el('span', { className: 'muted', textContent: detail }));
      }),
    );
    if (found.length === 0) list.append(el('p', { className: 'empty', textContent: 'Nobody matches.' }));
  };
  search.addEventListener('input', () => void draw());
  count();
  await draw();
  if (signal.aborted) return undefined;

  return new Promise((resolve) => {
    const close = (result?: Promise<Identity[]>) => {
      signal.removeEventListener('abort', dismiss);
      frame.remove();
      if (before instanceof HTMLElement && before.isConnected) before.focus();
      resolve(result);
    };
    const dismiss = () => close();
    signal.addEventListener('abort', dismiss);
    cancel.addEventListener('click', dismiss);
    frame.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); // or the dialog beneath would close as well
      dismiss();
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      close(identitiesOf(chosen));
    });
    // Asked from inside a dialog, which makes the rest of the page inert: then the picker goes into that dialog.
    ([...root.querySelectorAll('dialog[open]')].at(-1) ?? root).append(frame);
    search.focus();
  });
}
