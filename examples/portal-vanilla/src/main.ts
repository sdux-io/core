import {
  bindHistory,
  createHost,
  type ExtensionManifest,
  type OverlayState,
  type TokenGrant,
  type TokenRequest,
} from '@sdux/core/host';
import { components, createSurfaceRenderer, type RenderHandlers, type SurfaceRenderer } from './renderer';

/** Injected by the dev server: the (different) site the example extensions are served from. */
declare const __EXTENSION_ORIGIN__: string;

// Each extension owns the URLs under its mount, which defaults to `/<id>`.
const manifests: ExtensionManifest[] = [
  {
    id: 'hello',
    name: 'Hello',
    mount: '/hello',
    entry: `${__EXTENSION_ORIGIN__}/extension-hello/`,
    // What hello needs from other extensions...
    // ...and from the portal: a token for the shared directory service. `self` needs no entry here.
    requires: { embed: ['customers:/customers/:key/card'], tokens: ['directory'] },
    tokens: { self: { audience: 'api://hello', origins: ['https://hello-api.example.com'] } },
  },
  {
    id: 'customers',
    name: 'Customers',
    entry: `${__EXTENSION_ORIGIN__}/extension-customers/`,
    // ...and who customers lets use what it offers. Access needs both.
    permits: { embed: { '/customers/:key/card': ['hello'] } },
  },
  { id: 'rogue', name: 'Rogue', entry: `${__EXTENSION_ORIGIN__}/extension-rogue/` },
];

/**
 * Stands in for the portal's identity provider. A real portal would exchange
 * its session for a token with this audience (OAuth token exchange,
 * on-behalf-of, MSAL...). This one is unsigned and proves nothing.
 */
