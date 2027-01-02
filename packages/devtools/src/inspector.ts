import type { AskState, ExtensionManifest, ExtensionStatus, HostDescription, HostEvents, OverlayState, SduxHost, UnmetRequirement } from '@sduxio/core/host';
import type { SduxNode } from '@sduxio/core';

/**
 * The inspector: a record of what a host is doing, kept for a tool to show.
 * It only listens. Nothing here changes how the host or its extensions
 * behave, and it holds no reference to the DOM.
 */

export type EntryLevel = 'info' | 'warning' | 'error';

/** One line of the record: a host event, or a call that crossed the boundary. */
export interface InspectorEntry {
  /** Counts up from 1 for the life of the inspector. */
  readonly seq: number;
  /** When it happened, as `Date.now()`. */
  readonly time: number;
  /** `event`: something the host announced. `message`: a request or notification on the wire. */
  readonly kind: 'event' | 'message';
  /** The event name, or the method called. */
  readonly name: string;
  /** The extension it concerns, where there is one. */
  readonly extensionId?: string;
  /** For a message: `in` from the extension, `out` to it. */
  readonly direction?: 'in' | 'out';
  level: EntryLevel;
  /** One line saying what happened. Built from untrusted values: show it as text. */
  summary: string;
  /** The payload: an event's, or `{ params, result | error }` for a message. Tokens are left out. */
  detail: unknown;
  /** For a request: how long the answer took. Unset while it is awaited, and for notifications. */
  durationMs?: number;
  /** For a request: whether an answer is still awaited. */
  pending?: boolean;
  /** How many times in a row this same event happened: a flood is one line, not a thousand. */
  repeats?: number;
}

export interface InspectedExtension {
  manifest: ExtensionManifest;
  status: ExtensionStatus;
  /** Why it is in this status, where the host said. */
  reason?: string;
  /** What it has on each surface right now. */
  surfaces: { surface: string; tree: SduxNode | undefined }[];
  /** Violations recorded against it since the inspector started or was cleared. */
  violations: number;
}

export interface InspectorOptions {
  /** How many entries to keep; the oldest go first. Default 500. */
  maxEntries?: number;
  /** Record wire messages as well as events. Default true. */
  messages?: boolean;
}

export interface Inspector {
  readonly host: SduxHost;
  /** Oldest first. The array is replaced, never changed, so it can be compared by identity. */
  entries(): readonly InspectorEntry[];
  extensions(): InspectedExtension[];
  overlays(): OverlayState[];
  /** What extensions have asked the portal and are waiting for. */
  asks(): AskState[];
  unmet(): UnmetRequirement[];
  describe(): HostDescription;
  location(): SduxHost['location'];
  /** Warnings and errors recorded since the start or the last `clear`. */
  problems(): number;
  /** While paused nothing is recorded. */
  readonly paused: boolean;
  pause(): void;
  resume(): void;
  /** Forget the entries and counts. */
  clear(): void;
  /** Told after anything changes. Returns a function that stops it. */
  subscribe(listener: () => void): () => void;
  /** Stop listening to the host. */
  destroy(): void;
}

const REDACTED = '‹not shown›';
const MAX_TEXT = 2_000;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const brief = (text: unknown, length = 120): string => {
  const string = typeof text === 'string' ? text : JSON.stringify(text) ?? String(text);
  return string.length > length ? `${string.slice(0, length)}…` : string;
};

