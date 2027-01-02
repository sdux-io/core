import { ui } from '@sduxio/components';
import { connect, type SduxExtension } from '@sduxio/core/extension';
import { pickTicket } from '../../extension-ticketing/src/asks';

// A page that mentions a ticket. Ticketing is another extension, which this portal may or may not have.
async function main(ext: SduxExtension) {
  const ticketing = ext.extension('ticketing');
  /** Whether a ticket can be raised from here. A view function cannot wait, so the answer is kept in state. */
  const canRaise = ext.state(false);
  /** Whether the user can look one up from here. The manifests have to allow that, where a link needs no permission. */
  const canPick = ext.state(false);
  const check = async () => {
    canRaise.set(await ticketing.supports.link('ticket.new'));
    canPick.set(await ticketing.supports.ask(pickTicket));
  };

  const mentioned = ext.state<{ id: string; project: string; title: string }[]>([]);
  const mention = async () => {
    // Ticketing shows its own search, in the portal's frame. The wiki waits, and gets the ticket the user chose.
    const picked = await ticketing.ask(pickTicket, { project: 'web' });
    if (!picked.dismissed) mentioned.update((list) => [...list.filter(({ id }) => id !== picked.value.id), picked.value]);
  };

  ext.route('/', async () => {
    await ext.view('main', () =>
      ui.stack({}, [
        ui.heading({ text: 'Release notes', level: 1 }),
        ui.text({ text: 'The export button works again. The ticket has the details:' }),
        // Nothing to check for a plain mention: without ticketing, or until it has answered, this is just its text.
        ui.link({ id: 'mention', text: 'TICK-42', href: ticketing.link('ticket', { project: 'web', id: 'TICK-42', tab: 'comments' }) }),
        // Where the page should say something else instead, it asks.
        canRaise.get()
          ? ui.link({ id: 'raise', text: 'Report a problem with this release', href: ticketing.link('ticket.new', { title: 'Problem with the release' }) })
          : ui.text({ id: 'raise', text: 'To report a problem, write to support@example.com.' }),
        ...mentioned.get().map(({ id, project, title }) => ui.link({ id: `mentioned-${id}`, text: title, href: ticketing.link('ticket', { project, id }) })),
        ...(canPick.get() ? [ui.button({ id: 'pick', label: 'Mention a ticket', onClick: ext.action(mention) })] : []),
      ]),
    );
    return { title: 'Release notes' };
  });

  ticketing.onChange(() => void check());
  await check();
}

connect().then(main).catch((error) => console.error('wiki extension failed to start', error));
