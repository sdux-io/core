import type { ExtensionLink, OutcomeStatus } from '@sduxio/core';
import { bindHistory, type OverlayState, type RouteCrumb } from '@sduxio/core/host';
import { mountDevtools } from '@sduxio/devtools';
import { lookupIdentities } from '../../portal-shared/asks';
import { createExampleHost, listApplications, offDefault, profilesOf, setApplication, syncRegistry, type Application } from '../../portal-shared/host';
import { describeOutcome, type OutcomePage } from '../../portal-shared/outcome';
import { openIdentityPicker } from './identities';
import { createSurfaceRenderer, type RenderHandlers, type SurfaceRenderer } from './renderer';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const main = $('main');
const nav = $('nav');
const toasts = $('toasts');
const overlayRoot = $('overlays');
const locationLabel = $('location');
const breadcrumbs = $('breadcrumbs');
const catalogueList = $('catalogue');

const host = createExampleHost();

// The developer tools: one call, and nothing else here knows about them. Leave this out of a production build.
// Given `profiles`, they also let the user switch an extension to another version the registry offered them.
const profiles = profilesOf(host);
mountDevtools(host, { profiles });

// Anything not running as everyone else has it is said plainly, on every page.
const profileBanner = $('profile-banner');
function renderProfileBanner(): void {
  const lines = offDefault(host);
  profileBanner.hidden = lines.length === 0;
  const reset = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Back to defaults' });
  reset.addEventListener('click', () => profiles.reset());
  profileBanner.replaceChildren(`${lines.join('; ')}.`, reset);
}
profiles.subscribe(renderProfileBanner);
renderProfileBanner();

// ---- one extension is shown at a time ------------------------------------

let current: string | undefined;
const renderers = new Map<string, SurfaceRenderer>();

/** Event handlers bound to one extension. Inside a partial, that is the partial's owner. */
function handlersFor(extensionId: string): RenderHandlers {
  return {
      invoke: (action, event) =>
        host.invoke(extensionId, action, event).catch((error: Error) => {
          console.error(`action failed: ${error.message}`);
          throw error;
        }),
      link: (to) => {
        const target = host.resolveLink(extensionId, to);
        // Nobody has asked that extension for its links yet. Ask; the `links` event redraws the page.
        if (target.kind === 'pending') void host.findLink(target.url);
        if (target.kind === 'internal') return { href: router.href(target.url), internal: true, to: target.url };
        return target.kind === 'external' ? { href: target.url, internal: false } : undefined;
      },
      navigate: (href) => void router.navigate(href),
  };
}