/** A copy fit to keep: long strings cut short, so one large message cannot hold much memory. */
function trimmed(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}… (${value.length} characters)` : value;
  if (depth > 40 || typeof value !== 'object' || value === null) return value;
  // Channel data may be bytes: say how many, and keep none of them.
  if (ArrayBuffer.isView(value)) return `‹${value.byteLength} bytes›`;
  if (Array.isArray(value)) return value.map((item) => trimmed(item, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, trimmed(item, depth + 1)]));
}

function describeEvent<K extends keyof HostEvents>(host: SduxHost, name: K, payload: HostEvents[K]): { summary: string; level: EntryLevel; extensionId?: string } {
  const p = payload as Record<string, any>;
  const extensionId = typeof p.extensionId === 'string' ? p.extensionId : undefined;
  const who = extensionId ? `${extensionId}: ` : '';
  switch (name) {
    case 'render':
      return { extensionId, level: 'info', summary: `${who}${p.updatedId ? `update #${p.updatedId}` : p.patchedIds ? `patch ${(p.patchedIds as string[]).map((id) => `#${id}`).join(' ')}` : 'render'} → ${p.surface}` };
    case 'unregistered':
      return { extensionId, level: 'info', summary: `${who}unregistered` };
    case 'links': {
      const names = extensionId === undefined ? undefined : host.linksOf(extensionId);
      return { extensionId, level: 'info', summary: `${who}${names === undefined ? 'could not be asked for its links' : names.length === 0 ? 'has no links' : `links: ${brief(names.join(', '))}`}` };
    }
    case 'dispose':
      return { extensionId, level: 'info', summary: `${who}dispose ${p.surface}` };
    case 'status':
      return { extensionId, level: p.status === 'failed' ? 'error' : 'info', summary: `${who}${p.status}${p.reason ? ` (${p.reason})` : ''}` };
    case 'violation':
      return { extensionId, level: 'error', summary: `${who}${p.error?.code === -32003 ? 'rate limited' : `${p.method} refused: ${p.error?.message}`}` };
    case 'route':
      return { extensionId, level: 'info', summary: `route ${p.url} → ${extensionId ?? 'nobody'}` };
    case 'routed':
      return { extensionId, level: p.status === 'error' ? 'error' : p.status ? 'warning' : 'info', summary: p.error ? `route failed: ${p.error}` : `routed ${p.url}${p.status ? ` (${p.status === 'notFound' ? 'not found' : p.status}${p.message ? `: ${p.message}` : ''})` : ''}${p.title ? ` “${p.title}”` : ''}` };
    case 'navigate':
      return { extensionId, level: 'info', summary: `${who}navigate ${p.to}${p.target?.kind === 'external' ? ' (external)' : ''}` };
    case 'notify':
      return { extensionId, level: p.level === 'error' ? 'error' : p.level === 'warning' ? 'warning' : 'info', summary: `${who}notify [${p.level}] ${brief(p.message)}` };
    case 'overlay':
      return { extensionId, level: p.status === 'error' ? 'error' : 'info', summary: `${p.openedBy}: ${p.kind} ${p.id} from ${extensionId} is ${p.status}` };
    case 'overlayClosed':
      return { extensionId, level: 'info', summary: `${p.kind} ${p.id} ${p.dismissed ? 'dismissed' : 'closed'}` };
    case 'ask':
      return { extensionId: p.askedBy, level: 'info', summary: `${p.askedBy}: asks ${p.answeredBy ?? 'the portal'} for ${p.name}` };
    case 'askClosed':
      return { extensionId: p.askedBy, level: 'info', summary: `${p.askedBy}: ${p.name} ${p.dismissed ? 'dismissed' : 'answered'}` };
    default:
      return { extensionId, level: 'info', summary: String(name) };
  }
}

const EVENTS = ['render', 'dispose', 'status', 'violation', 'route', 'routed', 'navigate', 'notify', 'overlay', 'overlayClosed', 'unregistered', 'links', 'ask', 'askClosed'] as const satisfies readonly (keyof HostEvents)[];