function demoToken({ extensionId, audience, scopes }: TokenRequest): TokenGrant {
  const expiresAt = Date.now() + 5 * 60_000;
  const part = (value: object) => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const claims = { sub: 'ada', aud: audience, azp: extensionId, scp: scopes.join(' '), exp: Math.floor(expiresAt / 1000) };
  return { token: `${part({ alg: 'none', typ: 'JWT' })}.${part(claims)}.`, expiresAt };
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const main = $('main');
const nav = $('nav');
const log = $('log');
const toasts = $('toasts');
const overlayRoot = $('overlays');
const locationLabel = $('location');

const host = createHost({
  surfaces: ['main'],
  components: components.types(),
  metadata: { theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light', locale: navigator.language },
  // Short intervals so the "Hang" demo resolves quickly; the defaults are far more relaxed.
  heartbeat: { intervalMs: 1_500, timeoutMs: 1_000, maxMissed: 2 },
  // The kinds of overlay this portal knows how to draw.
  overlays: { dialog: true, aside: true },
  // Extensions get tokens only from the portal, and only for audiences it has agreed to.
  tokens: {
    resources: { directory: { audience: 'https://directory.example.com', scopes: ['user.read'] } },
    acquire: demoToken,
  },
});

// A portal-specific API, available to every extension as `portal.getUser`.
host.expose('portal.getUser', () => ({ name: 'Ada Lovelace' }));

for (const manifest of manifests) host.register(manifest);

// Surface misconfigured grants at startup rather than when a user reaches them.
for (const unmet of host.unmetRequirements()) {
  console.warn(`[portal] ${unmet.extensionId} requires ${unmet.kind} "${unmet.requirement}": ${unmet.reason}`);
}

// ---- one extension is shown at a time ------------------------------------

let current: string | undefined;
const renderers = new Map<string, SurfaceRenderer>();

/** Event handlers bound to one extension. Inside a partial, that is the partial's owner. */
function handlersFor(extensionId: string): RenderHandlers {
  return {
      invoke: (action, event) =>
        host.invoke(extensionId, action, event).catch((error: Error) => {
          write(`action failed: ${error.message}`, 'violation');
          throw error;
        }),
      link: (to) => {
        const target = host.resolveLink(extensionId, to);
        if (target.kind === 'invalid') return undefined;
        return target.kind === 'internal'
          ? { href: router.href(target.url), internal: true }
          : { href: target.url, internal: false };
      },
      navigate: (href) => void router.navigate(href),
  };
}

function rendererFor(extensionId: string): SurfaceRenderer {
  let renderer = renderers.get(extensionId);
  if (!renderer) renderers.set(extensionId, (renderer = createSurfaceRenderer(extensionId, handlersFor)));
  return renderer;
}

/** A surface is redrawn whole, so put keyboard focus back where it was. */
function keepingFocus(redraw: () => void): void {
  const focused = document.activeElement instanceof HTMLElement && main.contains(document.activeElement) ? document.activeElement : undefined;
  const fieldName = focused?.dataset.sduxField;
  const formKey = focused?.closest<HTMLElement>('[data-sdux-form]')?.dataset.sduxForm;
  const nodeId = focused?.closest<HTMLElement>('[data-sdux-id]')?.dataset.sduxId;
  const caret = focused instanceof HTMLInputElement && focused.type === 'text' ? focused.selectionStart : null;
  redraw();
  if (!focused) return;
  const next =
    fieldName !== undefined && formKey !== undefined
      ? main.querySelector<HTMLElement>(`[data-sdux-form="${CSS.escape(formKey)}"] [data-sdux-field="${CSS.escape(fieldName)}"]`)
      : nodeId !== undefined
        ? main.querySelector<HTMLElement>(`[data-sdux-id="${CSS.escape(nodeId)}"]`)
        : null;
  next?.focus();
  if (caret !== null && next instanceof HTMLInputElement) next.setSelectionRange(caret, caret);
}

let notFound = false;

/** Draw the main surface for whichever extension owns the current URL. */
function show(): void {
  const tree = current ? host.getTree(current, 'main') : undefined;
  const message = notFound
    ? `Nothing lives at ${host.location?.url ?? 'this address'}.`
    : !current
      ? 'Open an extension from the left.'
      : !tree
        ? `“${current}” has nothing on screen.`
        : undefined;
  if (message !== undefined) {
    main.replaceChildren(Object.assign(document.createElement('p'), { className: 'empty', textContent: message }));
  } else {
    const extensionId = current!;
    keepingFocus(() => main.replaceChildren(rendererFor(extensionId).render(tree!)));
  }
  renderNav();
}

function renderNav(): void {
  nav.replaceChildren(
    ...host.list().map(({ manifest, status }) => {
      const item = document.createElement('div');
      item.className = 'ext';
      item.dataset.extension = manifest.id;
      item.setAttribute('aria-current', String(manifest.id === current));

      const name = Object.assign(document.createElement('div'), { className: 'ext-name', textContent: manifest.name ?? manifest.id });
      const state = Object.assign(document.createElement('div'), { className: 'ext-status', textContent: status });
      const actions = document.createElement('div');
      actions.className = 'ext-actions';

      const open = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Open' });
      open.disabled = status === 'loading';
      open.addEventListener('click', () => void router.navigate(manifest.mount!));
      const unload = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Unload' });
      unload.disabled = status !== 'active';
      unload.addEventListener('click', () => host.unload(manifest.id, 'closed by user'));

      actions.append(open, unload);
      item.append(name, state, actions);
      return item;
    }),
  );
}

// ---- overlays -------------------------------------------------------------

interface OverlayView {
  frame: HTMLElement;
  body: HTMLElement;
  renderer: SurfaceRenderer;
}
const overlayViews = new Map<string, OverlayView>();
const nameOf = (extensionId: string) => host.list().find(({ manifest }) => manifest.id === extensionId)?.manifest.name ?? extensionId;

/**
 * Draw a dialog or aside. The frame, the title bar and the line saying which
 * extension this is from are the portal's; only the body is the extension's.
 */
function showOverlay(state: OverlayState): void {
  let view = overlayViews.get(state.id);
  if (!view) {
    const frame = document.createElement(state.kind === 'dialog' ? 'dialog' : 'aside');
    frame.className = `overlay size-${state.size ?? 'md'}`;
    frame.dataset.overlay = state.kind;
    const head = Object.assign(document.createElement('div'), { className: 'overlay-head' });
    const title = Object.assign(document.createElement('div'), { className: 'overlay-title', textContent: state.title ?? '' });
    const from = Object.assign(document.createElement('div'), { className: 'overlay-from', textContent: `from ${nameOf(state.extensionId)}` });
    const close = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Close' });
    close.setAttribute('aria-label', 'Close');
    // Closing is the portal's call. The extensions are told afterwards.
    close.addEventListener('click', () => host.closeOverlay(state.id));
    head.append(title, from, close);
    const body = Object.assign(document.createElement('div'), { className: 'overlay-body' });
    frame.append(head, body);
    frame.setAttribute('aria-label', state.title ?? `${state.kind} from ${nameOf(state.extensionId)}`);
    overlayRoot.append(frame);
    if (frame instanceof HTMLDialogElement) {
      // Escape: let the host close it, so everyone hears about it the same way.
      frame.addEventListener('cancel', (event) => {
        event.preventDefault();
        host.closeOverlay(state.id);
      });
      frame.showModal();
    }
    view = { frame, body, renderer: createSurfaceRenderer(state.extensionId, handlersFor) };
    overlayViews.set(state.id, view);
  }
  const placeholder =
    state.status === 'loading' ? 'Loading…' : state.status === 'notFound' ? 'Nothing to show.' : state.status === 'error' ? 'This could not be loaded.' : undefined;
  if (state.tree) view.body.replaceChildren(view.renderer.render(state.tree));
  else view.body.replaceChildren(Object.assign(document.createElement('p'), { className: 'empty', textContent: placeholder ?? '' }));
}

host.on('overlay', (state) => {
  write(`${state.openedBy}: ${state.kind} ${state.id} from ${state.extensionId} is ${state.status}`);
  showOverlay(state);
});
host.on('overlayClosed', ({ id, kind, dismissed }) => {
  write(`${kind} ${id} ${dismissed ? 'dismissed' : 'closed'}`);
  const view = overlayViews.get(id);
  overlayViews.delete(id);
  if (view?.frame instanceof HTMLDialogElement) view.frame.close();
  view?.frame.remove();
});

// ---- host events ----------------------------------------------------------

function write(text: string, className = ''): void {
  const entry = Object.assign(document.createElement('li'), { className, textContent: text });
  log.prepend(entry);
  while (log.children.length > 200) log.lastElementChild!.remove();
}

host.on('render', ({ extensionId, surface, updatedId }) => {
  write(`${extensionId}: ${updatedId ? `update #${updatedId}` : 'render'} → ${surface}`);
  if (extensionId === current) show();
});
host.on('dispose', ({ extensionId, surface }) => {
  write(`${extensionId}: dispose ${surface}`);
  renderers.delete(extensionId); // drops its form state
  if (extensionId === current) show();
});
host.on('status', ({ extensionId, status, reason }) => {
  write(`${extensionId}: ${status}${reason ? ` (${reason})` : ''}`, status === 'failed' ? 'violation' : '');
  renderNav();
});
host.on('violation', ({ extensionId, method, error }) => {
  // A flooding extension can produce thousands of these; keep the log useful.
  if (error.code === -32003 && log.firstElementChild?.textContent?.includes('rate limited')) return;
  const detail = error.code === -32003 ? 'rate limited' : `${method} refused: ${error.message}`;
  write(`${extensionId}: ${detail}`, 'violation');
});
// The URL decides which extension is on screen.
host.on('route', ({ url, extensionId }) => {
  write(`route ${url} → ${extensionId ?? 'nobody'}`);
  current = extensionId;
  notFound = extensionId === undefined && url !== '/';
  locationLabel.textContent = url;
  show();
});
host.on('routed', ({ extensionId, title, notFound: missing, error }) => {
  document.title = title ? `${title} · SDUX reference portal` : 'SDUX reference portal';
  if (error) write(`route failed: ${error}`, 'violation');
  if (extensionId !== undefined && missing !== notFound) {
    notFound = missing;
    show();
  }
});
host.on('navigate', ({ extensionId, to, target }) => {
  write(`${extensionId}: navigate ${to}${target.kind === 'external' ? ' (external)' : ''}`);
});
host.on('notify', ({ extensionId, message, level }) => {
  write(`${extensionId}: notify [${level}] ${message}`);
  const toast = Object.assign(document.createElement('div'), { className: 'toast', textContent: message });
  toasts.append(toast);
  while (toasts.children.length > 4) toasts.firstElementChild!.remove();
  setTimeout(() => toast.remove(), 4_000);
});

// Owns the address bar: routes the URL the page opened on, follows back/forward
// and carries out navigation requests from extensions.
const router = bindHistory(host, {
  onExternal: (url, extensionId) => write(`${extensionId}: external link ${url} not followed`, 'violation'),
});

// Handy when poking around in devtools.
Object.assign(window, { sduxHost: host });
