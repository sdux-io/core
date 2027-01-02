import { jsonEqual, type Json, type JsonObject } from '@sduxio/core';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { SduxComponent } from './context';
import { useSduxField } from './hooks';

export type IdentityKind = 'user' | 'group' | 'service';

/** Somebody the portal's directory knows. */
export interface DirectoryIdentity {
  id: string;
  displayName: string;
  kind: IdentityKind;
  /** Helps the user tell two people apart, such as an email address. Extensions are not given it. */
  detail?: string;
}

/** Where a portal's identity input gets its people: its own API, called with the user's own session. */
export interface IdentityDirectory {
  /** Those who match what the user typed, best first. `signal` aborts when they have typed more. `text` may be empty. */
  search(text: string, options: { kinds?: readonly IdentityKind[]; signal: AbortSignal }): Promise<readonly DirectoryIdentity[]>;
  /** Who these ids are, to show the user the people an extension supplied. Leave out any the user may not see. */
  lookup(ids: readonly string[], options: { signal: AbortSignal }): Promise<readonly DirectoryIdentity[]>;
}

const KINDS: readonly unknown[] = ['user', 'group', 'service'];
const str = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback);
type Chosen = JsonObject & { id: string };
const chosenIn = (value: unknown): Chosen[] =>
  Array.isArray(value) ? value.filter((item): item is Chosen => typeof item === 'object' && item !== null && typeof (item as { id?: unknown }).id === 'string') : [];

type Results = { found: readonly DirectoryIdentity[] } | 'searching' | 'failed';

/**
 * A plain-HTML `sdux.identity-input`, searching the portal's own directory:
 *
 *     const components = { ...standardComponents, 'sdux.identity-input': createIdentityInput({ search, lookup }) };
 *     createHost({ components: [...standardDefinitions, optional.identityInput] });
 *
 * It is not among `standardComponents`, since only the portal can supply the
 * directory. Call it once, outside any component.
 */
