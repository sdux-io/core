import { isAction, isSafeUrl, type Json, type SduxAction, type SduxNode } from '@sduxio/core';
import { FormController, createComponentRegistry, type ComponentCatalog } from '@sduxio/core/host';
import { identityInput } from './identity-input';

/**
 * A minimal DOM implementation of the standard component contracts.
 *
 * This is the part every portal writes for itself, in its own UI framework.
 * Two rules keep it safe: text only ever goes in through `textContent`, and
 * the only thing an event handler does is hand an action back to the host.
 */
export interface RenderHandlers {
  /** Fire an action. Resolved by the portal to `host.invoke(extensionId, action, event)`. */
  invoke(action: SduxAction, event?: Json): Promise<Json>;
  /**
   * Resolve an extension-written link to a real `href`, and say whether the portal should handle the click itself.
   * Undefined when it leads nowhere, or not yet: the text is then drawn without a link.
   */
  /** `to`: what to hand `navigate` for an internal link, when that is not the `href`. */
  link(to: string): { href: string; internal: boolean; to?: string } | undefined;
  /** Go to a portal URL returned by `link`. */
  navigate(href: string): void;
}

/** One form's state plus the callbacks that bring its current DOM up to date. */
interface FormBinding {
  controller: FormController;
  refreshers: (() => void)[];
}

/** Form state for one surface. It outlives individual renders so input survives them. */
interface FormStore {
  active: Map<string, FormBinding>;
  seen: Set<string>;
  anonymous: number;
}

export interface RenderContext extends RenderHandlers {
  /** Handlers for another extension, used when entering one of its partials. */
  handlersFor(extensionId: string): RenderHandlers;
  /** Distinguishes ids of different extensions sharing a page. */
  scope: string;
  forms: FormStore;
  /** The host's component definitions, which say where each kind of field keeps its value. */
  definitions: ComponentCatalog;
  /** Set while rendering inside an `sdux.form`. */
  form?: FormBinding;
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
  if (target) element.addEventListener(type, () => void context.invoke(target, event?.() ?? null).catch(() => {}));
}

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/**
 * Label, control and error message for one field. Inside a form the value
 * lives in the form's controller; outside one the control is free-standing
 * and only reports through `onChange`.
 */
function field(
  node: SduxNode,
  context: RenderContext,
  control: Control,
  io: { read: () => Json | undefined; write: (value: Json | undefined) => void; event: () => Json; inline?: boolean },
): HTMLElement {
  const name = str(node.props?.name);
  const controller = context.form?.controller;
  control.name = name;
  control.dataset.sduxField = name;

  const root = el('div', 'field');
  const label = el('label', io.inline ? 'check' : 'field-label');
  const caption = el('span', undefined, str(node.props?.label, name));
  const required = el('span', 'required', ' *');
  required.setAttribute('aria-hidden', 'true');
  caption.append(required);
  if (io.inline) label.append(control, caption);
  else label.append(caption, control);
  const error = el('div', 'field-error');
  error.id = `error-${Math.random().toString(36).slice(2)}`;
  root.append(label, error);

  io.write(controller ? controller.getValue(name) : (node.props?.value ?? node.props?.checked));
  // A select always shows some option; make sure the form's value agrees with what is on screen.
  if (controller && control instanceof HTMLSelectElement && controller.getValue(name) === undefined) {
    controller.setValue(name, io.read());
  }
  const changeEvent = control instanceof HTMLSelectElement || control.type === 'checkbox' ? 'change' : 'input';
  if (controller) {
    control.addEventListener(changeEvent, () => controller.setValue(name, io.read()));
    control.addEventListener('blur', () => controller.touch(name));
    context.form!.refreshers.push(() => {
      const message = controller.errorFor(name);
      error.textContent = message ?? '';
      error.hidden = message === undefined;
      control.setAttribute('aria-invalid', String(message !== undefined));
      if (message === undefined) control.removeAttribute('aria-describedby');
      else control.setAttribute('aria-describedby', error.id);
      required.hidden = !controller.isRequired(name);
    });
  } else {
    error.hidden = required.hidden = true;
  }
  on(control, 'change', node.props?.onChange, context, io.event);
  return root;
}

