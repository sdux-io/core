import type { Json, SduxNode } from '@sduxio/core';
import { useContext, useEffect, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from 'react';
import { FormContext, OwnerContext, type SduxComponent, type SduxComponentProps, type SduxComponents } from './context';
import { useSduxAction, useSduxField, useSduxForm, useSduxFormBinding, useSduxLink, type SduxField } from './hooks';
import { SduxChildren } from './render';

/**
 * A plain-HTML implementation of the standard component contracts, with class
 * names and no styling. Use it as is, or replace entries with components from
 * your own design system. Text only ever reaches the page as React text, and
 * the only thing an event handler does is hand an action back to the host.
 */

const str = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback);
const isRecord = (value: unknown): value is Record<string, Json | undefined> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Rendered for a type the portal does not know, so an unknown node degrades instead of breaking the page. */
export const Unsupported: SduxComponent = ({ node, root }) => (
  <div className="unsupported" {...root}>
    Unsupported component: {node.type}
  </div>
);

const Stack: SduxComponent = ({ node, root, children }) => {
  const props = node.props ?? {};
  const classes = ['stack', `gap-${str(props.gap, 'md')}`, `align-${str(props.align, 'stretch')}`];
  if (props.direction === 'horizontal') classes.push('horizontal');
  return (
    <div className={classes.join(' ')} {...root}>
      {children}
    </div>
  );
};

const Heading: SduxComponent = ({ node, root }) => {
  const Level = node.props?.level === 2 ? 'h2' : node.props?.level === 3 ? 'h3' : 'h1';
  return <Level {...root}>{str(node.props?.text)}</Level>;
};

const Text: SduxComponent = ({ node, root }) => {
  const variant = node.props?.variant;
  if (variant === 'code') {
    return (
      <code className="text" {...root}>
        {str(node.props?.text)}
      </code>
    );
  }
  return (
    <p className={variant === 'muted' ? 'muted' : undefined} {...root}>
      {str(node.props?.text)}
    </p>
  );
};

const Button: SduxComponent = ({ node, root }) => {
  const invoke = useSduxAction();
  const form = useContext(FormContext);
  return (
    <button
      type="button"
      className={str(node.props?.variant, 'secondary')}
      disabled={node.props?.disabled === true}
      // Inside a form, a button's action carries the values as they stand.
      onClick={() => void invoke(node.props?.onClick, form?.controller.actionEvent() ?? null).catch(() => {})}
      {...root}
    >
      {str(node.props?.label)}
    </button>
  );
};

const Tabs: SduxComponent = ({ node, root }) => {
  const invoke = useSduxAction();
  const tabs = (node.children ?? []).filter((child) => child.type === 'sdux.tab' && child.id !== undefined);
  const active = tabs.find((tab) => tab.id === node.props?.active) ?? tabs[0];
  return (
    <div className="tabs" {...root}>
      <div className="tablist" role="tablist">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={tab === active}
            disabled={tab.props?.disabled === true}
            // Server-driven: the portal reports the click and waits to be told the new `active`.
            onClick={() => void invoke(node.props?.onSelect, { tab: tab.id! }).catch(() => {})}
          >
            {str(tab.props?.label, tab.id)}
          </button>
        ))}
      </div>
      <div className="tabpanel" role="tabpanel">
        {active && <SduxChildren key={active.id} node={active} />}
      </div>
    </div>
  );
};

// Rendered by `sdux.tabs`; on its own a tab is just its content.
const Tab: SduxComponent = ({ root, children }) => <div {...root}>{children}</div>;

const Card: SduxComponent = ({ node, root, children }) => (
  <section className="card" {...root}>
    {node.props?.title ? <div className="card-title">{str(node.props.title)}</div> : null}
    {children}
  </section>
);

interface MenuItem {
  id: string;
  label: string;
  href: string;
  group?: string;
}