/** Start recording what `host` does. */
export function createInspector(host: SduxHost, options: InspectorOptions = {}): Inspector {
  const maxEntries = Math.max(1, options.maxEntries ?? 500);
  let entries: InspectorEntry[] = [];
  let seq = 0;
  let problems = 0;
  let paused = false;
  const violations = new Map<string, number>();
  const reasons = new Map<string, string | undefined>();
  const listeners = new Set<() => void>();
  /** Requests awaiting an answer, by who will answer and the request's id. */
  const awaiting = new Map<string, InspectorEntry>();

  const changed = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        console.error('[sdux devtools] listener threw', error);
      }
    }
  };
  const add = (entry: Omit<InspectorEntry, 'seq' | 'time'>): InspectorEntry => {
    const full: InspectorEntry = { seq: ++seq, time: Date.now(), ...entry };
    entries = entries.length >= maxEntries ? [...entries.slice(entries.length - maxEntries + 1), full] : [...entries, full];
    if (full.level !== 'info') problems++;
    return full;
  };

  const stops: (() => void)[] = [];
  for (const name of EVENTS) {
    stops.push(
      host.on(name, (payload) => {
        // Kept even while paused: they describe the present, not the record.
        if (name === 'status') reasons.set((payload as HostEvents['status']).extensionId, (payload as HostEvents['status']).reason);
        if (paused) return changed();
        const { summary, level, extensionId } = describeEvent(host, name, payload);
        if (name === 'violation' && extensionId) violations.set(extensionId, (violations.get(extensionId) ?? 0) + 1);
        // An error object does not survive being shown as JSON: keep its parts.
        const detail = name === 'violation' ? { ...(payload as object), error: (payload as HostEvents['violation']).error.toObject() } : payload;
        const last = entries[entries.length - 1];
        if (last && last.kind === 'event' && last.name === name && last.summary === summary && level !== 'info') {
          last.repeats = (last.repeats ?? 1) + 1;
          last.detail = detail;
          entries = [...entries];
          return changed();
        }
        add({ kind: 'event', name, ...(extensionId === undefined ? {} : { extensionId }), level, summary, detail });
        changed();
      }),
    );
  }

  /** An extension answers another by closing the frame it was asked in, with the value: that is the user's too. */
  const answerless = (method: string, params: unknown) =>
    method === 'sdux.close' && isObject(params) && 'value' in params && String(params.overlay).startsWith('answer:') ? { ...params, value: REDACTED } : params;

  if (options.messages !== false) {
    stops.push(
      host.on('message', ({ extensionId, direction, message }) => {
        if (paused || !isObject(message)) return;
        const arrow = direction === 'in' ? '→ host' : '← host';
        if (typeof message.method === 'string') {
          const method = message.method;
          const request = message.id !== undefined;
          const entry = add({
            kind: 'message',
            name: method,
            extensionId,
            direction,
            level: 'info',
            summary: `${extensionId} ${arrow}: ${method}`,
            detail: { params: trimmed(answerless(method, message.params)) },
            ...(request ? { pending: true } : {}),
          });
          // The answer travels the other way, so that is where to look for it.
          if (request) awaiting.set(`${extensionId}/${direction === 'in' ? 'out' : 'in'}/${String(message.id)}`, entry);
          return changed();
        }
        const entry = awaiting.get(`${extensionId}/${direction}/${String(message.id)}`);
        if (!entry) return;
        awaiting.delete(`${extensionId}/${direction}/${String(message.id)}`);
        entry.pending = false;
        entry.durationMs = Date.now() - entry.time;
        const params = (entry.detail as { params: unknown }).params;
        if (isObject(message.error)) {
          entry.level = 'error';
          entry.summary += ` ✗ ${brief(message.error.message)}`;
          entry.detail = { params, error: trimmed(message.error) };
          problems++;
        } else {
          // A token is a credential: it is never kept, whatever asked for it.
          // What a user answered is theirs: that they did is enough.
          const secret = entry.name === 'sdux.getToken' ? 'token' : entry.name === 'sdux.ask' ? 'value' : undefined;
          const result = secret !== undefined && isObject(message.result) && secret in message.result ? { ...message.result, [secret]: REDACTED } : message.result;
          entry.detail = { params, result: trimmed(result) };
        }
        // A new array, so that whoever compares by identity sees the change.
        entries = [...entries];
        changed();
      }),
    );
  }

  return {
    host,
    entries: () => entries,
    extensions: () =>
      host.list().map(({ manifest, status }) => ({
        manifest,
        status,
        ...(reasons.get(manifest.id) === undefined ? {} : { reason: reasons.get(manifest.id)! }),
        surfaces: host.surfacesOf(manifest.id).map((surface) => ({ surface, tree: host.getTree(manifest.id, surface) })),
        violations: violations.get(manifest.id) ?? 0,
      })),
    overlays: () => host.overlays(),
    asks: () => host.asks(),
    unmet: () => host.unmetRequirements(),
    describe: () => host.describe(),
    location: () => host.location,
    problems: () => problems,
    get paused() {
      return paused;
    },
    pause() {
      paused = true;
      changed();
    },
    resume() {
      paused = false;
      changed();
    },
    clear() {
      entries = [];
      problems = 0;
      violations.clear();
      awaiting.clear();
      changed();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    destroy() {
      for (const stop of stops.splice(0)) stop();
      listeners.clear();
      awaiting.clear();
    },
  };
}
