import { createHost, type ExtensionManifest } from '@sdux/core/host';
import { components, createSurfaceRenderer, type SurfaceRenderer } from './renderer';

/** Injected by the dev server: the (different) site the example extensions are served from. */
declare const __EXTENSION_ORIGIN__: string;

const manifests: ExtensionManifest[] = [
  { id: 'hello', name: 'Hello', entry: `${__EXTENSION_ORIGIN__}/extension-hello/` },
  { id: 'rogue', name: 'Rogue', entry: `${__EXTENSION_ORIGIN__}/extension-rogue/` },
];

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const main = $('main');
const nav = $('nav');
const log = $('log');
const toasts = $('toasts');
const locationLabel = $('location');

const host = createHost({
  surfaces: ['main'],
  components: components.types(),
  metadata: { theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light', locale: navigator.language },
  // Short intervals so the "Hang" demo resolves quickly; the defaults are far more relaxed.
  heartbeat: { intervalMs: 1_500, timeoutMs: 1_000, maxMissed: 2 },
});

// A portal-specific API, available to every extension as `portal.getUser`.
host.expose('portal.getUser', () => ({ name: 'Ada Lovelace' }));

for (const manifest of manifests) host.register(manifest);

// ---- one extension is shown at a time ------------------------------------

let current: string | undefined;
const renderers = new Map<string, SurfaceRenderer>();

function rendererFor(extensionId: string): SurfaceRenderer {
  let renderer = renderers.get(extensionId);
  if (!renderer) {
    renderer = createSurfaceRenderer({
      invoke: (action, event) =>
        host.invoke(extensionId, action, event).catch((error: Error) => {
          write(`action failed: ${error.message}`, 'violation');
          throw error;
        }),
      navigate,
    });
    renderers.set(extensionId, renderer);
  }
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

function show(extensionId: string | undefined): void {
  current = extensionId;
  const tree = extensionId ? host.getTree(extensionId, 'main') : undefined;
  if (!extensionId || !tree) {
    const message = extensionId ? `“${extensionId}” has nothing on screen.` : 'Open an extension from the left.';
    main.replaceChildren(Object.assign(document.createElement('p'), { className: 'empty', textContent: message }));
  } else {
    keepingFocus(() => main.replaceChildren(rendererFor(extensionId).render(tree)));
  }
  renderNav();
}

function navigate(to: string): void {
  locationLabel.textContent = to;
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
      open.addEventListener('click', () => {
        show(manifest.id);
        host.load(manifest.id).catch((error: Error) => write(`${manifest.id}: ${error.message}`, 'violation'));
      });
      const unload = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Unload' });
      unload.disabled = status !== 'active';
      unload.addEventListener('click', () => host.unload(manifest.id, 'closed by user'));

      actions.append(open, unload);
      item.append(name, state, actions);
      return item;
    }),
  );
}

// ---- host events ----------------------------------------------------------

function write(text: string, className = ''): void {
  const entry = Object.assign(document.createElement('li'), { className, textContent: text });
  log.prepend(entry);
  while (log.children.length > 200) log.lastElementChild!.remove();
}

host.on('render', ({ extensionId, surface, updatedId }) => {
  write(`${extensionId}: ${updatedId ? `update #${updatedId}` : 'render'} → ${surface}`);
  if (extensionId === current) show(extensionId);
});
host.on('dispose', ({ extensionId, surface }) => {
  write(`${extensionId}: dispose ${surface}`);
  renderers.delete(extensionId); // drops its form state
  if (extensionId === current) show(extensionId);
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
host.on('navigate', ({ extensionId, to }) => {
  write(`${extensionId}: navigate ${to}`);
  navigate(to);
});
host.on('notify', ({ extensionId, message, level }) => {
  write(`${extensionId}: notify [${level}] ${message}`);
  const toast = Object.assign(document.createElement('div'), { className: 'toast', textContent: message });
  toasts.append(toast);
  while (toasts.children.length > 4) toasts.firstElementChild!.remove();
  setTimeout(() => toast.remove(), 4_000);
});

show(undefined);

// Handy when poking around in devtools.
Object.assign(window, { sduxHost: host });
