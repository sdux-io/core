import type { Identity, LookupParams } from './asks';

/** What the directory knows about somebody. Only the portal sees this. */
export interface DirectoryEntry extends Identity {
  /** Helps the user tell two people apart. Extensions are not given it. */
  detail: string;
}

/** Stands in for the organisation's directory, which a real portal would search with its own session. */
const entries: DirectoryEntry[] = [
  { id: 'u-ada', displayName: 'Ada Lovelace', kind: 'user', detail: 'ada@example.com' },
  { id: 'u-grace', displayName: 'Grace Hopper', kind: 'user', detail: 'grace@example.com' },
  { id: 'u-alan', displayName: 'Alan Turing', kind: 'user', detail: 'alan@example.com' },
  { id: 'u-katherine', displayName: 'Katherine Johnson', kind: 'user', detail: 'katherine@example.com' },
  { id: 'u-edsger', displayName: 'Edsger Dijkstra', kind: 'user', detail: 'edsger@example.com' },
  { id: 'g-platform', displayName: 'Platform team', kind: 'group', detail: '12 members' },
  { id: 'g-audit', displayName: 'Auditors', kind: 'group', detail: '4 members' },
  { id: 's-backup', displayName: 'Nightly backup', kind: 'service', detail: 'Service account' },
];

export async function searchDirectory(text: string, kinds: LookupParams['kinds']): Promise<DirectoryEntry[]> {
  const wanted = text.trim().toLowerCase();
  return entries.filter((entry) => (kinds ?? [entry.kind]).includes(entry.kind) && `${entry.displayName} ${entry.detail}`.toLowerCase().includes(wanted));
}

/** What an extension is given for the ids the user confirmed, in the directory's order. */
export async function identitiesOf(ids: ReadonlySet<string>): Promise<Identity[]> {
  return entries.filter(({ id }) => ids.has(id)).map(({ id, displayName, kind }) => ({ id, displayName, kind }));
}

/** The ids a picker starts with: those the extension sent that the user could have chosen here. */
export async function startingIds({ selected = [], kinds, multiple }: LookupParams): Promise<Set<string>> {
  const possible = (await searchDirectory('', kinds)).map(({ id }) => id).filter((id) => selected.includes(id));
  return new Set(multiple ? possible : possible.slice(0, 1));
}

/** Who these ids are, so the portal can show its user the people an extension named. Not for passing on. */
export async function lookupPeople(ids: readonly string[]): Promise<DirectoryEntry[]> {
  return entries.filter(({ id }) => ids.includes(id));
}
