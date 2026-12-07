import type { OverlayState } from '@sdux/core/host';
import {
  SduxOverlayContent,
  SduxProvider,
  SduxSurface,
  standardComponents,
  useSduxEvent,
  useSduxExtensions,
  useSduxHistory,
  useSduxHost,
  useSduxNavigate,
  useSduxOverlays,
  useSduxRoute,
  type SduxComponent,
} from '@sdux/react';
import { SduxDevtools } from '@sdux/devtools/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { richText } from '../../portal-shared/components';
import { createExampleHost } from '../../portal-shared/host';
import { RichText } from './editor';

/**
 * The reference portal again, in React. The host, the extensions and the
 * protocol are exactly those of the plain-DOM portal; only the drawing differs.
 *
 * `standardComponents` is a plain-HTML set. A real portal would replace
 * entries with its own design system, and add an entry for each component
 * of its own that it has defined.
 */
const Badge: SduxComponent = ({ node, root }) => (
  <span className={`badge ${typeof node.props?.tone === 'string' ? node.props.tone : 'neutral'}`} {...root}>
    {String(node.props?.text ?? '')}
  </span>
);
const components = { ...standardComponents, 'acme.badge': Badge, 'acme.rich-text': RichText };
// This portal has a rich-text editor, so it offers that contract too. The plain-DOM portal does not.
const host = createExampleHost([richText]);

function App() {
  // Owns the address bar: routes the URL the page opened on, follows back/forward
  // and carries out navigation requests from extensions.
  const router = useSduxHistory(host);
  const [log, write] = useLog();
  return (
    <SduxProvider host={host} components={components} router={router} onActionError={({ error }) => write(`action failed: ${error.message}`, 'violation')}>
      <Topbar />
      <div className="shell">
        <Nav />
        <Main />
        <HostLog entries={log} write={write} />
      </div>
      <Overlays />
      <Toasts />
      {/* The developer tools: nothing else here knows about them. Leave this out of a production build. */}
      <SduxDevtools />
    </SduxProvider>
  );
}

function Topbar() {
  const { url, title } = useSduxRoute();
  useEffect(() => {
    document.title = title ? `${title} · SDUX reference portal` : 'SDUX reference portal';
  }, [title]);
  return (
    <header className="topbar">
      <strong>SDUX reference portal</strong>
      <span id="location" className="location">
        {url ?? '/'}
      </span>
    </header>
  );
}

function Nav() {
  const host = useSduxHost();
  const extensions = useSduxExtensions();
  const { extensionId } = useSduxRoute();
  const navigate = useSduxNavigate();
  return (
    <nav id="nav" className="nav" aria-label="Extensions">
      {extensions.map(({ manifest, status }) => (
        <div key={manifest.id} className="ext" data-extension={manifest.id} aria-current={manifest.id === extensionId}>
          <div className="ext-name">{manifest.name ?? manifest.id}</div>
          <div className="ext-status">{status}</div>
          <div className="ext-actions">
            <button type="button" disabled={status === 'loading'} onClick={() => navigate(manifest.mount!)}>
              Open
            </button>
            <button type="button" disabled={status !== 'active'} onClick={() => host.unload(manifest.id, 'closed by user')}>
              Unload
            </button>
          </div>
        </div>
      ))}
    </nav>
  );
}

/** The main surface shows whichever extension owns the current URL. */
function Main() {
  const { url, extensionId, notFound } = useSduxRoute();
  const nowhere = notFound || (extensionId === undefined && url !== undefined && url !== '/');
  return (
    <main id="main" className="surface">
      {nowhere ? (
        <p className="empty">Nothing lives at {url ?? 'this address'}.</p>
      ) : extensionId === undefined ? (
        <p className="empty">Open an extension from the left.</p>
      ) : (
        // React updates the page in place, so focus and what the user typed survive a re-render with no extra work.
        <SduxSurface extension={extensionId} empty={<p className="empty">“{extensionId}” has nothing on screen.</p>} />
      )}
    </main>
  );
}

// ---- overlays -------------------------------------------------------------

function Overlays() {
  const overlays = useSduxOverlays();
  return (
    <div id="overlays">
      {overlays.map((overlay) => (
        <OverlayFrame key={overlay.id} overlay={overlay} />
      ))}
    </div>
  );
}

/**
 * The frame, the title bar and the line saying which extension this is from
 * are the portal's; only the body is the extension's.
 */
