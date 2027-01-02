import { ui } from '@sduxio/components';
import { connect, type SduxExtension } from '@sduxio/core/extension';
import { lookupIdentities } from '../../portal-shared/asks';

// Who may do what, for anything in the portal. Other applications do not build their own
// version of this: they place this extension's card in their pages and say which resource.
// A type, not an interface: it goes into a table's rows, which are JSON.
type Assignment = {
  id: string;
  who: string;
  role: string;
};

const owner: Assignment = { id: 'u-ada', who: 'Ada Lovelace', role: 'Owner' };
// Two extensions may each have an `account`, so whose it is counts too.
const keyOf = (owner: string, type: string, id: string) => `${owner}/${type}/${id}`;

async function main(ext: SduxExtension) {
  // What the backend holds, by resource. One nobody has asked about yet has just its owner.
  const saved = new Map<string, Assignment[]>();
  const assignments = ext.stateMap<string, Assignment[]>((key) => saved.get(key) ?? [owner], { keepMs: 30_000 });
  // The resources somebody has changed access to, for this extension's own page.
  const changed = ext.state<{ owner: string; type: string; id: string; count: number }[]>([]);

  const invoice = ext.extension('billing').link('invoice', { id: 'INV-7' });
  const openInvoice = () => ext.navigate(invoice);

  // This extension never sees the directory. The portal shows a picker of its own, and only whom the user chose comes back.
  const addPeople = async (_event: null, _params: null, context: { owner: string; type: string; id: string }) => {
    const key = keyOf(context.owner, context.type, context.id);
    const picked = await ext.portal.ask(lookupIdentities, { multiple: true, kinds: ['user', 'group'], reason: `Choose who can read ${context.type} ${context.id}` });
    if (picked.dismissed) return;
    // Others may have been added while the user was choosing, so read it again.
    const current = saved.get(key) ?? [owner];
    const added = picked.value.filter(({ id }) => !current.some((item) => item.id === id));
    if (added.length === 0) return void (await ext.notify('Nobody was added', { level: 'info' }));
    const next = [...current, ...added.map(({ id, displayName }) => ({ id, who: displayName, role: 'Reader' }))];
    saved.set(key, next);
    assignments.set(key, next);
    changed.update((list) => [...list.filter((item) => keyOf(item.owner, item.type, item.id) !== key), { owner: context.owner, type: context.type, id: context.id, count: next.length }]);
  };

  // The card other applications embed. `embedder` is filled in by the portal, so it can be trusted.
  ext.partial('/resources/:type/:id/assignments', async ({ params, embedder }) => {
    // Nothing to show, and why. The portal draws it in the embedding page, in its own way.
    if (params.id === 'logs') return { status: 'forbidden', message: 'Only an owner can see who has access to “logs”.' };
    // Not every portal has a directory to pick from.
    const canAsk = await ext.portal.supports.ask(lookupIdentities);
    return () => ui.card({ title: 'Role assignments', context: { owner: embedder, type: params.type, id: params.id } }, [
      ui.text({ variant: 'muted', text: `For ${params.type} “${params.id}”, shown inside “${embedder}”.` }),
      ui.table({
        id: 'assignments',
        columns: [
          { key: 'who', label: 'Who' },
          { key: 'role', label: 'Role' },
        ],
        rows: assignments.get(keyOf(embedder, params.type, params.id)),
      }),
      ...(canAsk ? [ui.button({ id: 'add-people', label: 'Add people', onClick: ext.action(addPeople) })] : []),
    ]);
  });

  ext.route('/', async () => {
    await ext.view('main', () =>
      ui.stack({ gap: 'md' }, [
        ui.heading({ text: 'Access control', level: 1 }),
        ui.text({ text: 'Role assignments are managed where the thing they protect is managed: open a resource and choose “Access control”.' }),
        ...(changed.get().length === 0 ? [ui.status({ id: 'nothing-yet', kind: 'empty', title: 'Nothing has been changed yet', text: 'Resources you change access to are listed here.' })] : []),
        // This extension knows whose a resource is, its type and its id, and no URL. The convention here is
        // that whoever embeds the card for a type has a link of that name, and `<type>.access` for the page it is on.
        ...changed.get().map(({ owner, type, id, count }, index) =>
          ui.link({ id: `open-${index}`, text: `${type} “${id}”: ${count} assignments`, href: ext.extension(owner).link(`${type}.access`, { id }) }),
        ),
        // A page of an application this portal does not have. As a link it is drawn as its text; asking the
        // portal to go there ends on the portal's own page saying what is missing.
        ui.link({ id: 'missing', text: 'An invoice from an application that is not installed', href: invoice }),
        ui.button({ id: 'open-missing', label: 'Open it anyway', onClick: ext.action(openInvoice) }),
      ]),
    );
    return { title: 'Access control' };
  });
}

connect().then(main, (error) => console.error('access extension failed to start', error));