export const components = createComponentRegistry<Component>({
  'sdux.stack': (node, context) => {
    const props = node.props ?? {};
    const classes = ['stack', `gap-${str(props.gap, 'md')}`, `align-${str(props.align, 'stretch')}`];
    if (props.direction === 'horizontal') classes.push('horizontal');
    const root = el('div', classes.join(' '));
    root.append(...renderChildren(node, context));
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
    // Inside a form, a button's action carries the values as they stand.
    on(button, 'click', node.props?.onClick, context, () => context.form?.controller.actionEvent() ?? null);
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
    if (active) panel.append(...renderChildren(active, context));
    root.append(list, panel);
    return root;
  },

  // Rendered by `sdux.tabs`; on its own a tab is just its content.
  'sdux.tab': (node, context) => {
    const root = el('div');
    root.append(...renderChildren(node, context));
    return root;
  },

  'sdux.card': (node, context) => {
    const root = el('section', 'card');
    if (node.props?.title) root.append(el('div', 'card-title', str(node.props.title)));
    root.append(...renderChildren(node, context));
    return root;
  },

  'sdux.page': (node, context) => {
    const root = el('section', 'page');
    const header = el('header', 'page-header');
    header.append(el('h1', 'page-title', str(node.props?.title)));
    if (node.props?.subtitle) header.append(el('p', 'page-subtitle', str(node.props.subtitle)));
    const body = el('div', 'page-body');
    const menu = node.props?.menu;
    const items = typeof menu === 'object' && menu !== null && !Array.isArray(menu) && Array.isArray(menu.items) ? menu.items : [];
    if (items.length > 0) {
      const nav = el('nav', 'page-menu');
      nav.setAttribute('aria-label', str((menu as { label?: unknown }).label, 'Page menu'));
      let group: string | undefined;
      let list: HTMLElement | undefined;
      for (const item of items) {
        if (typeof item !== 'object' || item === null || Array.isArray(item) || typeof item.href !== 'string') continue;
        // Consecutive items of one group share a heading.
        if (!list || str(item.group) !== group) {
          group = str(item.group);
          const section = el('div', 'page-menu-group');
          if (group) section.append(el('div', 'page-menu-heading', group));
          section.append((list = el('ul')));
          nav.append(section);
        }
        const resolved = context.link(item.href);
        const link: HTMLElement = el(resolved ? 'a' : 'span', undefined, str(item.label));
        if (link instanceof HTMLAnchorElement) {
          link.href = resolved && isSafeUrl(resolved.href) ? resolved.href : '#';
          link.rel = 'noopener noreferrer';
          if (resolved && !resolved.internal) link.target = '_blank';
        }
        link.dataset.item = str(item.id);
        if (item.id === (menu as { active?: unknown }).active) link.setAttribute('aria-current', 'page');
        link.addEventListener('click', (event: MouseEvent) => {
          if (!resolved?.internal || event.metaKey || event.ctrlKey || event.shiftKey) return;
          event.preventDefault();
          context.navigate(resolved.to ?? resolved.href);
        });
        const entry = el('li');
        entry.append(link);
        list.append(entry);
      }
      body.append(nav);
    }
    const content = el('div', 'page-content');
    content.append(...renderChildren(node, context));
    body.append(content);
    root.append(header, body);
    return root;
  },

  'sdux.form': (node, context) => {
    const key = context.scope + (node.id ?? `form-${context.forms.anonymous++}`);
    let binding = context.forms.active.get(key);
    if (binding) binding.controller.sync(node);
    else {
      const controller = new FormController(node, { components: context.definitions });
      const created: FormBinding = { controller, refreshers: [] };
      controller.subscribe(() => created.refreshers.forEach((refresh) => refresh()));
      context.forms.active.set(key, (binding = created));
    }
    binding.refreshers = []; // the previous DOM for this form is being replaced
    context.forms.seen.add(key);
    const { controller, refreshers } = binding;

    const form = el('form', 'form');
    form.noValidate = true; // the controller validates, so messages are consistent
    form.dataset.sduxForm = key;
    form.append(...renderChildren(node, { ...context, form: binding }));

    const formError = el('div', 'alert error form-error');
    formError.setAttribute('role', 'alert');
    const submit = el('button', 'primary', str(node.props?.submitLabel, 'Submit'));
    submit.type = 'submit';
    form.append(formError, submit);
    refreshers.push(() => {
      formError.hidden = controller.formError === undefined;
      formError.textContent = controller.formError ?? '';
      submit.disabled = controller.pending;
    });

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const payload = controller.beginSubmit();
      if (!payload) {
        form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
        return;
      }
      const target = action(node.props?.onSubmit);
      if (!target) return void controller.endSubmit(null);
      context.invoke(target, payload).then(
        (result) => controller.endSubmit(result),
        (error: Error) => controller.failSubmit(`Could not submit: ${error.message}`),
      );
    });
    refreshers.forEach((refresh) => refresh());
    return form;
  },

  'sdux.text-input': (node, context) => {
    const kind = node.props?.kind;
    const input = kind === 'multiline' ? el('textarea') : el('input');
    if (input instanceof HTMLInputElement) input.type = kind === 'email' || kind === 'password' ? kind : 'text';
    input.placeholder = str(node.props?.placeholder);
    return field(node, context, input, {
      read: () => input.value,
      write: (value) => (input.value = str(value)),
      event: () => ({ value: input.value }),
    });
  },

  'sdux.number-input': (node, context) => {
    const input = el('input');
    input.type = 'number';
    input.placeholder = str(node.props?.placeholder);
    for (const attribute of ['min', 'max', 'step'] as const) {
      const limit = node.props?.[attribute];
      if (typeof limit === 'number') input[attribute] = String(limit);
    }
    const read = () => (input.value === '' || Number.isNaN(input.valueAsNumber) ? undefined : input.valueAsNumber);
    return field(node, context, input, {
      read,
      write: (value) => (input.value = typeof value === 'number' ? String(value) : ''),
      event: () => ({ value: read() ?? null }),
    });
  },

  'sdux.select': (node, context) => {
    const select = el('select');
    const options = Array.isArray(node.props?.options) ? node.props.options : [];
    for (const option of options) {
      if (typeof option !== 'object' || option === null || Array.isArray(option)) continue;
      const item = el('option', undefined, str(option.label, str(option.value)));
      item.value = str(option.value);
      select.append(item);
    }
    return field(node, context, select, {
      read: () => select.value,
      write: (value) => (select.value = str(value, select.value)),
      event: () => ({ value: select.value }),
    });
  },

  'sdux.checkbox': (node, context) => {
    const input = el('input');
    input.type = 'checkbox';
    return field(node, context, input, {
      read: () => input.checked,
      write: (value) => (input.checked = value === true),
      event: () => ({ checked: input.checked }),
      inline: true,
    });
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
    const resolved = typeof node.props?.href === 'string' ? context.link(node.props.href) : undefined;
    // It leads nowhere, for now at least: a page of an extension that is not in this portal, say. What it says still stands.
    if (!resolved && !action(node.props?.onClick)) return el('span', undefined, str(node.props?.text));
    const link = el('a', undefined, str(node.props?.text));
    // A real href, so middle-click, copy-link and open-in-new-tab all work.
    // The host already rejected unsafe schemes; checking again here is cheap defence in depth.
    link.href = resolved && isSafeUrl(resolved.href) ? resolved.href : '#';
    link.rel = 'noopener noreferrer';
    if (resolved && !resolved.internal) link.target = '_blank';
    link.addEventListener('click', (event) => {
      const target = action(node.props?.onClick);
      if (target) {
        event.preventDefault();
        void context.invoke(target, context.form?.controller.actionEvent() ?? null).catch(() => {});
      } else if (resolved?.internal && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
        event.preventDefault();
        context.navigate(resolved.to ?? resolved.href);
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

  // Content that is not there. The words are the extension's; how each kind looks is the portal's.
  'sdux.status': (node, context) => {
    const kind = str(node.props?.kind, 'empty');
    const root = el('div', `status ${kind}`);
    root.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    root.dataset.kind = kind;
    // Empty: the stylesheet gives each kind its picture.
    const icon = el('div', 'status-icon');
    icon.setAttribute('aria-hidden', 'true');
    root.append(icon, el('div', 'status-title', str(node.props?.title)));
    if (node.props?.text) root.append(el('div', 'status-text', str(node.props.text)));
    if (node.props?.actionLabel && node.props.onAction) {
      const button = el('button', undefined, str(node.props.actionLabel));
      button.type = 'button';
      on(button, 'click', node.props.onAction, context, () => null);
      root.append(button);
    }
    return root;
  },

  'sdux.divider': () => el('hr'),

  // A slot filled by another extension. Below this node everything belongs to
  // that extension, so its handlers replace the page owner's.
  'sdux.partial': (node, context) => {
    const owner = str(node.props?.extension);
    const root = el('div', 'partial');
    root.dataset.sduxOwner = owner;
    const status = node.props?.status;
    if (status === 'ready') {
      const inner: RenderContext = {
        ...context,
        ...context.handlersFor(owner),
        scope: `${context.scope}${owner}:${node.id ?? ''}/`,
        form: undefined,
      };
      root.append(...renderChildren(node, inner));
    } else if (status === 'loading') {
      root.append(el('p', 'muted', 'Loading…'));
    } else {
      const reason = status === 'notFound' ? 'has nothing to show here' : status === 'forbidden' ? 'does not let you see this' : 'could not be shown';
      const box = el('div', 'unsupported', `“${owner}” ${reason}.`);
      box.dataset.status = str(status);
      // What the owner wants the user told, as plain text.
      if (node.props?.message) box.append(el('div', 'status-text', str(node.props.message)));
      root.append(box);
    }
    return root;
  },

  // Optional in the standard vocabulary. This portal has a directory, so it offers it.
  'sdux.identity-input': (node, context) =>
    identityInput(node, {
      controller: context.form?.controller,
      onRefresh: (refresh) => context.form?.refreshers.push(refresh),
      changed: (event) => {
        const target = action(node.props?.onChange);
        if (target) void context.invoke(target, event).catch(() => {});
      },
    }),

  // This portal's own component, defined in portal-shared/components.ts.
  'acme.badge': (node) => el('span', `badge ${str(node.props?.tone, 'neutral')}`, str(node.props?.text)),
}).fallback((node) => el('div', 'unsupported', `Unsupported component: ${node.type}`));

function renderNode(node: SduxNode, context: RenderContext): HTMLElement {
  let element: HTMLElement;
  try {
    element = components.resolve(node.type)!(node, context);
  } catch (error) {
    console.error(`Component "${node.type}" failed to render`, error);
    element = el('div', 'unsupported', `Failed to render: ${node.type}`);
  }
  if (node.id !== undefined) element.dataset.sduxId = node.id;
  element.dataset.sduxType = node.type;

  // Conditions only mean something inside a form, where there are values to test.
  const form = node.type === 'sdux.form' ? undefined : context.form;
  if (form && (node.props?.visibleWhen !== undefined || node.props?.enabledWhen !== undefined)) {
    form.refreshers.push(() => {
      element.hidden = !form.controller.isVisible(node);
      element.inert = !form.controller.isEnabled(node);
    });
  }
  return element;
}

function renderChildren(node: SduxNode, context: RenderContext): HTMLElement[] {
  return (node.children ?? []).map((child) => renderNode(child, context));
}

export interface SurfaceRenderer {
  /** Render a validated tree to DOM. A component that throws is replaced by a placeholder, not the whole page. */
  render(tree: SduxNode): HTMLElement;
}

/** A renderer for one extension's surface. Keep it for as long as the surface lives: it holds form state. */
export function createSurfaceRenderer(
  extensionId: string,
  handlersFor: (extensionId: string) => RenderHandlers,
  definitions: ComponentCatalog,
): SurfaceRenderer {
  const forms: FormStore = { active: new Map(), seen: new Set(), anonymous: 0 };
  return {
    render(tree) {
      forms.seen = new Set();
      forms.anonymous = 0;
      const element = renderNode(tree, { ...handlersFor(extensionId), handlersFor, scope: '', forms, definitions });
      for (const key of [...forms.active.keys()]) if (!forms.seen.has(key)) forms.active.delete(key);
      return element;
    },
  };
}