function rendererFor(extensionId: string): SurfaceRenderer {
  let renderer = renderers.get(extensionId);
  if (!renderer) renderers.set(extensionId, (renderer = createSurfaceRenderer(extensionId, handlersFor, host.components)));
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

/** Why there is no page to show, if there is not: set when the route starts and again when its owner answers. */
let outcome: { status?: OutcomeStatus; message?: string; link?: ExtensionLink } = {};

/**
 * A page that is missing, not allowed or failed. It is the portal's to draw,
 * so it looks the same whichever extension it happened in; the extension
 * contributes one sentence, shown as plain text.
 */
function outcomePage(page: OutcomePage): HTMLElement {
  const box = Object.assign(document.createElement('div'), { className: `status outcome ${page.kind}` });
  box.dataset.outcome = page.kind;
  box.setAttribute('role', page.kind === 'error' ? 'alert' : 'status');
  const icon = Object.assign(document.createElement('div'), { className: 'status-icon' });
  icon.setAttribute('aria-hidden', 'true');
  box.append(
    icon,
    Object.assign(document.createElement('div'), { className: 'status-title', textContent: page.title }),
    Object.assign(document.createElement('div'), { className: 'status-text', textContent: page.text }),
  );
  if (page.message !== undefined) box.append(Object.assign(document.createElement('div'), { className: 'status-message', textContent: page.message }));
  if (page.retry) {
    const retry = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Try again' });
    // The same URL again: the owner is started if it has stopped, and handed the route afresh.
    retry.addEventListener('click', () => void router.navigate(host.location?.url ?? '/', { replace: true }));
    box.append(retry);
  }
  return box;
}

/** Draw everything on screen again, overlays included. */
function redraw(): void {
  show();
  host.overlays().forEach(showOverlay);
}

/** Draw the main surface for whichever extension owns the current URL. */
function show(): void {
  const tree = current ? host.getTree(current, 'main') : undefined;
  const url = host.location?.url;
  const page = current === undefined && url === '/' ? undefined : describeOutcome(host, { ...outcome, ...(url === undefined ? {} : { url }) });
  const message = !current ? 'Open an extension from the left.' : !tree ? `“${current}” has nothing on screen.` : undefined;
  if (page) {
    main.replaceChildren(outcomePage(page));
  } else if (message !== undefined) {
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
  renderCatalogue();
}

/** What the registry says can be added to the portal, or taken away again, while it runs. */
let applications: Application[] = [];
const refreshApplications = (): Promise<void> =>
  listApplications().then(
    (list) => {
      applications = list;
      renderCatalogue();
    },
    (error: Error) => console.error(`the catalogue could not be read: ${error.message}`),
  );
/** The registry is asked; the portal then takes on whatever the registry now says. */
const toggleApplication = (id: string, enabled: boolean): Promise<void> =>
  setApplication(host, id, enabled)
    .catch((error: Error) => console.error(`the registry could not be changed: ${error.message}`))
    .then(refreshApplications);

function renderCatalogue(): void {
  const registered = new Set(host.list().map(({ manifest }) => manifest.id));
  catalogueList.replaceChildren(
    Object.assign(document.createElement('h2'), { textContent: 'Catalogue' }),
    ...applications.map((manifest) => {
      const item = document.createElement('div');
      item.className = 'catalogue-item';
      item.dataset.catalogue = manifest.id;
      const here = registered.has(manifest.id);
      const button = Object.assign(document.createElement('button'), { type: 'button', textContent: here ? 'Remove' : 'Add' });
      button.setAttribute('aria-label', `${here ? 'Remove' : 'Add'} ${manifest.name}`);
      button.addEventListener('click', () => void toggleApplication(manifest.id, !here));
      item.append(Object.assign(document.createElement('span'), { textContent: manifest.name ?? manifest.id }), button);
      return item;
    }),
  );
}

/**
 * Where the user is: the portal, then the application, then whatever trail
 * the application gave for this page. The first two are the portal's own.
 */
let trail: RouteCrumb[] = [];
function renderBreadcrumbs(): void {
  const mount = current ? host.list().find(({ manifest }) => manifest.id === current)?.manifest.mount : undefined;
  const crumbs: RouteCrumb[] = [{ label: 'Home', url: '/' }, ...(current ? [{ label: nameOf(current), url: mount }] : []), ...trail];
  const list = document.createElement('ol');
  crumbs.forEach(({ label, url }, index) => {
    const item = document.createElement('li');
    // The last one is where the user already is.
    if (url === undefined || index === crumbs.length - 1) {
      item.textContent = label;
      if (index === crumbs.length - 1) item.setAttribute('aria-current', 'page');
    } else {
      const link = Object.assign(document.createElement('a'), { href: router.href(url), textContent: label });
      link.addEventListener('click', (event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        event.preventDefault();
        void router.navigate(url);
      });
      item.append(link);
    }
    list.append(item);
  });
  breadcrumbs.replaceChildren(list);
}

// ---- overlays -------------------------------------------------------------

interface OverlayView {
  frame: HTMLElement;
  title: HTMLElement;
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
    const title = Object.assign(document.createElement('div'), { className: 'overlay-title' });
    const from = Object.assign(document.createElement('div'), { className: 'overlay-from', textContent: `from ${nameOf(state.extensionId)}` });
    const close = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Close' });
    close.setAttribute('aria-label', 'Close');
    // Closing is the portal's call. The extensions are told afterwards.
    close.addEventListener('click', () => host.closeOverlay(state.id));
    head.append(title, from, close);
    const body = Object.assign(document.createElement('div'), { className: 'overlay-body' });
    frame.append(head, body);
    overlayRoot.append(frame);
    if (frame instanceof HTMLDialogElement) {
      // Escape: let the host close it, so everyone hears about it the same way.
      frame.addEventListener('cancel', (event) => {
        event.preventDefault();
        host.closeOverlay(state.id);
      });
      frame.showModal();
    }
    view = { frame, title, body, renderer: createSurfaceRenderer(state.extensionId, handlersFor, host.components) };
    overlayViews.set(state.id, view);
  }
  // An extension that has to start first is asked before it can say what the frame is called.
  view.title.textContent = state.title ?? '';
  view.frame.setAttribute('aria-label', state.title ?? `${state.kind} from ${nameOf(state.extensionId)}`);
  const placeholder =
    state.status === 'loading'
      ? 'Loading…'
      : state.status === 'notFound'
        ? 'Nothing to show.'
        : state.status === 'forbidden'
          ? 'You do not have access to this.'
          : state.status === 'error'
            ? 'This could not be loaded.'
            : undefined;
  if (state.tree) view.body.replaceChildren(view.renderer.render(state.tree));
  else view.body.replaceChildren(Object.assign(document.createElement('p'), { className: 'empty', textContent: [placeholder, state.message].filter(Boolean).join(' ') }));
}

host.on('overlay', showOverlay);
host.on('overlayClosed', ({ id }) => {
  const view = overlayViews.get(id);
  overlayViews.delete(id);
  if (view?.frame instanceof HTMLDialogElement) view.frame.close();
  view?.frame.remove();
});

// ---- asks -----------------------------------------------------------------
// An extension that wants people asks for them. The user picks, here in the portal, and the extension gets only those.

host.answer(lookupIdentities, (params, { askedBy, signal }) => openIdentityPicker(overlayRoot, params, { name: nameOf(askedBy), signal }));

// ---- host events ----------------------------------------------------------
// Only what the portal has to act on. The developer tools record everything.

host.on('render', ({ extensionId }) => {
  if (extensionId === current) show();
});
host.on('dispose', ({ extensionId }) => {
  renderers.delete(extensionId); // drops its form state
  if (extensionId === current) show();
});
host.on('status', ({ status }) => (status === 'registered' ? redraw() : renderNav()));
// Links to other extensions come and go with them, and are only known once that extension has been asked.
host.on('links', () => redraw());
// An application was taken out of the portal. One being added is a `status` event.
host.on('unregistered', ({ extensionId }) => {
  renderers.delete(extensionId);
  redraw();
});
// The URL decides which extension is on screen.
host.on('route', ({ url, extensionId, link }) => {
  current = extensionId;
  // Nobody owns the URL: that is known at once. Otherwise the owner has yet to answer.
  outcome = extensionId === undefined ? { status: 'notFound', ...(link ? { link } : {}) } : {};
  locationLabel.textContent = url;
  trail = [];
  renderBreadcrumbs();
  show();
});
host.on('routed', ({ title, breadcrumbs: crumbs, status, message, link }) => {
  trail = crumbs ?? [];
  renderBreadcrumbs();
  document.title = title ? `${title} · SDUX reference portal` : 'SDUX reference portal';
  const before = outcome;
  outcome = { ...(status ? { status } : {}), ...(message === undefined ? {} : { message }), ...(link ? { link } : {}) };
  if (before.status !== outcome.status || before.message !== outcome.message) show();
});
host.on('notify', ({ message }) => {
  const toast = Object.assign(document.createElement('div'), { className: 'toast', textContent: message });
  toasts.append(toast);
  while (toasts.children.length > 4) toasts.firstElementChild!.remove();
  setTimeout(() => toast.remove(), 4_000);
});

// Owns the address bar: routes the URL the page opened on, follows back/forward
// and carries out navigation requests from extensions.
// It starts once the registry has said which extensions there are, so the first URL is routed to its owner.
let router!: ReturnType<typeof bindHistory>;
void syncRegistry(host)
  .catch((error: Error) => console.error(`the registry could not be read, so the portal has no extensions: ${error.message}`))
  .then(() => {
    router = bindHistory(host, {
      onExternal: (url, extensionId) => console.warn(`${extensionId}: external link ${url} not followed`),
    });
  });
void refreshApplications();
// Someone else may have changed the registry while this tab was in the background.
window.addEventListener('focus', () => void syncRegistry(host).then(refreshApplications, () => undefined));

// Handy when poking around in devtools.
Object.assign(window, { sduxHost: host });
