import { ui } from '@sduxio/components';
import { connect, type SduxExtension } from '@sduxio/core/extension';

// Tickets, by project. Other extensions link to them by naming this extension and one of the links
// below; none of them knows a URL of this one's.
const tickets: Record<string, { project: string; title: string; comments: string[] }> = {
  'TICK-42': { project: 'web', title: 'The export button does nothing', comments: ['It works in the preview.', 'Fixed by the next release.'] },
  'TICK-43': { project: 'web', title: 'Dates are shown in the wrong order', comments: [] },
};

function main(ext: SduxExtension) {
  const ticket = ext.extension(ext.id).link; // its own links work the same way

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
            : [ui.text({ text: `Project: ${found.project}` }), ui.link({ text: `Comments (${found.comments.length})`, href: ticket('ticket', { ...params, tab: 'comments' }) })]),
        ]),
      );
      return { title: params.id, breadcrumbs: [{ label: params.id }] };
    },
    { link: 'ticket' },
  );

  // Opening a link must never change anything by itself, since anyone can write one: this fills in a form, and the user sends it.
  ext.route(
    '/new',
    async ({ query }) => {
      await ext.render(
        'main',
        ui.form({ id: 'new', submitLabel: 'Create', schema: { type: 'object', required: ['title'], properties: { title: { type: 'string', minLength: 1 } } }, onSubmit: ext.action(() => ext.notify('Ticket created').then(() => ({ ok: true }))) }, [
          ui.textInput({ name: 'title', label: 'Title', value: query.title ?? '' }),
        ]),
      );
      return { title: 'New ticket' };
    },
    { link: 'ticket.new' },
  );
}

connect().then(main, (error) => console.error('ticketing extension failed to start', error));
