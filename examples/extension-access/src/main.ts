import { ui } from '@sduxio/components';
import { resourceLink } from '@sduxio/core';
import { connect, type SduxExtension } from '@sduxio/core/extension';

// Who may do what, for anything in the portal. Other applications do not build their own
// version of this: they place this extension's card in their pages and say which resource.
// A type, not an interface: it goes into a table's rows, which are JSON.
type Assignment = {
  who: string;
  role: string;
};

const people = ['Grace Hopper', 'Alan Turing', 'Katherine Johnson', 'Edsger Dijkstra'];
const owner: Assignment = { who: 'Ada Lovelace', role: 'Owner' };
const keyOf = (type: string, id: string) => `${type}/${id}`;

async function main(ext: SduxExtension) {
  // What the backend holds, by resource. One nobody has asked about yet has just its owner.
  const saved = new Map<string, Assignment[]>();
  const assignments = ext.stateMap<string, Assignment[]>((key) => saved.get(key) ?? [owner], { keepMs: 30_000 });
  // The resources somebody has changed access to, for this extension's own page.
  const changed = ext.state<{ type: string; id: string; count: number }[]>([]);

  const addReader = async (_event: null, _params: null, context: { type: string; id: string }) => {
    const key = keyOf(context.type, context.id);
    const current = saved.get(key) ?? [owner];
    const who = people.find((name) => !current.some((item) => item.who === name));
    if (!who) return void (await ext.notify('Everyone already has access', { level: 'info' }));
    const next = [...current, { who, role: 'Reader' }];
    saved.set(key, next);
    assignments.set(key, next);
    changed.update((list) => [...list.filter((item) => keyOf(item.type, item.id) !== key), { ...context, count: next.length }]);
  };

  // The card other applications embed. `embedder` is filled in by the portal, so it can be trusted.
  ext.partial('/resources/:type/:id/assignments', ({ params, embedder }) => {
    // Nothing to show, and why. The portal draws it in the embedding page, in its own way.
    if (params.id === 'logs') return { status: 'forbidden', message: 'Only an owner can see who has access to “logs”.' };
    return () => ui.card({ title: 'Role assignments', context: { type: params.type, id: params.id } }, [
      ui.text({ variant: 'muted', text: `For ${params.type} “${params.id}”, shown inside “${embedder}”.` }),
      ui.table({
        id: 'assignments',
        columns: [
          { key: 'who', label: 'Who' },
          { key: 'role', label: 'Role' },
        ],
        rows: assignments.get(keyOf(params.type, params.id)),
      }),
      ui.button({ id: 'add-reader', label: 'Add a reader', onClick: ext.action(addReader) }),
    ]);
  });

  ext.route('/', async () => {
    await ext.view('main', () =>
      ui.stack({ gap: 'md' }, [
        ui.heading({ text: 'Access control', level: 1 }),
        ui.text({ text: 'Role assignments are managed where the thing they protect is managed: open a resource and choose “Access control”.' }),
        ...(changed.get().length === 0 ? [ui.status({ id: 'nothing-yet', kind: 'empty', title: 'Nothing has been changed yet', text: 'Resources you change access to are listed here.' })] : []),
        // This extension knows a resource only by its type and id. Whose it is, and where its pages
        // live, is the portal's to work out: the link names the resource, not a URL.
        ...changed.get().map(({ type, id, count }, index) =>
          ui.link({ id: `open-${index}`, text: `${type} “${id}”: ${count} assignments`, href: resourceLink(type, id, 'access') }),
        ),
        // A kind of resource no application in this portal manages. The link still goes somewhere: to the
        // portal's own page saying so.
        ui.link({ id: 'open-missing', text: 'An invoice from an application that is not installed', href: resourceLink('billing.invoice', 'INV-7') }),
      ]),
    );
    return { title: 'Access control' };
  });
}

connect().then(main, (error) => console.error('access extension failed to start', error));
