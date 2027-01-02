import type { Json, JsonObject, SduxNode } from '@sduxio/core';
import type { FormController } from '@sduxio/core/host';
import { lookupPeople, searchDirectory, type DirectoryEntry } from '../../portal-shared/directory';

type Chosen = JsonObject & { id: string };
const chosenIn = (value: unknown): Chosen[] =>
  Array.isArray(value) ? value.filter((item): item is Chosen => typeof item === 'object' && item !== null && typeof (item as { id?: unknown }).id === 'string') : [];
const kindsIn = (value: unknown) => (Array.isArray(value) ? (value as DirectoryEntry['kind'][]) : undefined);

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

/** What the field needs of the form around it, if there is one, and how it reports a change. */
export interface IdentityInputContext {
  controller: FormController | undefined;
  /** Called with what to do whenever the form's state changes. */
  onRefresh(refresh: () => void): void;
  changed(event: Json): void;
}

let fields = 0;

/**
 * This portal's `sdux.identity-input`: the people in the directory, found and
 * named by the portal. The React portal makes the same field with
 * `createIdentityInput`. Names are for the user's eyes: one the extension did
 * not supply, and the user did not choose, never goes into the value.
 */
export function identityInput(node: SduxNode, { controller, onRefresh, changed }: IdentityInputContext): HTMLElement {
  const props = node.props ?? {};
  const name = String(props.name);
  const caption = typeof props.label === 'string' ? props.label : name;
  const multiple = props.multiple === true;
  const id = `identity-${fields++}`;
  const names = new Map<string, string>();
  let own = chosenIn(props.value); // outside a form

  const root = el('div', 'field identity-input');
  const label = el('label', 'field-label');
  const required = el('span', 'required', ' *');
  required.setAttribute('aria-hidden', 'true');
  label.append(caption, required);
  label.htmlFor = `${id}-input`;
  const list = el('ul', 'identity-chosen');
  const input = el('input');
  Object.assign(input, { type: 'text', id: `${id}-input`, name, autocomplete: 'off', role: 'combobox', placeholder: typeof props.placeholder === 'string' ? props.placeholder : 'Search by name' });
  input.dataset.sduxField = name;
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', `${id}-list`);
  const popup = el('div', 'identity-list');
  const listbox = el('div');
  listbox.id = `${id}-list`;
  listbox.role = 'listbox';
  listbox.ariaLabel = caption;
  const note = el('div', 'muted');
  note.role = 'status';
  popup.append(listbox, note);
  const error = el('div', 'field-error');
  error.id = `${id}-error`;
  const search = el('div', 'identity-search');
  search.append(input, popup);
  root.append(label, list, search, error);

  const chosen = () => (controller ? chosenIn(controller.getValue(name)) : own);
  const change = (next: Chosen[]) => {
    if (controller) controller.setValue(name, next.length === 0 ? undefined : next);
    else own = next;
    drawChosen();
    changed({ value: next });
  };

  const drawChosen = () => {
    list.hidden = chosen().length === 0;
    list.replaceChildren(
      ...chosen().map((each) => {
        const shown = names.get(each.id) ?? each.id;
        const item = el('li', '', shown);
        item.dataset.identity = each.id;
        const remove = el('button', '', '×');
        remove.type = 'button';
        remove.ariaLabel = `Remove ${shown}`;
        remove.addEventListener('click', () => {
          change(chosen().filter((other) => other.id !== each.id));
          input.focus(); // the button is gone
        });
        item.append(remove);
        return item;
      }),
    );
    const unknown = chosen().map((each) => each.id).filter((each) => !names.has(each));
    if (unknown.length === 0) return;
    for (const each of unknown) names.set(each, each); // shown by id until, and unless, the directory says more
    void lookupPeople(unknown).then((people) => {
      for (const person of people) names.set(person.id, person.displayName);
      if (people.length > 0) drawChosen();
    });
  };

  let options: DirectoryEntry[] = [];
  let active = 0;
  const mark = () => {
    [...listbox.children].forEach((option, index) => (option.ariaSelected = String(index === active)));
    if (options[active]) input.setAttribute('aria-activedescendant', `${id}-${active}`);
    else input.removeAttribute('aria-activedescendant');
  };
  const setOpen = (open: boolean) => {
    popup.hidden = !open;
    input.ariaExpanded = String(open);
    if (open) return;
    options = [];
    listbox.replaceChildren();
    mark();
  };
  const pick = ({ id: picked, displayName, kind }: DirectoryEntry) => {
    names.set(picked, displayName);
    input.value = '';
    setOpen(false);
    // Only these three: what else the directory knows stays in the portal.
    change([...(multiple ? chosen() : []), { id: picked, displayName, kind }]);
  };
  const find = async () => {
    const text = input.value;
    setOpen(true);
    const found = await searchDirectory(text, kindsIn(props.kinds));
    if (text !== input.value || popup.hidden) return; // the user has typed more since, or left
    options = found.filter((person) => !chosen().some((each) => each.id === person.id));
    active = 0;
    listbox.replaceChildren(
      ...options.map((person, index) => {
        const option = el('div', '', `${person.displayName} `);
        option.id = `${id}-${index}`;
        option.role = 'option';
        option.append(el('span', 'muted', person.detail));
        option.addEventListener('click', () => pick(person));
        return option;
      }),
    );
    note.textContent = options.length === 0 ? 'Nobody else matches.' : '';
    mark();
  };

  input.addEventListener('input', () => void find());
  input.addEventListener('click', () => void find());
  // Pressing the mouse on an option must not take focus from the input, which would close the list first.
  popup.addEventListener('mousedown', (event) => event.preventDefault());
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (popup.hidden) return void find();
      if (options.length > 0) active = (active + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length;
      mark();
    } else if (event.key === 'Enter' && !popup.hidden) {
      event.preventDefault(); // it chooses; it does not submit the form
      const person = options[active];
      if (person) pick(person);
    } else if (event.key === 'Escape' && !popup.hidden) {
      event.preventDefault(); // or a dialog around it would close as well
      event.stopPropagation();
      setOpen(false);
    }
  });
  input.addEventListener('blur', () => {
    input.value = ''; // text nobody was chosen with is not a value
    setOpen(false);
    controller?.touch(name);
  });

  setOpen(false);
  drawChosen();
  error.hidden = required.hidden = true;
  if (controller) {
    onRefresh(() => {
      const message = controller.errorFor(name);
      error.textContent = message ?? '';
      error.hidden = message === undefined;
      required.hidden = !controller.isRequired(name);
      input.setAttribute('aria-invalid', String(message !== undefined));
      if (message === undefined) input.removeAttribute('aria-describedby');
      else input.setAttribute('aria-describedby', error.id);
    });
  }
  return root;
}
