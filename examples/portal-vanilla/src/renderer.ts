import { isAction, isSafeUrl, type Json, type SduxAction, type SduxNode } from '@sdux/core';
import { createComponentRegistry } from '@sdux/core/host';

/**
 * A minimal DOM implementation of the standard component contracts.
 *
 * This is the part every portal writes for itself, in its own UI framework.
 * Two rules keep it safe: text only ever goes in through `textContent`, and
 * the only thing an event handler does is hand an action back to the host.
 */
export interface RenderContext {
  /** Fire an action. Resolved by the portal to `host.invoke(extensionId, action, event)`. */
  invoke(action: SduxAction, event?: Json): void;
  /** Called for `sdux.link` clicks on in-portal URLs. */
  navigate(href: string): void;
  renderChildren(node: SduxNode): HTMLElement[];
}

type Component = (node: SduxNode, context: RenderContext) => HTMLElement;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

const str = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback);
const action = (value: unknown): SduxAction | undefined => (isAction(value) ? value : undefined);

/** Wire a DOM event to an action, if the extension supplied one. */
function on(element: HTMLElement, type: string, descriptor: unknown, context: RenderContext, event?: () => Json): void {
  const target = action(descriptor);
  if (target) element.addEventListener(type, () => context.invoke(target, event?.() ?? null));
}

