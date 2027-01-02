import { ui } from '@sduxio/components';
import { connect, type SduxExtension } from '@sduxio/core/extension';

// A page that mentions a ticket. Ticketing is another extension, which this portal may or may not have.
async function main(ext: SduxExtension) {
  const ticketing = ext.extension('ticketing');
  /** Whether a ticket can be raised from here. A view function cannot wait, so the answer is kept in state. */
  const canRaise = ext.state(false);
  const ask = async () => canRaise.set(await ticketing.supports.link('ticket.new'));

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
      ]),
    );
    return { title: 'Release notes' };
  });

  ticketing.onChange(() => void ask());
  await ask();
}

connect().then(main).catch((error) => console.error('wiki extension failed to start', error));
