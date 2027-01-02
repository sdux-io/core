import { optional, standardDefinitions } from '@sduxio/components';
import { defineAsk, type ExtensionLink, type Json, type JsonSchema, type OutcomeStatus } from '@sduxio/core';
import { applyRegistry, createHost, fetchRegistry, type OverlayState, type RouteCrumb, type SduxHost, type TokenGrant, type TokenRequest } from '@sduxio/core/host';
import { SduxDevtools } from '@sduxio/devtools/react';
import { createAnswers, createIdentityInput, standardComponents, SduxOverlayContent, SduxProvider, SduxSurface, useSduxEvent, useSduxExtensions, useSduxHistory, useSduxHost, useSduxNavigate, useSduxOverlays, useSduxRoute, type IdentityKind, type SduxAnswerProps, type SduxComponents } from '@sduxio/react';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';

/**
 * The portal `sdux-dev` serves. It is an ordinary portal: the real host, the
 * standard components, extensions from a registry document, each started in
 * a worker under its manifest's network policy. What it adds for an author
 * is at the top of the page: anything the host refused, said plainly.
 */
interface PreviewSettings {
  methods: Record<string, Json>;
  asks: Record<string, { answers: Record<string, Json>; params?: JsonSchema; result?: JsonSchema; version?: number }>;
  identities: { id: string; displayName: string; kind?: IdentityKind }[];
  metadata: Record<string, Json>;
  tokens: Record<string, { audience: string; scopes?: string[] }>;
  home: string;
}

/** Unsigned, and proves nothing: enough for an extension to carry on with. */
function demoToken({ extensionId, audience, scopes }: TokenRequest): TokenGrant {
  const expiresAt = Date.now() + 5 * 60_000;
  const part = (value: object) => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return { token: `${part({ alg: 'none', typ: 'JWT' })}.${part({ sub: 'preview-user', aud: audience, azp: extensionId, scp: scopes.join(' '), exp: Math.floor(expiresAt / 1000) })}.`, expiresAt };
}