export function createIdentityInput(directory: IdentityDirectory): SduxComponent {
  return function IdentityInput({ node, root }) {
    const props = node.props ?? {};
    const multiple = props.multiple === true;
    const field = useSduxField<Json>(node, props.value);
    const chosen = chosenIn(field.value);
    const kinds = Array.isArray(props.kinds) ? props.kinds.filter((kind): kind is IdentityKind => KINDS.includes(kind)) : undefined;
    const kindsKey = JSON.stringify(kinds);

    const id = useId();
    const input = useRef<HTMLInputElement>(null);
    const [text, setText] = useState('');
    const [open, setOpen] = useState(false);
    const [active, setActive] = useState(0);
    const [results, setResults] = useState<Results>('searching');
    // Names by id, for the user's eyes: they never go into the field's value.
    const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
    const learn = (people: readonly DirectoryIdentity[]) => setNames((current) => new Map([...current, ...people.map((each) => [each.id, each.displayName] as const)]));

    const unknown = JSON.stringify(chosen.map((each) => each.id).filter((each) => !names.has(each)));
    useEffect(() => {
      const ids = JSON.parse(unknown) as string[];
      if (ids.length === 0) return;
      const stop = new AbortController();
      const known = (people: readonly DirectoryIdentity[]) => {
        // Any the directory does not know, or would not say, are shown by id and not asked for again.
        if (!stop.signal.aborted) learn([...ids.map((each) => ({ id: each, displayName: each, kind: 'user' as const })), ...people.filter((each) => ids.includes(each.id))]);
      };
      directory.lookup(ids, { signal: stop.signal }).then(known, () => known([]));
      return () => stop.abort();
    }, [unknown]);

    useEffect(() => {
      if (!open) return;
      const stop = new AbortController();
      setResults('searching');
      // A short wait, so that typing a name is one search and not one a letter.
      const timer = setTimeout(
        () => {
          directory.search(text.trim(), { ...(kindsKey === undefined ? {} : { kinds: JSON.parse(kindsKey) as IdentityKind[] }), signal: stop.signal }).then(
            (found) => stop.signal.aborted || (setResults({ found }), setActive(0)),
            () => stop.signal.aborted || setResults('failed'),
          );
        },
        text === '' ? 0 : 150,
      );
      return () => {
        clearTimeout(timer);
        stop.abort();
      };
    }, [open, text, kindsKey]);

    const change = (next: Chosen[]) => {
      if (jsonEqual(next, chosen)) return;
      field.setValue(next.length === 0 ? undefined : next);
      field.commit({ value: next });
    };
    const pick = (person: DirectoryIdentity) => {
      learn([person]);
      // Only these three: `detail`, and whatever else the directory returned, stays here.
      const picked = { id: person.id, displayName: person.displayName, kind: person.kind };
      change(multiple ? [...chosen, picked] : [picked]);
      setText('');
      setOpen(multiple);
    };

    const options = typeof results === 'object' ? results.found.filter((person) => !chosen.some((each) => each.id === person.id)) : [];
    const keys = (event: KeyboardEvent) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (!open) return setOpen(true);
        if (options.length > 0) setActive((active + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length);
      } else if (event.key === 'Enter' && open) {
        event.preventDefault(); // it chooses; it does not submit the form
        if (options[active]) pick(options[active]);
      } else if (event.key === 'Escape' && open) {
        event.preventDefault(); // or a dialog around it would close as well
        event.stopPropagation();
        setOpen(false);
      }
    };

    return (
      <div className="field identity-input" {...root}>
        <label className="field-label" htmlFor={`${id}-input`}>
          <span>
            {str(props.label, field.name)}
            <span className="required" aria-hidden="true" hidden={!field.required}>
              {' *'}
            </span>
          </span>
        </label>
        {chosen.length > 0 && (
          <ul className="identity-chosen">
            {chosen.map((each) => (
              <li key={each.id} data-identity={each.id}>
                {names.get(each.id) ?? each.id}
                <button
                  type="button"
                  aria-label={`Remove ${names.get(each.id) ?? each.id}`}
                  onClick={() => {
                    change(chosen.filter((other) => other.id !== each.id));
                    input.current?.focus(); // the button is about to go
                    setOpen(false);
                  }}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="identity-search">
          <input
            {...field.control}
            ref={input}
            id={`${id}-input`}
            type="text"
            autoComplete="off"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={`${id}-list`}
            aria-activedescendant={open && options[active] ? `${id}-${active}` : undefined}
            value={text}
            placeholder={str(props.placeholder, chosen.length > 0 && !multiple ? 'Search to choose someone else' : 'Search by name')}
            onChange={(event) => {
              setText(event.target.value);
              setOpen(true);
            }}
            onClick={() => setOpen(true)}
            onKeyDown={keys}
            onBlur={() => {
              // Text nobody was chosen with is not a value, so it does not stay looking like one.
              setText('');
              setOpen(false);
              field.touch();
            }}
          />
          {/* Pressing the mouse on an option must not take focus from the input, which would close the list first. */}
          <div className="identity-list" hidden={!open} onMouseDown={(event) => event.preventDefault()}>
            <div id={`${id}-list`} role="listbox" aria-label={str(props.label, field.name)}>
              {options.map((person, index) => (
                <div key={person.id} id={`${id}-${index}`} role="option" aria-selected={index === active} onClick={() => pick(person)}>
                  {person.displayName} {person.detail === undefined ? null : <span className="muted">{person.detail}</span>}
                </div>
              ))}
            </div>
            <div className="muted" role="status">
              {results === 'searching' ? 'Searching…' : results === 'failed' ? 'The directory could not be searched.' : options.length === 0 ? 'Nobody else matches.' : ''}
            </div>
          </div>
        </div>
        <div className="field-error" id={field.errorId} hidden={field.error === undefined}>
          {field.error ?? ''}
        </div>
      </div>
    );
  };
}
