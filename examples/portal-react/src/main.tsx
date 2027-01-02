import type { OverlayState, RouteCrumb } from '@sduxio/core/host';
import {
  createIdentityInput,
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
} from '@sduxio/react';
import { SduxDevtools } from '@sduxio/devtools/react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { lookupIdentities } from '../../portal-shared/asks';
import { richText } from '../../portal-shared/components';
import { lookupPeople, searchDirectory } from '../../portal-shared/directory';
import { createExampleHost, listApplications, offDefault, profilesOf, setApplication, syncRegistry, type Application } from '../../portal-shared/host';
import { describeOutcome } from '../../portal-shared/outcome';
import { RichText } from './editor';
import { IdentityPicker, pickers } from './identities';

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
// A form field for people. It searches the same directory as the picker below, and extensions see neither.
const IdentityInput = createIdentityInput({ search: (text, { kinds }) => searchDirectory(text, kinds && [...kinds]), lookup: lookupPeople });
const components = { ...standardComponents, 'sdux.identity-input': IdentityInput, 'acme.badge': Badge, 'acme.rich-text': RichText };
// This portal has a rich-text editor, so it offers that contract too. The plain-DOM portal does not.
const host = createExampleHost([richText]);
// An extension that wants people asks for them. The user picks, here in the portal, and the extension gets only those.
host.answer(lookupIdentities, pickers.show(IdentityPicker));

function App() {
  // Owns the address bar: routes the URL the page opened on, follows back/forward
  // and carries out navigation requests from extensions.
  const router = useSduxHistory(host);
  return (
    <SduxProvider host={host} components={components} router={router} onActionError={({ error }) => console.error(`action failed: ${error.message}`)}>
      <Topbar href={(url) => router?.href(url) ?? url} />
      <ProfileBanner />
      <div className="shell">
        <Nav />
        <Main retry={(url) => void router?.navigate(url, { replace: true })} />
      </div>
      <Overlays />
      <pickers.Outlet />
      <Toasts />
      {/* The developer tools: nothing else here knows about them. Leave this out of a production build. */}
      {/* Given `profiles`, they also let the user switch an extension to another version the registry offered them. */}
      <SduxDevtools profiles={profilesOf(host)} />
    </SduxProvider>
  );
}

/**
 * Where the user is: the portal, then the application, then whatever trail
 * the application gave for this page. The first two are the portal's own.
 */
function Topbar({ href }: { href: (url: string) => string }) {
  const { url, title, extensionId, breadcrumbs = [] } = useSduxRoute();
  const navigate = useSduxNavigate();
  const owner = useSduxExtensions().find(({ manifest }) => manifest.id === extensionId)?.manifest;
  const crumbs: RouteCrumb[] = [{ label: 'Home', url: '/' }, ...(owner ? [{ label: owner.name ?? owner.id, url: owner.mount }] : []), ...breadcrumbs];
  useEffect(() => {
    document.title = title ? `${title} · SDUX reference portal` : 'SDUX reference portal';
  }, [title]);
  return (
    <header className="topbar">
      <strong>SDUX reference portal</strong>
      <nav id="breadcrumbs" className="breadcrumbs" aria-label="Breadcrumb">
        <ol>
          {crumbs.map(({ label, url: to }, index) => {
            // The last one is where the user already is.
            const last = index === crumbs.length - 1;
            return (
              <li key={index} aria-current={last ? 'page' : undefined}>
                {to === undefined || last ? (
                  label
                ) : (
                  <a
                    href={href(to)}
                    onClick={(event) => {
                      if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
                      event.preventDefault();
                      navigate(to);
                    }}
                  >
                    {label}
                  </a>
                )}
              </li>
            );
          })}
        </ol>
      </nav>
      <span id="location" className="location">
        {url ?? '/'}
      </span>
    </header>
  );
}

/** Anything not running as everyone else has it is said plainly, on every page. */
function ProfileBanner() {
  const host = useSduxHost();
  const profiles = profilesOf(host);
  const lines = useSyncExternalStore(
    profiles.subscribe,
    () => offDefault(host).join('; '),
  );
  if (!lines) return null;
  return (
    <div id="profile-banner" className="profile-banner" role="status">
      {lines}.
      <button type="button" onClick={() => profiles.reset()}>
        Back to defaults
      </button>
    </div>
  );
}

function Nav() {
  const host = useSduxHost();
  const extensions = useSduxExtensions();
  const { extensionId } = useSduxRoute();
  const navigate = useSduxNavigate();
  // What the registry says can be added to the portal, or taken away again, while it runs.
  const [applications, setApplications] = useState<Application[]>([]);
  useEffect(() => {
    const refresh = () => listApplications().then(setApplications, (error: Error) => console.error(`the catalogue could not be read: ${error.message}`));
    void refresh();
    // Someone else may have changed the registry while this tab was in the background.
    const onFocus = () => void syncRegistry(host).then(refresh, () => undefined);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [host]);
  /** The registry is asked; the portal then takes on whatever the registry now says. */
  const toggle = (id: string, enabled: boolean) =>
    setApplication(host, id, enabled)
      .catch((error: Error) => console.error(`the registry could not be changed: ${error.message}`))
      .then(() => listApplications().then(setApplications, () => undefined));
  return (
    <div className="nav">
      <nav id="nav" className="ext-list" aria-label="Extensions">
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
      {/* Applications that can be added to the portal, or taken away again, while it runs. */}
      <section id="catalogue" className="catalogue" aria-label="Catalogue">
        <h2>Catalogue</h2>
        {applications.map((manifest) => {
          const here = extensions.some((item) => item.manifest.id === manifest.id);
          const name = manifest.name;
          return (
            <div key={manifest.id} className="catalogue-item" data-catalogue={manifest.id}>
              <span>{name}</span>
              <button
                type="button"
                aria-label={`${here ? 'Remove' : 'Add'} ${name}`}
                onClick={() => void toggle(manifest.id, !here)}
              >
                {here ? 'Remove' : 'Add'}
              </button>
            </div>
          );
        })}
      </section>
    </div>
  );
}

/** The main surface shows whichever extension owns the current URL. */
function Main({ retry }: { retry: (url: string) => void }) {
  const host = useSduxHost();
  const route = useSduxRoute();
  const { url, extensionId } = route;
  // A page that is missing, not allowed or failed is the portal's to draw, so it looks the same whichever
  // extension it happened in. The extension contributes one sentence, shown as plain text.
  const page = extensionId === undefined && (url === undefined || url === '/') ? undefined : describeOutcome(host, route);
  return (
    <main id="main" className="surface">
      {page ? (
        <div className={`status outcome ${page.kind}`} data-outcome={page.kind} role={page.kind === 'error' ? 'alert' : 'status'}>
          <div className="status-icon" aria-hidden="true" />
          <div className="status-title">{page.title}</div>
          <div className="status-text">{page.text}</div>
          {page.message === undefined ? null : <div className="status-message">{page.message}</div>}
          {page.retry && url !== undefined ? (
            // The same URL again: the owner is started if it has stopped, and handed the route afresh.
            <button type="button" onClick={() => retry(url)}>
              Try again
            </button>
          ) : null}
        </div>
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

// The portal starts once the registry has said which extensions there are, so the first URL is routed to its owner.
void syncRegistry(host)
  .catch((error: Error) => console.error(`the registry could not be read, so the portal has no extensions: ${error.message}`))
  .then(() => createRoot(document.getElementById('root')!).render(<App />));

// Handy when poking around in devtools.
Object.assign(window, { sduxHost: host });
