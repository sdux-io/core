import { createAnswers, useSduxExtensions, type SduxAnswerProps } from '@sduxio/react';
import { useEffect, useId, useRef, useState } from 'react';
import type { lookupIdentities } from '../../portal-shared/asks';
import { identitiesOf, searchDirectory, startingIds, type DirectoryEntry } from '../../portal-shared/directory';

/** Shows this portal's pickers. Its `Outlet` is rendered once, near the root. */
export const pickers = createAnswers();

/**
 * This portal's identity picker, as a dialog. The plain-DOM portal answers the
 * same ask with an aside. The extension cannot tell which it was, and sees
 * none of what was searched for or offered.
 */
export function IdentityPicker({ params, askedBy, answer, dismiss }: SduxAnswerProps<typeof lookupIdentities>) {
  const name = useSduxExtensions().find(({ manifest }) => manifest.id === askedBy)?.manifest.name ?? askedBy;
  const [text, setText] = useState('');
  const [found, setFound] = useState<DirectoryEntry[]>([]);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const dialog = useRef<HTMLDialogElement>(null);
  const group = useId();

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close(); // gives focus back to what had it
  }, []);
  useEffect(() => void startingIds(params).then(setChosen), [params]);
  useEffect(() => {
    let latest = true;
    void searchDirectory(text, params.kinds).then((entries) => latest && setFound(entries));
    return () => void (latest = false);
  }, [text, params]);

  const toggle = (id: string) => {
    const next = new Set(params.multiple ? chosen : []);
    if (chosen.has(id)) next.delete(id);
    else next.add(id);
    setChosen(next);
  };

  return (
    <dialog
      ref={dialog}
      className="overlay"
      data-ask="lookupIdentities"
      aria-label="Choose from the directory"
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      <div className="overlay-head">
        <div className="overlay-title">Choose from the directory</div>
        <div className="overlay-from">for {name}</div>
      </div>
      <form
        className="overlay-body picker"
        onSubmit={(event) => {
          event.preventDefault();
          void identitiesOf(chosen).then(answer);
        }}
      >
        {/* The extension's own words, so they are marked as its. */}
        {params.reason === undefined ? null : (
          <p className="muted">
            {name} says: “{params.reason}”
          </p>
        )}
        <input type="text" aria-label="Search the directory" placeholder="Search" autoFocus value={text} onChange={(event) => setText(event.target.value)} />
        <div className="picker-list">
          {found.map(({ id, displayName, detail }) => (
            <label key={id} className="check">
              <input type={params.multiple ? 'checkbox' : 'radio'} name={group} checked={chosen.has(id)} onChange={() => toggle(id)} />
              {displayName} <span className="muted">{detail}</span>
            </label>
          ))}
          {found.length === 0 ? <p className="empty">Nobody matches.</p> : null}
        </div>
        <div className="picker-actions">
          <button type="button" onClick={dismiss}>
            Cancel
          </button>
          <button type="submit">Choose {chosen.size}</button>
        </div>
      </form>
    </dialog>
  );
}