/** One entry of a page's menu: a real link the portal follows itself. */
function PageMenuLink({ item, active }: { item: MenuItem; active: boolean }) {
  const link = useSduxLink(item.href);
  const click = (event: MouseEvent) => {
    if (!link?.internal || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    link.navigate();
  };
  return (
    <li>
      {link ? (
        <a href={link.href} rel="noopener noreferrer" target={link.internal ? undefined : '_blank'} aria-current={active ? 'page' : undefined} data-item={item.id} onClick={click}>
          {item.label}
        </a>
      ) : (
        <span aria-current={active ? 'page' : undefined} data-item={item.id}>
          {item.label}
        </span>
      )}
    </li>
  );
}

const Page: SduxComponent = ({ node, root, children }) => {
  const menu = isRecord(node.props?.menu) ? node.props.menu : undefined;
  const items = (Array.isArray(menu?.items) ? menu.items : []).filter(
    (item): item is Json & MenuItem => isRecord(item) && typeof item.id === 'string' && typeof item.label === 'string' && typeof item.href === 'string',
  );
  // Consecutive items of one group share a heading.
  const groups: { name: string; items: MenuItem[] }[] = [];
  for (const item of items) {
    const name = str(item.group);
    const last = groups[groups.length - 1];
    if (last && last.name === name) last.items.push(item);
    else groups.push({ name, items: [item] });
  }
  return (
    <section className="page" {...root}>
      <header className="page-header">
        <h1 className="page-title">{str(node.props?.title)}</h1>
        {node.props?.subtitle ? <p className="page-subtitle">{str(node.props.subtitle)}</p> : null}
      </header>
      <div className="page-body">
        {items.length > 0 ? (
          <nav className="page-menu" aria-label={str(menu?.label, 'Page menu')}>
            {groups.map((group, index) => (
              <div key={index} className="page-menu-group">
                {group.name ? <div className="page-menu-heading">{group.name}</div> : null}
                <ul>
                  {group.items.map((item) => (
                    <PageMenuLink key={item.id} item={item} active={item.id === menu?.active} />
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        ) : null}
        <div className="page-content">{children}</div>
      </div>
    </section>
  );
};

const Form: SduxComponent = ({ node, root, children }) => {
  const binding = useSduxFormBinding(node);
  return (
    <FormContext.Provider value={binding}>
      <FormElement node={node} root={root} disabled={false}>
        {children}
      </FormElement>
    </FormContext.Provider>
  );
};

function FormElement({ node, root, children }: SduxComponentProps) {
  const controller = useSduxForm()!;
  const invoke = useSduxAction();
  const element = useRef<HTMLFormElement>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const payload = controller.beginSubmit();
    if (!payload) {
      // Once the errors are on screen, put the user on the first one.
      setTimeout(() => element.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    if (node.props?.onSubmit === undefined) return void controller.endSubmit(null);
    invoke(node.props.onSubmit, payload).then(
      (result) => controller.endSubmit(result),
      (error: Error) => controller.failSubmit(`Could not submit: ${error.message}`),
    );
  };

  return (
    // The controller validates, so messages are consistent.
    <form ref={element} className="form" noValidate onSubmit={submit} {...root}>
      {children}
      <div className="alert error form-error" role="alert" hidden={controller.formError === undefined}>
        {controller.formError ?? ''}
      </div>
      <button type="submit" className="primary" disabled={controller.pending}>
        {str(node.props?.submitLabel, 'Submit')}
      </button>
    </form>
  );
}

/** Label, control and error message for one field. */
function FieldFrame({ node, root, field, inline, children }: { node: SduxNode; root: SduxComponentProps['root']; field: SduxField<never>; inline?: boolean; children: ReactNode }) {
  const caption = (
    <span>
      {str(node.props?.label, field.name)}
      <span className="required" aria-hidden="true" hidden={!field.required}>
        {' *'}
      </span>
    </span>
  );
  return (
    <div className="field" {...root}>
      <label className={inline ? 'check' : 'field-label'}>
        {inline ? children : caption}
        {inline ? caption : children}
      </label>
      <div className="field-error" id={field.errorId} hidden={field.error === undefined}>
        {field.error ?? ''}
      </div>
    </div>
  );
}

const TextInput: SduxComponent = ({ node, root }) => {
  const field = useSduxField<string>(node, typeof node.props?.value === 'string' ? node.props.value : undefined);
  const committed = useRef(field.value);
  const kind = node.props?.kind;
  const shared = {
    ...field.control,
    value: field.value ?? '',
    placeholder: str(node.props?.placeholder),
    onBlur: () => {
      field.touch();
      // Like the browser's own "change": once the user has finished, and only if something is different.
      if (committed.current !== field.value) field.commit({ value: field.value ?? '' });
      committed.current = field.value;
    },
  };
  return (
    <FieldFrame node={node} root={root} field={field as SduxField<never>}>
      {kind === 'multiline' ? (
        <textarea {...shared} onChange={(event) => field.setValue(event.target.value)} />
      ) : (
        <input {...shared} type={kind === 'email' || kind === 'password' ? kind : 'text'} onChange={(event) => field.setValue(event.target.value)} />
      )}
    </FieldFrame>
  );
};

const parseNumber = (text: string): number | undefined => {
  if (text.trim() === '') return undefined;
  const value = Number(text);
  return Number.isNaN(value) ? undefined : value;
};

const NumberInput: SduxComponent = ({ node, root }) => {
  const field = useSduxField<number>(node, typeof node.props?.value === 'number' ? node.props.value : undefined);
  // What is typed is kept as text ("1." is not yet a number); the field holds the number it amounts to.
  const [text, setText] = useState(field.value === undefined ? '' : String(field.value));
  if (parseNumber(text) !== field.value) setText(field.value === undefined ? '' : String(field.value));
  const committed = useRef(field.value);
  const limit = (key: 'min' | 'max' | 'step') => (typeof node.props?.[key] === 'number' ? (node.props[key] as number) : undefined);
  return (
    <FieldFrame node={node} root={root} field={field as SduxField<never>}>
      <input
        {...field.control}
        type="number"
        value={text}
        placeholder={str(node.props?.placeholder)}
        min={limit('min')}
        max={limit('max')}
        step={limit('step')}
        onChange={(event) => {
          setText(event.target.value);
          field.setValue(parseNumber(event.target.value));
        }}
        onBlur={() => {
          field.touch();
          if (committed.current !== field.value) field.commit({ value: field.value ?? null });
          committed.current = field.value;
        }}
      />
    </FieldFrame>
  );
};

const Select: SduxComponent = ({ node, root }) => {
  const field = useSduxField<string>(node, typeof node.props?.value === 'string' ? node.props.value : undefined);
  const options = (Array.isArray(node.props?.options) ? node.props.options : []).filter(isRecord);
  const first = options.length > 0 ? str(options[0]!.value) : undefined;
  // A select always shows some option; make sure the value agrees with what is on screen.
  const { value, setValue } = field;
  useEffect(() => {
    if (value === undefined && first !== undefined) setValue(first);
  });
  return (
    <FieldFrame node={node} root={root} field={field as SduxField<never>}>
      <select
        {...field.control}
        value={field.value ?? first ?? ''}
        onChange={(event) => {
          field.setValue(event.target.value);
          field.commit({ value: event.target.value });
        }}
        onBlur={field.touch}
      >
        {options.map((option, index) => (
          <option key={index} value={str(option.value)}>
            {str(option.label, str(option.value))}
          </option>
        ))}
      </select>
    </FieldFrame>
  );
};

const Checkbox: SduxComponent = ({ node, root }) => {
  const field = useSduxField<boolean>(node, typeof node.props?.checked === 'boolean' ? node.props.checked : undefined);
  return (
    <FieldFrame node={node} root={root} field={field as SduxField<never>} inline>
      <input
        {...field.control}
        type="checkbox"
        checked={field.value === true}
        onChange={(event) => {
          field.setValue(event.target.checked);
          field.commit({ checked: event.target.checked });
        }}
        onBlur={field.touch}
      />
    </FieldFrame>
  );
};

const Table: SduxComponent = ({ node, root }) => {
  const invoke = useSduxAction();
  const columns = (Array.isArray(node.props?.columns) ? node.props.columns : []).filter(
    (column): column is { key: string; label: string } => isRecord(column) && typeof column.key === 'string',
  );
  const rows = Array.isArray(node.props?.rows) ? node.props.rows : [];
  const onRowSelect = node.props?.onRowSelect;
  return (
    <table {...root}>
      <tbody>
        <tr>
          {columns.map((column) => (
            <th key={column.key}>{str(column.label, column.key)}</th>
          ))}
        </tr>
        {rows.map((row, index) =>
          isRecord(row) ? (
            <tr
              key={index}
              className={onRowSelect === undefined ? undefined : 'selectable'}
              onClick={onRowSelect === undefined ? undefined : () => void invoke(onRowSelect, { index, row: row as Json }).catch(() => {})}
            >
              {columns.map((column) => {
                const value = row[column.key];
                return <td key={column.key}>{value === undefined || value === null ? '' : String(value)}</td>;
              })}
            </tr>
          ) : null,
        )}
      </tbody>
    </table>
  );
};

const Link: SduxComponent = ({ node, root }) => {
  const invoke = useSduxAction();
  const form = useContext(FormContext);
  const link = useSduxLink(node.props?.href);
  const onClick = node.props?.onClick;
  const click = (event: MouseEvent) => {
    if (onClick !== undefined) {
      event.preventDefault();
      void invoke(onClick, form?.controller.actionEvent() ?? null).catch(() => {});
    } else if (link?.internal && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
      event.preventDefault();
      link.navigate();
    }
  };
  // It leads nowhere, for now at least: a page of an extension that is not in this portal, say. What it says still stands.
  if (!link && onClick === undefined) return <span {...root}>{str(node.props?.text)}</span>;
  return (
    // A real href, so middle-click, copy-link and open-in-new-tab all work.
    <a href={link?.href ?? '#'} rel="noopener noreferrer" target={link && !link.internal ? '_blank' : undefined} onClick={click} {...root}>
      {str(node.props?.text)}
    </a>
  );
};

const Alert: SduxComponent = ({ node, root }) => (
  <div className={`alert ${str(node.props?.level, 'info')}`} role="status" {...root}>
    {node.props?.title ? <div className="alert-title">{str(node.props.title)}</div> : null}
    <div>{str(node.props?.text)}</div>
  </div>
);

// Content that is not there. The words are the extension's; how each kind looks is the portal's.
const Status: SduxComponent = ({ node, root }) => {
  const invoke = useSduxAction();
  const kind = str(node.props?.kind, 'empty');
  return (
    <div className={`status ${kind}`} role={kind === 'error' ? 'alert' : 'status'} data-kind={kind} {...root}>
      {/* Empty: a stylesheet gives each kind its picture. */}
      <div className="status-icon" aria-hidden="true" />
      <div className="status-title">{str(node.props?.title)}</div>
      {node.props?.text ? <div className="status-text">{str(node.props.text)}</div> : null}
      {node.props?.actionLabel && node.props.onAction ? (
        <button type="button" onClick={() => void invoke(node.props?.onAction, null).catch(() => {})}>
          {str(node.props.actionLabel)}
        </button>
      ) : null}
    </div>
  );
};

const Divider: SduxComponent = ({ root }) => <hr {...root} />;

// A slot filled by another extension. Below this node everything belongs to
// that extension, so its actions, links and forms are its own.
const Partial: SduxComponent = ({ node, root, children }) => {
  const owner = str(node.props?.extension);
  const status = node.props?.status;
  return (
    <div className="partial" data-sdux-owner={owner} {...root}>
      {status === 'ready' ? (
        <OwnerContext.Provider value={owner}>
          <FormContext.Provider value={undefined}>{children}</FormContext.Provider>
        </OwnerContext.Provider>
      ) : status === 'loading' ? (
        <p className="muted">Loading…</p>
      ) : (
        <div className="unsupported" data-status={str(status)}>
          “{owner}” {status === 'notFound' ? 'has nothing to show here' : status === 'forbidden' ? 'does not let you see this' : 'could not be shown'}.
          {/* What the owner wants the user told, as plain text. */}
          {node.props?.message ? <div className="status-text">{str(node.props.message)}</div> : null}
        </div>
      )}
    </div>
  );
};

/** Every standard component type, implemented in plain HTML. */
export const standardComponents: SduxComponents = {
  'sdux.stack': Stack,
  'sdux.heading': Heading,
  'sdux.text': Text,
  'sdux.button': Button,
  'sdux.tabs': Tabs,
  'sdux.tab': Tab,
  'sdux.card': Card,
  'sdux.page': Page,
  'sdux.form': Form,
  'sdux.text-input': TextInput,
  'sdux.number-input': NumberInput,
  'sdux.select': Select,
  'sdux.checkbox': Checkbox,
  'sdux.table': Table,
  'sdux.link': Link,
  'sdux.alert': Alert,
  'sdux.status': Status,
  'sdux.divider': Divider,
  'sdux.partial': Partial,
};
