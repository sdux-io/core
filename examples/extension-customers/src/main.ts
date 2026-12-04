import { connect, ui, type SduxExtension } from '@sdux/core/extension';

const customers: Record<string, { name: string; contact: string; since: string }> = {
  northwind: { name: 'Northwind', contact: 'maria@northwind.example', since: '2019' },
  contoso: { name: 'Contoso', contact: 'li@contoso.example', since: '2021' },
  fabrikam: { name: 'Fabrikam', contact: 'sam@fabrikam.example', since: '2023' },
};

async function main(ext: SduxExtension) {
  // State: changing it redraws every view that reads it, wherever that view is on screen.
  const notes = ext.state<Record<string, number>>({});

  // One handler for every card. Which customer comes from the card's own context; where the card is
  // shown does not matter.
  const addNote = (_event: null, _params: null, context: { customer: string }) =>
    notes.update((all) => ({ ...all, [context.customer]: (all[context.customer] ?? 0) + 1 }));

  // A partial: other extensions can place this card in their own pages, if the portal lets them.
  ext.partial('/customers/:key/card', ({ params, embedder }) => {
    const customer = customers[params.key];
    if (!customer) return { notFound: true };
    // Returning a function makes this a live view. The same card can be in a page and in an aside at
    // once; both are redrawn when the notes change.
    return () =>
      ui.card({ title: customer.name, context: { customer: params.key } }, [
        ui.text({ text: `Contact: ${customer.contact}` }),
        ui.text({ variant: 'muted', text: `Customer since ${customer.since}. Shown inside “${embedder}”.` }),
        ui.text({ id: 'notes', text: `Notes: ${notes.get()[params.key] ?? 0}` }),
        ui.stack({ direction: 'horizontal', gap: 'sm' }, [
          ui.button({ id: 'add-note', label: 'Add note', onClick: ext.action(addNote) }),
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
