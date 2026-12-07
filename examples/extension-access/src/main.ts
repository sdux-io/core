import { ui } from '@sdux/components';
import { connect, type SduxExtension } from '@sdux/core/extension';

// Who may do what, for anything in the portal. Other applications do not build their own
// version of this: they place this extension's card in their pages and name the scope.
interface Assignment {
  who: string;
  role: string;
}

const people = ['Grace Hopper', 'Alan Turing', 'Katherine Johnson', 'Edsger Dijkstra'];
const owner: Assignment = { who: 'Ada Lovelace', role: 'Owner' };

async function main(ext: SduxExtension) {
  // What the backend holds, by scope. A scope nobody has asked about yet has just its owner.
  const saved = new Map<string, Assignment[]>();
  const assignments = ext.stateMap<string, Assignment[]>((scope) => saved.get(scope) ?? [owner], { keepMs: 30_000 });

  const addReader = async (_event: null, _params: null, context: { scope: string }) => {
    const current = saved.get(context.scope) ?? [owner];
    const who = people.find((name) => !current.some((item) => item.who === name));
    if (!who) return void (await ext.notify('Everyone already has access', { level: 'info' }));
    const next = [...current, { who, role: 'Reader' }];
    saved.set(context.scope, next);
    assignments.set(context.scope, next);
  };

  // The card other applications embed. `embedder` is filled in by the portal, so it can be trusted.
  ext.partial('/scopes/:scope/assignments', ({ params, embedder }) => () =>
    ui.card({ title: 'Role assignments', context: { scope: params.scope } }, [
      ui.text({ variant: 'muted', text: `Scope ${params.scope}, shown inside “${embedder}”.` }),
      ui.table({
        id: 'assignments',
        columns: [
          { key: 'who', label: 'Who' },
          { key: 'role', label: 'Role' },
        ],
        rows: assignments.get(params.scope),
      }),
      ui.button({ id: 'add-reader', label: 'Add a reader', onClick: ext.action(addReader) }),
    ]),
  );

  ext.route('/', async () => {
    await ext.view('main', () =>
      ui.stack({ gap: 'md' }, [
        ui.heading({ text: 'Access control', level: 1 }),
        ui.text({ text: 'Role assignments are managed where the thing they protect is managed: open a resource and choose “Access control”.' }),
        ui.table({
          id: 'scopes',
          columns: [
            { key: 'scope', label: 'Scope' },
            { key: 'count', label: 'Assignments' },
          ],
          rows: [...saved].map(([scope, items]) => ({ scope, count: items.length })),
        }),
      ]),
    );
    return { title: 'Access control' };
  });
}

connect().then(main, (error) => console.error('access extension failed to start', error));
