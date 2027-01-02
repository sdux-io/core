import type { SduxNode } from '@sduxio/core';
import { followRebuilds, isLoopback, type RebuildFollower } from './rebuilds';
import type { SduxHost, SduxProfiles } from '@sduxio/core/host';
import { createInspector, type InspectedExtension, type Inspector, type InspectorEntry, type InspectorOptions } from './inspector';
import { icon } from './icons';
import { STYLES } from './styles';

export type DevtoolsTab = 'extensions' | 'events' | 'messages' | 'surfaces' | 'portal' | 'profiles';
export type DevtoolsPosition = 'bottom' | 'right';

export interface DevtoolsOptions extends InspectorOptions {
  /** Where to put the tools' element. Default `document.body`. */
  container?: HTMLElement;
  /** Start open. Default: as it was left last time, or closed. */
  open?: boolean;
  /** Which edge the panel sits on. Default: as last time, or `bottom`. */
  position?: DevtoolsPosition;
  /**
   * How large the panel starts, in pixels: its height when docked at the
   * bottom, its width when docked right. Default: as it was last dragged to,
   * or about 45% of the window's height and 480 wide.
   */
  size?: { bottom?: number; right?: number };
  /**
   * Make room for the panel instead of covering the page: while it is open,
   * the page is given padding on the docked edge, as much as the panel takes.
   * Default: as last time, or true. The button in the panel's header turns
   * it off for a layout it does not suit.
   */
  push?: boolean;
  /** The tab to start on. Default: as last time, or `extensions`. */
  tab?: DevtoolsTab;
  /** Show the small button that opens the panel. Default true; without it, call `open()` yourself. */
  launcher?: boolean;
  /** Toggle the panel with Alt+Shift+D. Default true. */
  hotkey?: boolean;
  /** Remember open, position, size, push and tab in `localStorage` under this key. Default `sdux-devtools`; `false` to remember nothing. */
  storageKey?: string | false;
  /**
   * The portal's profiles (`createProfiles`). With this the panel has a
   * Profiles tab, to run an extension from another of the versions the
   * registry offered: a canary build, a local one. Only what was offered
   * can be chosen.
   */
  profiles?: SduxProfiles;
  /**
   * Reload an extension when the copy on the developer's machine is
   * rebuilt. Applies only to an extension running from a profile whose
   * script is on this machine, and listens only where that script is served
   * (as `sdux-dev` offers). Default true when `profiles` is given.
   */
  followRebuilds?: boolean;
}

export interface Devtools {
  /** The record behind the panel, for a tool of your own. */
  readonly inspector: Inspector;
  /** The element added to the page. The panel is in its shadow root. */
  readonly element: HTMLElement;
  readonly isOpen: boolean;
  open(tab?: DevtoolsTab): void;
  close(): void;
  toggle(): void;
  /** Remove the tools and stop listening to the host. */
  destroy(): void;
}

const STANDARD_TABS: [DevtoolsTab, string][] = [
  ['extensions', 'Extensions'],
  ['events', 'Events'],
  ['messages', 'Messages'],
  ['surfaces', 'Surfaces'],
  ['portal', 'Portal'],
];
/** The most log lines drawn at once. The record itself may hold more. */
const MAX_ROWS = 300;
const MAX_JSON = 20_000;

type Attrs = Record<string, string | boolean | undefined>;
/**
 * Everything on screen is built here, and text only ever goes in as text:
 * names, messages and payloads come from extensions and are not to be trusted.
 */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, children: (Node | string | false | undefined)[] = []): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue;
    if (name === 'text') node.textContent = String(value);
    else node.setAttribute(name, value === true ? '' : value);
  }
  for (const child of children) if (child !== false && child !== undefined) node.append(child);
  return node;
}

function json(value: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    text = String(value);
  }
  return text.length > MAX_JSON ? `${text.slice(0, MAX_JSON)}\n… (${text.length} characters in all)` : text;
}

