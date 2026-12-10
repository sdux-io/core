import { ui } from '@sduxio/components';
import { connect, type SduxExtension } from '@sduxio/core/extension';

const customers: Record<string, { name: string; contact: string; since: string }> = {
  northwind: { name: 'Northwind', contact: 'maria@northwind.example', since: '2019' },
  contoso: { name: 'Contoso', contact: 'li@contoso.example', since: '2021' },
  fabrikam: { name: 'Fabrikam', contact: 'sam@fabrikam.example', since: '2023' },
};

async function main(ext: SduxExtension) {
  // What the backend holds: every customer's note count. In a real extension this is a service call.
  const saved = new Map<string, number>();

  // What is on screen. A state map holds a value per customer, filled from the backend when a card
  // first reads it and forgotten 30 seconds after the last card showing it has gone. However many
  // customers are browsed, it stays the size of what is visible.
  const notes = ext.stateMap<string, number>((key) => saved.get(key) ?? 0, { keepMs: 30_000 });

  // One handler for every card. Which customer comes from the card's own context; where the card is
  // shown does not matter. Every card for that customer is redrawn, and no other.
  const addNote = (_event: null, _params: null, context: { customer: string }) => {
    const count = (saved.get(context.customer) ?? 0) + 1;
    saved.set(context.customer, count);
    notes.set(context.customer, count);
  };

  // A partial: other extensions can place this card in their own pages, if the portal lets them.
  ext.partial('/customers/:key/card', ({ params, embedder, action }) => {
    const customer = customers[params.key];
    if (!customer) return { notFound: true };
    // State made here belongs to this one copy of the card: opening the details in the aside leaves
    // the copy in the page closed. It is let go, with its action, when this copy leaves the screen.
    const details = ext.state(false);
    const toggleDetails = action(() => details.update((open) => !open));
    // Returning a function makes this a live view. The same card can be in a page and in an aside at
    // once; both are redrawn when the notes change.
    return () =>
      ui.card({ title: customer.name, context: { customer: params.key } }, [
        ui.text({ text: `Contact: ${customer.contact}` }),
        ui.text({ variant: 'muted', text: `Shown inside “${embedder}”.` }),
        ...(details.get() ? [ui.text({ id: 'details', text: `Customer since ${customer.since}.` })] : []),
        ui.text({ id: 'notes', text: `Notes: ${notes.get(params.key)}` }),
        ui.stack({ direction: 'horizontal', gap: 'sm' }, [
          ui.button({ id: 'add-note', label: 'Add note', onClick: ext.action(addNote) }),
          ui.button({ id: 'toggle-details', label: details.get() ? 'Hide details' : 'Show details', onClick: toggleDetails }),
          ui.link({ id: 'open-customer', text: 'Open customer', href: `customers/${params.key}` }),
        ]),
      ]);
  });

  // Its own pages are ordinary routes; they are not embeddable.
  ext.route('/', async () => {
    await ext.render(
      'main',
      ui.stack({ gap: 'md' }, [
        ui.heading({ text: 'Customers', level: 1 }),
        ...Object.entries(customers).map(([key, customer]) => ui.link({ text: customer.name, href: `customers/${key}` })),
      ]),
    );
    return { title: 'Customers' };
  });
  ext.route('/customers/:key', async ({ params }) => {
    const customer = customers[params.key];
    if (!customer) return { notFound: true };
    await ext.render(
      'main',
      ui.stack({ gap: 'md' }, [
        ui.link({ text: '← All customers', href: '' }),
        ui.heading({ id: 'customer-name', text: customer.name, level: 1 }),
        ui.text({ text: `Contact: ${customer.contact}` }),
      ]),
    );
    return { title: customer.name };
  });
}

connect().then(main, (error) => console.error('customers extension failed to start', error));