function OverlayFrame({ overlay }: { overlay: OverlayState }) {
  const host = useSduxHost();
  const name = useSduxExtensions().find(({ manifest }) => manifest.id === overlay.extensionId)?.manifest.name ?? overlay.extensionId;
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  // Closing is the portal's call. The extensions are told afterwards.
  const close = () => host.closeOverlay(overlay.id);

  const shared = {
    className: `overlay size-${overlay.size ?? 'md'}`,
    'data-overlay': overlay.kind,
    'aria-label': overlay.title ?? `${overlay.kind} from ${name}`,
  };
  const inside = (
    <>
      <div className="overlay-head">
        <div className="overlay-title">{overlay.title ?? ''}</div>
        <div className="overlay-from">from {name}</div>
        <button type="button" aria-label="Close" onClick={close}>
          Close
        </button>
      </div>
      <div className="overlay-body">
        <SduxOverlayContent overlay={overlay} />
      </div>
    </>
  );
  if (overlay.kind === 'aside') return <aside {...shared}>{inside}</aside>;
  return (
    <dialog
      ref={dialog}
      {...shared}
      // Escape: let the host close it, so everyone hears about it the same way.
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      {inside}
    </dialog>
  );
}

// ---- host events ----------------------------------------------------------

interface LogEntry {
  key: number;
  text: string;
  className: string;
}
type Write = (text: string, className?: string) => void;

function useLog(): [LogEntry[], Write] {
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const next = useRef(0);
  const write = useCallback<Write>((text, className = '') => {
    setEntries((current) => {
      // A flooding extension can produce thousands of these; keep the log useful.
      if (text.endsWith(': rate limited') && current[0]?.text.includes('rate limited')) return current;
      return [{ key: next.current++, text, className }, ...current].slice(0, 200);
    });
  }, []);
  return [entries, write];
}

function HostLog({ entries, write }: { entries: LogEntry[]; write: Write }) {
  useSduxEvent('render', ({ extensionId, surface, updatedId, patchedIds }) => write(`${extensionId}: ${updatedId ? `update #${updatedId}` : patchedIds ? `patch ${patchedIds.map((id) => `#${id}`).join(' ')}` : 'render'} → ${surface}`));
  useSduxEvent('dispose', ({ extensionId, surface }) => write(`${extensionId}: dispose ${surface}`));
  useSduxEvent('status', ({ extensionId, status, reason }) => write(`${extensionId}: ${status}${reason ? ` (${reason})` : ''}`, status === 'failed' ? 'violation' : ''));
  useSduxEvent('violation', ({ extensionId, method, error }) =>
    write(`${extensionId}: ${error.code === -32003 ? 'rate limited' : `${method} refused: ${error.message}`}`, 'violation'),
  );
  useSduxEvent('route', ({ url, extensionId }) => write(`route ${url} → ${extensionId ?? 'nobody'}`));
  useSduxEvent('routed', ({ error }) => error && write(`route failed: ${error}`, 'violation'));
  useSduxEvent('navigate', ({ extensionId, to, target }) => {
    write(`${extensionId}: navigate ${to}${target.kind === 'external' ? ' (external)' : ''}`);
    if (target.kind === 'external') write(`${extensionId}: external link ${target.url} not followed`, 'violation');
  });
  useSduxEvent('notify', ({ extensionId, message, level }) => write(`${extensionId}: notify [${level}] ${message}`));
  useSduxEvent('overlay', (state) => write(`${state.openedBy}: ${state.kind} ${state.id} from ${state.extensionId} is ${state.status}`));
  useSduxEvent('overlayClosed', ({ id, kind, dismissed }) => write(`${kind} ${id} ${dismissed ? 'dismissed' : 'closed'}`));
  return (
    <aside className="log">
      <h2>Host events</h2>
      <ol id="log">
        {entries.map((entry) => (
          <li key={entry.key} className={entry.className}>
            {entry.text}
          </li>
        ))}
      </ol>
    </aside>
  );
}

function Toasts() {
  const [toasts, setToasts] = useState<{ key: number; message: string }[]>([]);
  const next = useRef(0);
  useSduxEvent('notify', ({ message }) => {
    const key = next.current++;
    setToasts((current) => [...current, { key, message }].slice(-4));
    setTimeout(() => setToasts((current) => current.filter((toast) => toast.key !== key)), 4_000);
  });
  return (
    <div id="toasts" className="toasts" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.key} className="toast">
          {toast.message}
        </div>
      ))}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);

// Handy when poking around in devtools.
Object.assign(window, { sduxHost: host });