const clock = (time: number): string => {
  const at = new Date(time);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}.${String(at.getMilliseconds()).padStart(3, '0')}`;
};

/**
 * Add the developer tools to a page: a small button, and a panel showing the
 * host's extensions, events, messages, trees and what the portal offers.
 * One call is all the wiring there is:
 *
 *     if (import.meta.env.DEV) mountDevtools(host);
 *
 * The panel shows what extensions send, so it is for development: do not
 * mount it for your users.
 */
const GLOBAL = '__SDUX_DEVTOOLS__';

export function mountDevtools(host: SduxHost, options: DevtoolsOptions = {}): Devtools {
  const inspector = createInspector(host, options);
  const profiles = options.profiles;
  // The Profiles tab is there only for a portal that has profiles to choose between.
  const TABS: [DevtoolsTab, string][] = profiles ? [...STANDARD_TABS, ['profiles', 'Profiles']] : STANDARD_TABS;
  const storageKey = options.storageKey === undefined ? 'sdux-devtools' : options.storageKey;
  const remembered = ((): { open?: boolean; position?: DevtoolsPosition; tab?: DevtoolsTab; push?: unknown; size?: { bottom?: unknown; right?: unknown } } => {
    if (storageKey === false) return {};
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
      return typeof stored === 'object' && stored !== null ? stored : {};
    } catch {
      return {}; // no storage here, or something else's data under our key
    }
  })();
  const valid = <T extends string>(value: unknown, allowed: readonly T[]): T | undefined => (allowed.includes(value as T) ? (value as T) : undefined);

  let isOpen = options.open ?? remembered.open === true;
  let position: DevtoolsPosition = options.position ?? valid(remembered.position, ['bottom', 'right']) ?? 'bottom';
  let tab: DevtoolsTab = options.tab ?? valid(remembered.tab, TABS.map(([id]) => id)) ?? 'extensions';
  const pixels = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined);
  const storedSize = typeof remembered.size === 'object' && remembered.size !== null ? remembered.size : {};
  /** What the person, or the portal, set. An edge with nothing here keeps the stylesheet's size. */
  const size: { bottom?: number | undefined; right?: number | undefined } = {
    bottom: pixels(options.size?.bottom) ?? pixels(storedSize.bottom),
    right: pixels(options.size?.right) ?? pixels(storedSize.right),
  };
  let push = options.push ?? (typeof remembered.push === 'boolean' ? remembered.push : true);
  let destroyed = false;
  const remember = () => {
    if (storageKey === false) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify({ open: isOpen, position, tab, size, push }));
    } catch {
      // nowhere to keep it
    }
  };

  // What the person has set in the panel: kept across redraws.
  const filter = { text: '', extension: '', problems: false, heartbeats: false };
  const expanded = new Set<number>();
  const openNodes = new Set<string>();

  const element = el('div', { 'data-sdux-devtools': true });
  const shadow = element.attachShadow({ mode: 'open' });
  const count = el('span', { class: 'count', hidden: true });
  const launcher = el('button', { type: 'button', class: 'launcher', 'aria-label': 'Open SDUX developer tools', hidden: options.launcher === false }, ['SDUX', count]);
  const tabButtons = new Map<DevtoolsTab, HTMLButtonElement>();
  const tablist = el('div', { role: 'tablist', 'aria-label': 'Developer tools' });
  for (const [id, label] of TABS) {
    const button = el('button', { type: 'button', role: 'tab', 'data-tab': id, text: label });
    button.addEventListener('click', () => api.open(id));
    tabButtons.set(id, button);
    tablist.append(button);
  }
  const dock = (to: DevtoolsPosition, label: string) => {
    const button = el('button', { type: 'button', class: 'icon', 'data-dock': to, 'aria-label': label, title: label }, [icon(`dock-${to}`)]);
    button.addEventListener('click', () => {
      position = to;
      remember();
      draw();
    });
    return button;
  };
  const docks: Record<DevtoolsPosition, HTMLButtonElement> = { bottom: dock('bottom', 'Dock to bottom'), right: dock('right', 'Dock to right') };
  const pusher = el('button', { type: 'button', class: 'icon', 'data-push': true, 'aria-label': 'Make room for the panel', title: 'Make room for the panel: the page is pushed aside, not covered' }, [icon('push')]);
  pusher.addEventListener('click', () => {
    push = !push;
    remember();
    draw();
  });
  const closer = el('button', { type: 'button', class: 'icon', 'aria-label': 'Close developer tools', title: 'Close' }, [icon('close')]);
  // The edge facing the page: drag it, or focus it and use the arrow keys.
  const resizer = el('div', { class: 'resizer', role: 'separator', tabindex: '0', 'aria-label': 'Resize developer tools', title: 'Drag to resize; double-click to reset' });
  /** Only the docked axis is ever set; the other, and the limits on both, are the stylesheet's. */
  const applySize = () => {
    const set = size[position];
    panel.style.height = position === 'bottom' && set !== undefined ? `${set}px` : '';
    panel.style.width = position === 'right' && set !== undefined ? `${set}px` : '';
    resizer.setAttribute('aria-orientation', position === 'bottom' ? 'horizontal' : 'vertical');
  };
  // ---- making room: the page gets padding where the panel is ---------------
  const page = document.documentElement;
  const EDGES = ['bottom', 'right'] as const;
  /** The page's own padding on each edge, read when room is first made, and what its inline style said. */
  let before: Record<DevtoolsPosition, { inline: string; own: number }> | undefined;
  let reserved = '';
  const reserve = () => {
    const box = isOpen && push && !destroyed ? panel.getBoundingClientRect() : undefined;
    const room = { bottom: box && position === 'bottom' ? Math.round(box.height) : 0, right: box && position === 'right' ? Math.round(box.width) : 0 };
    const key = `${room.bottom}/${room.right}`;
    if (key === reserved) return;
    reserved = key;
    if (!before) {
      const style = getComputedStyle(page);
      before = {
        bottom: { inline: page.style.paddingBottom, own: parseFloat(style.paddingBottom) || 0 },
        right: { inline: page.style.paddingRight, own: parseFloat(style.paddingRight) || 0 },
      };
    }
    for (const edge of EDGES) {
      const property = edge === 'bottom' ? 'paddingBottom' : 'paddingRight';
      page.style[property] = room[edge] > 0 ? `${before[edge].own + room[edge]}px` : before[edge].inline;
      // For what padding cannot move, such as fixed elements: `bottom: var(--sdux-devtools-bottom, 0px)`.
      if (room[edge] > 0) page.style.setProperty(`--sdux-devtools-${edge}`, `${room[edge]}px`);
      else page.style.removeProperty(`--sdux-devtools-${edge}`);
    }
    if (room.bottom === 0 && room.right === 0) before = undefined;
  };
  const toolbar = el('div', { class: 'toolbar' });
  const content = el('div', { class: 'content', role: 'tabpanel' });
  const panel = el('section', { class: 'panel', 'aria-label': 'SDUX developer tools' }, [
    el('header', {}, [el('span', { class: 'brand', text: 'SDUX' }), tablist, el('span', { class: 'spacer' }), pusher, docks.bottom, docks.right, closer]),
    resizer,
    toolbar,
    content,
  ]);
  shadow.append(el('style', { text: STYLES }), el('div', { class: 'root' }, [launcher, panel]));

  // ---- tabs ---------------------------------------------------------------

  const act = (label: string, run: () => unknown, disabled = false): HTMLButtonElement => {
    const button = el('button', { type: 'button', text: label, disabled });
    button.addEventListener('click', () => {
      try {
        // Loading can fail for reasons the Events tab will show; nothing more to do with it here.
        void Promise.resolve(run()).catch(() => undefined);
      } catch {
        // likewise
      }
    });
    return button;
  };

  const extensionCard = (extension: InspectedExtension): HTMLElement => {
    const { manifest, status } = extension;
    const id = manifest.id;
    const running = status === 'active' || status === 'loading';
    const unmet = inspector.unmet().filter((entry) => entry.extensionId === id);
    const grants = { ...(manifest.requires ? { requires: manifest.requires } : {}), ...(manifest.permits ? { permits: manifest.permits } : {}) };
    const methods = (manifest.methods ?? []).map((method) => method.name);
    return el('article', { class: 'card', 'data-id': id }, [
      el('h3', {}, [
        manifest.name ?? id,
        el('span', { class: 'id', text: id }),
        el('span', { class: 'badge', 'data-status': status, text: status }),
        manifest.profile !== undefined && el('span', { class: 'badge', 'data-kind': 'profile', text: manifest.profile }),
        extension.violations > 0 && el('span', { class: 'badge', 'data-kind': 'bad', text: `${extension.violations} refused` }),
      ]),
      el('dl', {}, [
        manifest.profile !== undefined && el('dt', { text: 'profile' }),
        manifest.profile !== undefined && el('dd', { text: manifest.profile }),
        el('dt', { text: 'mount' }),
        el('dd', { text: manifest.mount ?? `/${id}` }),
        el('dt', { text: manifest.script === undefined ? 'entry' : 'script (worker)' }),
        el('dd', { text: manifest.script ?? manifest.entry ?? '' }),
        manifest.version !== undefined && el('dt', { text: 'version' }),
        manifest.version !== undefined && el('dd', { text: manifest.version }),
        el('dt', { text: 'surfaces' }),
        el('dd', { text: extension.surfaces.map(({ surface }) => surface).join(', ') || 'none in use' }),
        methods.length > 0 && el('dt', { text: 'methods' }),
        methods.length > 0 && el('dd', { text: methods.join(', ') }),
        extension.reason !== undefined && el('dt', { text: 'reason' }),
        extension.reason !== undefined && el('dd', { text: extension.reason }),
      ]),
      Object.keys(grants).length > 0 && el('details', { class: 'top' }, [el('summary', { text: 'grants' }), el('pre', { text: json(grants) })]),
      ...unmet.map((entry) => el('p', { class: 'note', 'data-level': 'warning', text: `requires ${entry.kind} "${entry.requirement}": ${entry.reason}` })),
      el('div', { class: 'actions' }, [
        act('Load', () => host.load(id), running),
        act('Unload', () => host.unload(id, 'devtools'), !running),
        act('Reload', () => {
          host.unload(id, 'devtools');
          return host.load(id);
        }),
        act('Show surfaces', () => api.open('surfaces'), extension.surfaces.length === 0),
      ]),
    ]);
  };

  const shown = (kind: InspectorEntry['kind']): InspectorEntry[] => {
    const text = filter.text.trim().toLowerCase();
    const matching = inspector.entries().filter(
      (entry) =>
        entry.kind === kind &&
        (!filter.extension || entry.extensionId === filter.extension) &&
        (!filter.problems || entry.level !== 'info') &&
        (filter.heartbeats || entry.name !== 'sdux.ping') &&
        (!text || entry.summary.toLowerCase().includes(text) || entry.name.toLowerCase().includes(text)),
    );
    return matching.slice(-MAX_ROWS).reverse();
  };

  const logList = (kind: InspectorEntry['kind']): HTMLElement => {
    const entries = shown(kind);
    if (entries.length === 0) return el('p', { class: 'empty', text: inspector.entries().some((entry) => entry.kind === kind) ? 'Nothing matches.' : `No ${kind}s recorded yet.` });
    return el(
      'ol',
      { class: 'log', 'data-log': kind },
      entries.map((entry) => {
        const open = expanded.has(entry.seq);
        const row = el('button', { type: 'button', class: 'row', 'aria-expanded': String(open) }, [
          el('span', { class: 'time', text: clock(entry.time) }),
          el('span', { class: 'what', text: entry.repeats ? `${entry.summary} ×${entry.repeats}` : entry.summary }),
          entry.kind === 'message' && el('span', { class: 'took', text: entry.pending ? '…' : entry.durationMs === undefined ? '' : `${entry.durationMs} ms` }),
        ]);
        row.addEventListener('click', () => {
          if (!expanded.delete(entry.seq)) expanded.add(entry.seq);
          draw();
        });
        return el('li', { 'data-level': entry.level, 'data-name': entry.name }, [row, open && el('pre', { text: json(entry.detail) })]);
      }),
    );
  };

  const logToolbar = (kind: InspectorEntry['kind']): HTMLElement[] => {
    const search = el('input', { type: 'search', placeholder: `Filter ${kind}s`, 'aria-label': `Filter ${kind}s` });
    search.value = filter.text;
    search.addEventListener('input', () => {
      filter.text = search.value;
      draw();
    });
    const who = el('select', { 'aria-label': 'Extension' }, [el('option', { value: '', text: 'All extensions' }), ...host.list().map(({ manifest }) => el('option', { value: manifest.id, text: manifest.id }))]);
    who.value = filter.extension;
    who.addEventListener('change', () => {
      filter.extension = who.value;
      draw();
    });
    const check = (label: string, key: 'problems' | 'heartbeats'): HTMLElement => {
      const box = el('input', { type: 'checkbox' });
      box.checked = filter[key];
      box.addEventListener('change', () => {
        filter[key] = box.checked;
        draw();
      });
      return el('label', {}, [box, ` ${label}`]);
    };
    const pause = act(inspector.paused ? 'Resume' : 'Pause', () => {
      if (inspector.paused) inspector.resume();
      else inspector.pause();
      pause.textContent = inspector.paused ? 'Resume' : 'Pause';
    });
    return [
      search,
      who,
      check('Problems only', 'problems'),
      ...(kind === 'message' ? [check('Heartbeats', 'heartbeats')] : []),
      pause,
      act('Clear', () => {
        expanded.clear();
        inspector.clear();
      }),
    ];
  };

  const treeView = (node: SduxNode, path: string): HTMLElement => {
    const label = [el('span', { class: 'type', text: node.type }), node.id !== undefined && ` #${node.id}`];
    const children = node.children ?? [];
    const props = node.props && Object.keys(node.props).length > 0 ? node.props : undefined;
    if (children.length === 0 && !props) return el('div', { class: 'leaf' }, label);
    const details = el('details', { open: openNodes.has(path) }, [
      el('summary', {}, [...label, children.length > 0 && ` (${children.length})`]),
      props && el('pre', { text: json(props) }),
      ...children.map((child, at) => treeView(child, `${path}/${child.id ?? at}`)),
    ]);
    details.addEventListener('toggle', () => {
      if (details.open) openNodes.add(path);
      else openNodes.delete(path);
    });
    return details;
  };

  const chips = (title: string, items: string[]): (HTMLElement | false)[] => [
    el('h4', { text: `${title} (${items.length})` }),
    items.length > 0 ? el('div', { class: 'chips' }, items.map((item) => el('span', { class: 'chip', text: item }))) : el('p', { class: 'empty', text: 'None.' }),
  ];

  let rebuilds: RebuildFollower | undefined;
  /** What went wrong the last time a profile was chosen, until the next choice. */
  let profileProblem: string | undefined;
  const choose = (change: () => { failed: { id: string; message: string }[] }) => {
    try {
      const { failed } = change();
      profileProblem = failed.length > 0 ? failed.map(({ id, message }) => `${id}: ${message}`).join('; ') : undefined;
    } catch (error) {
      profileProblem = (error as Error).message;
    }
    draw();
  };
  /** How the version in use is doing: a script that would not start is said here, where it was chosen. */
  const profileState = (extensionId: string, source: string): (HTMLElement | false)[] => {
    const extension = inspector.extensions().find(({ manifest }) => manifest.id === extensionId);
    const failed = extension?.status === 'failed';
    const local = isLoopback(source);
    const retry = el('button', { type: 'button', 'data-action': 'retry-profile', text: 'Try again' });
    retry.addEventListener('click', (event) => {
      event.stopPropagation();
      host.unload(extensionId, 'devtools');
      host.load(extensionId).catch(() => undefined); // shown here once the host reports it
    });
    return [
      el('span', { class: 'badge', 'data-kind': 'profile', text: 'in use' }),
      extension !== undefined && el('span', { class: 'badge', 'data-status': extension.status, text: extension.status }),
      rebuilds?.following(extensionId) === true && el('span', { class: 'follows', title: 'Reloaded when the script is rebuilt', text: 'follows rebuilds' }),
      failed && retry,
      failed &&
        el('p', {
          class: 'note',
          'data-level': 'error',
          // The browser says little about why a file would not load; for one on this machine the usual reason is that nothing is serving it.
          text: `${(extension.reason ?? 'It could not be started').replace(/\.$/, '')}.${local ? ` Is something serving ${new URL(source).origin}? Start sdux-dev there, then try again.` : ''}`,
        }),
    ];
  };

  /** One extension's rows: its default first, then each profile it was offered. The whole row is the label of its radio button. */
  const profileRows = (choice: ReturnType<SduxProfiles['list']>[number]): HTMLElement =>
    el(
      'tbody',
      { 'data-profiles': choice.extensionId, role: 'radiogroup', 'aria-label': `Profile for ${choice.extensionId}` },
      choice.options.map((option, index) => {
        const inUse = option.profile === choice.active;
        const id = `sdux-profile:${choice.extensionId}:${option.profile ?? ''}`;
        const input = el('input', { type: 'radio', id, name: `profile:${choice.extensionId}`, value: option.profile ?? '', checked: inUse });
        input.addEventListener('change', () => choose(() => profiles!.select(choice.extensionId, option.profile)));
        const row = el('tr', { class: 'option', 'data-profile': option.profile ?? '', ...(inUse ? { 'data-active': '' } : {}) }, [
          index === 0 &&
            el('th', { scope: 'rowgroup', rowspan: String(choice.options.length), class: 'extension' }, [
              el('strong', { text: choice.name ?? choice.extensionId }),
              el('span', { class: 'id', text: choice.extensionId }),
            ]),
          el('td', { class: 'pick' }, [input]),
          el('td', { class: 'name' }, [el('label', { for: id }, [el('strong', { text: option.profile ?? 'default' })])]),
          el('td', { class: 'version', text: option.version ?? '—' }),
          el('td', { class: 'source', text: option.source }),
          el('td', { class: 'state' }, inUse ? profileState(choice.extensionId, option.source) : []),
        ]);
        // Anywhere on the row chooses it.
        row.addEventListener('click', (event) => {
          if (event.target !== input && !(event.target as Element).closest('label') && !input.checked) input.click();
        });
        return row;
      }),
    );
  const profileTable = (choices: ReturnType<SduxProfiles['list']>): HTMLElement =>
    el('table', { class: 'profiles' }, [
      el('thead', {}, [
        el('tr', {}, [
          el('th', { scope: 'col', text: 'Extension' }),
          el('th', { scope: 'col' }, [el('span', { class: 'sr', text: 'Run' })]),
          el('th', { scope: 'col', text: 'Profile' }),
          el('th', { scope: 'col', text: 'Version' }),
          el('th', { scope: 'col', text: 'Source' }),
          el('th', { scope: 'col', text: 'State' }),
        ]),
      ]),
      ...choices.map(profileRows),
    ]);

  const views: Record<DevtoolsTab, { toolbar: () => HTMLElement[]; content: () => (HTMLElement | false)[] }> = {
    profiles: {
      toolbar: () => {
        const reset = el('button', { type: 'button', 'data-action': 'reset-profiles', text: 'Back to defaults' });
        reset.addEventListener('click', () => choose(() => profiles!.reset()));
        return [reset, el('span', { class: 'hint', text: 'Choices last until this tab is closed. The registry decides which profiles you are offered.' })];
      },
      content: () => {
        const choices = profiles?.list() ?? [];
        return [
          profileProblem !== undefined && el('p', { class: 'note', 'data-level': 'error', text: profileProblem }),
          choices.length === 0 ? el('p', { class: 'empty', text: 'The registry offered no profiles: every extension runs from its default.' }) : profileTable(choices),
        ];
      },
    },
    extensions: {
      toolbar: () => [],
      content: () => {
        const extensions = inspector.extensions();
        return [extensions.length === 0 ? el('p', { class: 'empty', text: 'No extensions are registered.' }) : el('div', { class: 'cards' }, extensions.map(extensionCard))];
      },
    },
    events: { toolbar: () => logToolbar('event'), content: () => [logList('event')] },
    messages: { toolbar: () => logToolbar('message'), content: () => [logList('message')] },
    surfaces: {
      toolbar: () => [],
      content: () => {
        const trees = inspector.extensions().flatMap((extension) => extension.surfaces.map(({ surface, tree }) => ({ key: `${extension.manifest.id}/${surface}`, title: `${extension.manifest.id} on ${surface}`, tree })));
        const overlays = inspector.overlays().map((overlay) => ({ key: `overlay/${overlay.id}`, title: `${overlay.kind} ${overlay.id} from ${overlay.extensionId} (${overlay.status})`, tree: overlay.tree }));
        const all = [...trees, ...overlays];
        if (all.length === 0) return [el('p', { class: 'empty', text: 'Nothing is rendered.' })];
        return all.map(({ key, title, tree }) => {
          const top = el('details', { class: 'top', open: !openNodes.has(`closed:${key}`), 'data-surface': key }, [el('summary', { text: title }), tree ? treeView(tree, key) : el('p', { class: 'empty', text: 'No tree yet.' })]);
          top.addEventListener('toggle', () => {
            if (top.open) openNodes.delete(`closed:${key}`);
            else openNodes.add(`closed:${key}`);
          });
          return top;
        });
      },
    },
    portal: {
      toolbar: () => [],
      content: () => {
        const about = inspector.describe();
        const at = inspector.location();
        const unmet = inspector.unmet();
        return [
          el('dl', {}, [
            el('dt', { text: 'protocol' }),
            el('dd', { text: about.protocolVersion }),
            el('dt', { text: 'location' }),
            el('dd', { text: at ? `${at.url} → ${at.extensionId ?? 'nobody'}` : 'not set' }),
          ]),
          ...unmet.map((entry) => el('p', { class: 'note', 'data-level': 'warning', text: `${entry.extensionId} requires ${entry.kind} "${entry.requirement}": ${entry.reason}` })),
          ...chips('Surfaces', about.surfaces),
          ...chips('Components', about.components.map((type) => (about.componentVersions[type] ? `${type} v${about.componentVersions[type]}` : type))),
          ...chips('Portal methods', about.methods),
          ...chips('Portal answers', about.asks),
          ...chips('Waiting for an answer', inspector.asks().map((ask) => `${ask.name} for ${ask.askedBy}${ask.answeredBy === undefined ? '' : `, from ${ask.answeredBy}`}`)),
          ...chips('Overlays', about.overlays),
          ...chips('Channel protocols', about.channels),
          ...chips('Token resources', about.tokens),
        ];
      },
    },
  };

  // ---- drawing ------------------------------------------------------------

  let toolbarFor: DevtoolsTab | undefined;
  let queued = false;
  const drawNow = () => {
    queued = false;
    if (destroyed) return;
    const problems = inspector.problems();
    count.hidden = problems === 0;
    count.textContent = String(problems);
    launcher.hidden = options.launcher === false || isOpen;
    panel.hidden = !isOpen;
    if (!isOpen) return reserve();
    panel.dataset.position = position;
    pusher.setAttribute('aria-pressed', String(push));
    for (const [to, button] of Object.entries(docks)) button.setAttribute('aria-pressed', String(to === position));
    applySize();
    reserve();
    for (const [id, button] of tabButtons) button.setAttribute('aria-selected', String(id === tab));
    // The toolbar is left alone between redraws, so typing in it is not interrupted.
    if (toolbarFor !== tab) {
      toolbarFor = tab;
      toolbar.replaceChildren(...views[tab].toolbar());
    }
    const scroll = content.scrollTop;
    content.replaceChildren(...views[tab].content().filter((node): node is HTMLElement => node !== false));
    content.scrollTop = scroll;
  };
  /** Many things can change in one task: draw once, afterwards. */
  const draw = () => {
    if (queued || destroyed) return;
    queued = true;
    queueMicrotask(drawNow);
  };

  const onKey = (event: KeyboardEvent) => {
    if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyD') {
      event.preventDefault();
      api.toggle();
    }
  };

  const api: Devtools = {
    inspector,
    element,
    get isOpen() {
      return isOpen;
    },
    open(next) {
      isOpen = true;
      if (next) tab = next;
      remember();
      draw();
    },
    close() {
      isOpen = false;
      remember();
      draw();
    },
    toggle() {
      if (isOpen) api.close();
      else api.open();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      reserve(); // gives the page its edge back
      window.removeEventListener('resize', reserve);
      stopProfiles?.();
      rebuilds?.destroy();
      inspector.destroy();
      document.removeEventListener('keydown', onKey);
      element.remove();
      if (handle[GLOBAL] === api) delete handle[GLOBAL];
    },
  };

  const stopProfiles = profiles?.subscribe(() => draw());

  // The panel's default size follows the window's.
  window.addEventListener('resize', reserve);
  launcher.addEventListener('click', () => api.open());
  closer.addEventListener('click', () => api.close());

  // ---- resizing: along the one axis that faces the page -------------------
  const MIN_SIZE = 120;
  const viewport = () => (position === 'bottom' ? window.innerHeight : window.innerWidth);
  const current = () => (position === 'bottom' ? panel.getBoundingClientRect().height : panel.getBoundingClientRect().width);
  const resize = (to: number | undefined) => {
    // Never so small it cannot be grabbed again, never so large it covers the page's last strip.
    size[position] = to === undefined ? undefined : Math.round(Math.min(Math.max(to, MIN_SIZE), Math.max(MIN_SIZE, viewport() - 40)));
    applySize();
    reserve();
  };
  resizer.addEventListener('pointerdown', (down) => {
    if (down.button !== 0) return;
    down.preventDefault();
    const from = position === 'bottom' ? down.clientY : down.clientX;
    const started = current();
    resizer.setPointerCapture?.(down.pointerId);
    panel.dataset.resizing = '';
    // The panel grows as the pointer moves away from the edge it is docked to.
    const move = (event: PointerEvent) => resize(started + from - (position === 'bottom' ? event.clientY : event.clientX));
    const done = () => {
      resizer.removeEventListener('pointermove', move);
      resizer.removeEventListener('pointerup', done);
      resizer.removeEventListener('pointercancel', done);
      delete panel.dataset.resizing;
      remember();
    };
    resizer.addEventListener('pointermove', move);
    resizer.addEventListener('pointerup', done);
    resizer.addEventListener('pointercancel', done);
  });
  resizer.addEventListener('dblclick', () => {
    resize(undefined);
    remember();
  });
  resizer.addEventListener('keydown', (event) => {
    const grow = position === 'bottom' ? 'ArrowUp' : 'ArrowLeft';
    const shrink = position === 'bottom' ? 'ArrowDown' : 'ArrowRight';
    if (event.key !== grow && event.key !== shrink) return;
    event.preventDefault();
    resize(current() + (event.key === grow ? 1 : -1) * (event.shiftKey ? 64 : 16));
    remember();
  });
  if (options.hotkey !== false) document.addEventListener('keydown', onKey);
  inspector.subscribe(draw);
  rebuilds = profiles && options.followRebuilds !== false ? followRebuilds(host, { onChange: draw }) : undefined;
  (options.container ?? document.body).append(element);
  drawNow();
  // For the browser console and for browser tests: `__SDUX_DEVTOOLS__.inspector.entries()`.
  const handle = globalThis as { [GLOBAL]?: Devtools };
  handle[GLOBAL] = api;
  return api;
}
