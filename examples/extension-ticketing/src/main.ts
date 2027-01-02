import { ui, type Identity } from '@sduxio/components';
import { connect, type SduxExtension } from '@sduxio/core/extension';
import { lookupIdentities } from '../../portal-shared/asks';
import { pickTicket } from './asks';

// Tickets, by project. Other extensions link to them by naming this extension and one of the links
// below; none of them knows a URL of this one's.
const tickets: Record<string, { project: string; title: string; comments: string[]; assignee?: string }> = {
  'TICK-42': { project: 'web', title: 'The export button does nothing', comments: ['It works in the preview.', 'Fixed by the next release.'] },
  'TICK-43': { project: 'web', title: 'Dates are shown in the wrong order', comments: [] },
};

function main(ext: SduxExtension) {
  const ticket = ext.extension(ext.id).link; // its own links work the same way

  // Others ask for a ticket, and the user finds or creates it here. How that looks, and what there is to
  // choose from, stays ticketing's: the one asking gets the ticket chosen and nothing else.
  ext.answer(
    pickTicket,
    async ({ params, answer, action }) => {
      const project = params.project ?? 'web';
      const creating = ext.state(false);
      const assignee = ext.state<string | undefined>(undefined);
      const choose = (id: string) => answer({ id, project: tickets[id]!.project, title: tickets[id]!.title });
      // An ask within an ask: who it is assigned to is for the portal's own picker, which opens on top.
      const canAssign = await ext.portal.supports.ask(lookupIdentities);
      const assign = action(async () => {
        const { value } = await ext.portal.ask(lookupIdentities, { kinds: ['user'], reason: 'Choose who will work on this ticket' });
        if (value?.[0]) assignee.set(value[0].displayName);
      });
      const create = action(async ({ values }: { values: { title: string } }) => {
        const id = `TICK-${42 + Object.keys(tickets).length}`;
        const who = assignee.get();
        tickets[id] = { project, title: values.title, comments: [], ...(who === undefined ? {} : { assignee: who }) };
        await choose(id);
        return { ok: true };
      });
      const start = action(() => creating.set(true));
      const pick = action((_event, { id }: { id: string }) => choose(id));

      return () =>
        creating.get()
          ? ui.form({ id: 'create', submitLabel: 'Create and choose', schema: { type: 'object', required: ['title'], properties: { title: { type: 'string', minLength: 1 } } }, onSubmit: create }, [
              ui.textInput({ name: 'title', label: 'Title' }),
              ui.text({ id: 'assignee', text: `Assigned to: ${assignee.get() ?? 'nobody yet'}` }),
              ...(canAssign ? [ui.button({ id: 'assign', label: 'Choose an assignee', onClick: assign })] : []),
            ])
          : ui.stack({}, [
              ...Object.entries(tickets)
                .filter(([, each]) => each.project === project)
                .map(([id, { title }]) => ui.button({ id, label: `${id}: ${title}`, onClick: { ...pick, params: { id } } })),
              ui.button({ id: 'start', label: 'New ticket', onClick: start }),
            ]);
    },
    { title: 'Choose a ticket' },
  );

  ext.route('/', async () => {
    await ext.render(
      'main',
      ui.stack({}, [
        ui.heading({ text: 'Tickets', level: 1 }),
        ...Object.entries(tickets).map(([id, { project, title }]) => ui.link({ id, text: `${id}: ${title}`, href: ticket('ticket', { project, id }) })),
      ]),
    );
    return { title: 'Tickets' };
  });

  // `link` gives a route the name others use. A link's values fill `:project` and `:id`; any others,
  // such as `tab`, arrive in the query.
  ext.route(
    '/projects/:project/tickets/:id',
    async ({ params, query }) => {
      const found = tickets[params.id];
      if (!found || found.project !== params.project) return { notFound: true, message: `There is no ticket ${params.id} in ${params.project}.` };
      await ext.render(
        'main',
        ui.stack({}, [
          ui.heading({ text: `${params.id}: ${found.title}`, level: 1 }),
          ...(query.tab === 'comments'
            ? found.comments.map((text, index) => ui.text({ id: `comment-${index}`, text }))
            : [ui.text({ text: `Project: ${found.project}` }), ui.text({ text: `Assigned to: ${found.assignee ?? 'nobody yet'}` }), ui.link({ text: `Comments (${found.comments.length})`, href: ticket('ticket', { ...params, tab: 'comments' }) })]),
        ]),
      );
      return { title: params.id, breadcrumbs: [{ label: params.id }] };
    },
    { link: 'ticket' },
  );

  // Opening a link must never change anything by itself, since anyone can write one: this fills in a form, and the user sends it.
  const createTicket = async ({ values }: { values: { title: string; assignee?: Identity[] } }) => {
    const who = values.assignee?.[0]?.displayName;
    await ext.notify(who === undefined ? 'Ticket created' : `Ticket created for ${who}`);
    return { ok: true };
  };
  ext.route(
    '/new',
    async ({ query }) => {
      await ext.render(
        'main',
        ui.form({ id: 'new', submitLabel: 'Create', schema: { type: 'object', required: ['title'], properties: { title: { type: 'string', minLength: 1 } } }, onSubmit: ext.action(createTicket) }, [
          ui.textInput({ name: 'title', label: 'Title', value: query.title ?? '' }),
          // The portal finds the people; this form gets the one chosen. A portal need not offer the field, and a ticket need not have an assignee.
          ...(ext.supports('sdux.identity-input') ? [ui.identityInput({ name: 'assignee', label: 'Assign to', kinds: ['user'] })] : []),
        ]),
      );
      return { title: 'New ticket' };
    },
    { link: 'ticket.new' },
  );
}

connect().then(main, (error) => console.error('ticketing extension failed to start', error));