export const components = createComponentRegistry<Component>({
  'sdux.stack': (node, context) => {
    const props = node.props ?? {};
    const classes = ['stack', `gap-${str(props.gap, 'md')}`, `align-${str(props.align, 'stretch')}`];
    if (props.direction === 'horizontal') classes.push('horizontal');
    const root = el('div', classes.join(' '));
    root.append(...context.renderChildren(node));
    return root;
  },

  'sdux.heading': (node) => {
    const level = node.props?.level === 2 ? 'h2' : node.props?.level === 3 ? 'h3' : 'h1';
    return el(level, undefined, str(node.props?.text));
  },

  'sdux.text': (node) => {
    const variant = node.props?.variant;
    if (variant === 'code') return el('code', 'text', str(node.props?.text));
    return el('p', variant === 'muted' ? 'muted' : undefined, str(node.props?.text));
  },

  'sdux.button': (node, context) => {
    const button = el('button', str(node.props?.variant, 'secondary'), str(node.props?.label));
    button.type = 'button';
    button.disabled = node.props?.disabled === true;
    on(button, 'click', node.props?.onClick, context);
    return button;
  },

  'sdux.tabs': (node, context) => {
    const tabs = (node.children ?? []).filter((child) => child.type === 'sdux.tab' && child.id !== undefined);
    const active = tabs.find((tab) => tab.id === node.props?.active) ?? tabs[0];
    const root = el('div', 'tabs');
    const list = el('div', 'tablist');
    list.setAttribute('role', 'tablist');
    for (const tab of tabs) {
      const button = el('button', undefined, str(tab.props?.label, tab.id));
      button.type = 'button';
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(tab === active));
      button.disabled = tab.props?.disabled === true;
      // Server-driven: the portal reports the click and waits to be told the new `active`.
      on(button, 'click', node.props?.onSelect, context, () => ({ tab: tab.id! }));
      list.append(button);
    }
    const panel = el('div', 'tabpanel');
    panel.setAttribute('role', 'tabpanel');
    if (active) panel.append(...context.renderChildren(active));
    root.append(list, panel);
    return root;
  },

  // Rendered by `sdux.tabs`; on its own a tab is just its content.
  'sdux.tab': (node, context) => {
    const root = el('div');
    root.append(...context.renderChildren(node));
    return root;
  },

  'sdux.card': (node, context) => {
    const root = el('section', 'card');
    if (node.props?.title) root.append(el('div', 'card-title', str(node.props.title)));
    root.append(...context.renderChildren(node));
    return root;
  },

  'sdux.form': (node, context) => {
    const form = el('form', 'form');
    form.append(...context.renderChildren(node));
    const submit = el('button', 'primary', str(node.props?.submitLabel, 'Submit'));
    submit.type = 'submit';
    form.append(submit);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const target = action(node.props?.onSubmit);
      if (!target) return;
      const values: Record<string, string | boolean> = {};
      for (const field of Array.from(form.elements)) {
        if (field instanceof HTMLInputElement && field.type === 'checkbox') values[field.name] = field.checked;
        else if ((field instanceof HTMLInputElement || field instanceof HTMLSelectElement) && field.name) {
          values[field.name] = field.value;
        }
      }
      context.invoke(target, { values });
    });
    return form;
  },

  'sdux.text-input': (node, context) => {
    const label = el('label', 'field');
    const input = el('input');
    input.type = 'text';
    input.name = str(node.props?.name);
    input.value = str(node.props?.value);
    input.placeholder = str(node.props?.placeholder);
    on(input, 'change', node.props?.onChange, context, () => ({ value: input.value }));
    label.append(el('span', undefined, str(node.props?.label, input.name)), input);
    return label;
  },

  'sdux.select': (node, context) => {
    const label = el('label', 'field');
    const select = el('select');
    select.name = str(node.props?.name);
    const options = Array.isArray(node.props?.options) ? node.props.options : [];
    for (const option of options) {
      if (typeof option !== 'object' || option === null || Array.isArray(option)) continue;
      const item = el('option', undefined, str(option.label, str(option.value)));
      item.value = str(option.value);
      select.append(item);
    }
    select.value = str(node.props?.value, select.value);
    on(select, 'change', node.props?.onChange, context, () => ({ value: select.value }));
    label.append(el('span', undefined, str(node.props?.label, select.name)), select);
    return label;
  },

  'sdux.checkbox': (node, context) => {
    const label = el('label', 'check');
    const input = el('input');
    input.type = 'checkbox';
    input.name = str(node.props?.name);
    input.checked = node.props?.checked === true;
    on(input, 'change', node.props?.onChange, context, () => ({ checked: input.checked }));
    label.append(input, el('span', undefined, str(node.props?.label)));
    return label;
  },

  'sdux.table': (node, context) => {
    const columns = (Array.isArray(node.props?.columns) ? node.props.columns : []).filter(
      (column): column is { key: string; label: string } =>
        typeof column === 'object' && column !== null && !Array.isArray(column) && typeof column.key === 'string',
    );
    const rows = Array.isArray(node.props?.rows) ? node.props.rows : [];
    const table = el('table');
    const head = el('tr');
    for (const column of columns) head.append(el('th', undefined, str(column.label, column.key)));
    table.append(head);
    rows.forEach((row, index) => {
      if (typeof row !== 'object' || row === null || Array.isArray(row)) return;
      const line = el('tr');
      for (const column of columns) {
        const value = row[column.key];
        line.append(el('td', undefined, value === undefined || value === null ? '' : String(value)));
      }
      if (action(node.props?.onRowSelect)) {
        line.className = 'selectable';
        on(line, 'click', node.props?.onRowSelect, context, () => ({ index, row }));
      }
      table.append(line);
    });
    return table;
  },

  'sdux.link': (node, context) => {
    const link = el('a', undefined, str(node.props?.text));
    const href = str(node.props?.href);
    // The host already rejected unsafe schemes; checking again here is cheap defence in depth.
    link.href = href && isSafeUrl(href) ? href : '#';
    link.rel = 'noopener noreferrer';
    link.addEventListener('click', (event) => {
      const target = action(node.props?.onClick);
      if (target) {
        event.preventDefault();
        context.invoke(target, null);
      } else if (href.startsWith('/')) {
        event.preventDefault();
        context.navigate(href);
      }
    });
    return link;
  },

  'sdux.alert': (node) => {
    const root = el('div', `alert ${str(node.props?.level, 'info')}`);
    root.setAttribute('role', 'status');
    if (node.props?.title) root.append(el('div', 'alert-title', str(node.props.title)));
    root.append(el('div', undefined, str(node.props?.text)));
    return root;
  },

  'sdux.divider': () => el('hr'),
}).fallback((node) => el('div', 'unsupported', `Unsupported component: ${node.type}`));

/** Render a validated tree to DOM. A component that throws is replaced by the fallback, not the whole page. */
export function renderTree(tree: SduxNode, handlers: Pick<RenderContext, 'invoke' | 'navigate'>): HTMLElement {
  const context: RenderContext = {
    ...handlers,
    renderChildren: (node) => (node.children ?? []).map(renderNode),
  };
  function renderNode(node: SduxNode): HTMLElement {
    let element: HTMLElement;
    try {
      element = components.resolve(node.type)!(node, context);
    } catch (error) {
      console.error(`Component "${node.type}" failed to render`, error);
      element = el('div', 'unsupported', `Failed to render: ${node.type}`);
    }
    if (node.id !== undefined) element.dataset.sduxId = node.id;
    element.dataset.sduxType = node.type;
    return element;
  }
  return renderNode(tree);
}