async function sync(host: SduxHost): Promise<string[]> {
  const { extensions, problems } = await fetchRegistry('/_sdux/registry.json');
  const changes = applyRegistry(host, extensions);
  return [
    ...problems.map((problem) => `The manifest of ${problem.id ?? `extension #${problem.index}`} is not valid: ${problem.message}`),
    ...changes.failed.map((failure) => `${failure.id} could not be registered: ${failure.message}`),
    ...host.unmetRequirements().map((unmet) => `${unmet.extensionId} requires ${unmet.kind} "${unmet.requirement}", which nothing here offers (${unmet.reason})`),
  ];
}

interface Problem {
  key: number;
  who: string;
  text: string;
}

function describeOutcome(host: SduxHost, route: { url?: string; status?: OutcomeStatus; message?: string; link?: ExtensionLink }) {
  const { url = 'this address', status, message, link } = route;
  if (status === 'forbidden') return { kind: status, title: 'You do not have access to this page', text: 'The extension answered “forbidden” for this route.', message, retry: false };
  if (status === 'error') return { kind: status, title: 'This page could not be loaded', text: 'The extension failed or answered “error” for this route.', message, retry: true };
  if (status !== 'notFound') return undefined;
  if (link) {
    const here = host.list().some(({ manifest }) => manifest.id === link.extension);
    return { kind: status, title: `No page for the link “${link.type}” of “${link.extension}”`, text: here ? 'The extension is here, but has registered no such link, or the link’s values do not fit its route.' : 'That extension is not in this preview.', message, retry: false };
  }
  return { kind: status, title: 'Page not found', text: `Nothing lives at ${url}: no extension owns it, or its owner has no such route.`, message, retry: false };
}

/** The standard components, and a field for people over those in the config. */
function componentsFor({ identities }: PreviewSettings): SduxComponents {
  const people = identities.map((each) => ({ kind: 'user' as const, ...each }));
  return {
    ...standardComponents,
    'sdux.identity-input': createIdentityInput({
      search: async (text, { kinds }) => people.filter((each) => (kinds ?? [each.kind]).includes(each.kind) && each.displayName.toLowerCase().includes(text.toLowerCase())),
      lookup: async (ids) => people.filter((each) => ids.includes(each.id)),
    }),
  };
}

function App({ host, settings, startup, components }: { host: SduxHost; settings: PreviewSettings; startup: string[]; components: SduxComponents }) {
  const router = useSduxHistory(host);
  const [problems, setProblems] = useState<Problem[]>(() => startup.map((text, key) => ({ key, who: 'registry', text })));
  const next = useRef(startup.length);
  const report = (who: string, text: string) => setProblems((current) => [...current, { key: next.current++, who, text }].slice(-6));

  // A rebuilt script has a new hash in the registry, so the host replaces the extension and delivers the current page to it.
  useEffect(() => {
    const events = new EventSource('/_sdux/events');
    events.addEventListener('changed', () => {
      void sync(host).then(
        (found) => found.forEach((text) => report('registry', text)),
        (error: Error) => report('registry', error.message),
      );
    });
    return () => events.close();
  }, [host]);

  return (
    <SduxProvider host={host} components={components} router={router} onActionError={({ error }) => report('action', error.message)}>
      <Topbar href={(url) => router?.href(url) ?? url} />
      <div className="shell">
        <Nav home={settings.home} />
        <main id="main" className="surface">
          <Problems problems={problems} report={report} dismiss={(key) => setProblems((current) => current.filter((problem) => problem.key !== key))} />
          <Page retry={(url) => void router?.navigate(url, { replace: true })} />
        </main>
      </div>
      <Overlays />
      <pickers.Outlet />
      <Toasts />
      <SduxDevtools />
    </SduxProvider>
  );
}

/** What a production portal would put in a console. An author should not have to go looking. */
function Problems({ problems, report, dismiss }: { problems: Problem[]; report: (who: string, text: string) => void; dismiss: (key: number) => void }) {
  useSduxEvent('violation', ({ extensionId, method, error }) => report(extensionId, `the portal refused ${method}: ${error.message}`));
  useSduxEvent('status', ({ extensionId, status, reason }) => {
    if (status === 'failed') report(extensionId, `stopped: ${reason ?? 'it failed'}`);
  });
  if (problems.length === 0) return null;
  return (
    <div className="problems" role="alert">
      {problems.map(({ key, who, text }) => (
        <div key={key} className="problem" data-problem={who}>
          <strong>{who}</strong>
          <code>{text}</code>
          <button type="button" aria-label="Dismiss" onClick={() => dismiss(key)}>
            Dismiss
          </button>
        </div>
      ))}
    </div>
  );
}

function Topbar({ href }: { href: (url: string) => string }) {
  const { url, title, extensionId, breadcrumbs = [] } = useSduxRoute();
  const navigate = useSduxNavigate();
  const owner = useSduxExtensions().find(({ manifest }) => manifest.id === extensionId)?.manifest;
  const crumbs: RouteCrumb[] = [{ label: 'Home', url: '/' }, ...(owner ? [{ label: owner.name ?? owner.id, url: owner.mount }] : []), ...breadcrumbs];
  useEffect(() => {
    document.title = title ? `${title} · SDUX preview` : 'SDUX preview';
  }, [title]);
  return (
    <header className="topbar">
      <strong>SDUX preview</strong>
      <nav id="breadcrumbs" className="breadcrumbs" aria-label="Breadcrumb">
        <ol>
          {crumbs.map(({ label, url: to }, index) => {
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

function Nav({ home }: { home: string }) {
  const host = useSduxHost();
  const extensions = useSduxExtensions();
  const { extensionId } = useSduxRoute();
  const navigate = useSduxNavigate();
  return (
    <div className="sidebar">
      <nav id="nav" aria-label="Extensions">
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
      <p className="preview-note">
        Previewing <strong>{home}</strong>. Each extension runs in a worker, under the network policy in its manifest.
      </p>
    </div>
  );
}

function Page({ retry }: { retry: (url: string) => void }) {
  const host = useSduxHost();
  const route = useSduxRoute();
  const { url, extensionId } = route;
  const page = extensionId === undefined && (url === undefined || url === '/') ? undefined : describeOutcome(host, route);
  if (page) {
    return (
      <div className={`status outcome ${page.kind}`} data-outcome={page.kind} role={page.kind === 'error' ? 'alert' : 'status'}>
        <div className="status-icon" aria-hidden="true" />
        <div className="status-title">{page.title}</div>
        <div className="status-text">{page.text}</div>
        {page.message === undefined ? null : <div className="status-message">{page.message}</div>}
        {page.retry && url !== undefined ? (
          <button type="button" onClick={() => retry(url)}>
            Try again
          </button>
        ) : null}
      </div>
    );
  }
  if (extensionId === undefined) return <p className="empty">Open an extension from the left.</p>;
  return <SduxSurface extension={extensionId} empty={<p className="empty">“{extensionId}” has drawn nothing on the “main” surface.</p>} />;
}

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

function OverlayFrame({ overlay }: { overlay: OverlayState }) {
  const host = useSduxHost();
  const name = useSduxExtensions().find(({ manifest }) => manifest.id === overlay.extensionId)?.manifest.name ?? overlay.extensionId;
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  const close = () => host.closeOverlay(overlay.id);
  const shared = { className: `overlay size-${overlay.size ?? 'md'}`, 'data-overlay': overlay.kind, 'aria-label': overlay.title ?? `${overlay.kind} from ${name}` };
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
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      {inside}
    </dialog>
  );
}

const pickers = createAnswers();

/**
 * Stands in for whatever the real portal would show. The author sees what
 * their extension sent, and picks one of the answers written in the config.
 */
function standIn(name: string, answers: Record<string, Json>) {
  return function StandIn({ params, askedBy, answer, dismiss }: SduxAnswerProps) {
    const dialog = useRef<HTMLDialogElement>(null);
    useEffect(() => {
      const element = dialog.current;
      element?.showModal();
      return () => element?.close();
    }, []);
    return (
      <dialog
        ref={dialog}
        className="overlay"
        data-ask={name}
        aria-label={`Answer ${name}`}
        onCancel={(event) => {
          event.preventDefault();
          dismiss();
        }}
      >
        <div className="overlay-head">
          <div className="overlay-title">{name}</div>
          <div className="overlay-from">asked by {askedBy}</div>
        </div>
        <div className="overlay-body stand-in">
          <p>The real portal shows its own picker here. Choose what it should answer.</p>
          {params === undefined || params === null ? null : <pre>{JSON.stringify(params, null, 2)}</pre>}
          {Object.entries(answers).map(([label, value]) => (
            <button key={label} type="button" onClick={() => answer(value)}>
              {label}
            </button>
          ))}
          <button type="button" onClick={dismiss}>
            Cancel
          </button>
        </div>
      </dialog>
    );
  };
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

async function start(): Promise<void> {
  const settings = (await (await fetch('/_sdux/preview.json')).json()) as PreviewSettings;
  const host = createHost({
    surfaces: ['main'],
    components: settings.identities.length === 0 ? standardDefinitions : [...standardDefinitions, optional.identityInput],
    metadata: { theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light', locale: navigator.language, ...settings.metadata },
    overlays: { dialog: true, aside: true },
    ...(Object.keys(settings.tokens).length === 0 ? {} : { tokens: { resources: settings.tokens, acquire: demoToken } }),
  });
  // What each portal method answers is written down in the config; a real portal would compute it.
  for (const [method, answer] of Object.entries(settings.methods)) host.expose(method, () => answer);
  const startup: string[] = [];
  for (const [name, { answers, params = true, result = true, version }] of Object.entries(settings.asks)) {
    try {
      host.answer(defineAsk<Json, Json>({ name, params, result, ...(version === undefined ? {} : { version }) }), pickers.show(standIn(name, answers)));
    } catch (error) {
      startup.push((error as Error).message);
    }
  }
  startup.push(...(await sync(host).catch((error: Error) => [error.message])));
  Object.assign(window, { sduxHost: host });
  createRoot(document.getElementById('root')!).render(<App host={host} settings={settings} startup={startup} components={componentsFor(settings)} />);
}

void start();
