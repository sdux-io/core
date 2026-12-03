import { connect, ui, type SduxExtension } from '@sdux/core/extension';

const SURFACE = 'main';

const invoices = [
  { id: 'INV-1001', customer: 'Northwind', amount: '$1,200.00' },
  { id: 'INV-1002', customer: 'Contoso', amount: '$860.50' },
  { id: 'INV-1003', customer: 'Fabrikam', amount: '$2,430.00' },
];

async function main(ext: SduxExtension) {
  let count = 0;

  // Handlers are hoisted: each function maps to exactly one action.
  const selectTab = ({ tab }: { tab: string }) => ext.update(SURFACE, 'tabs', { active: tab });

  const bump = (_event: null, by: number) => {
    count += by;
    return ext.update(SURFACE, 'count', { text: `Count: ${count}` });
  };

  const whoAmI = async () => {
    const user = await ext.call<{ name: string }>('portal.getUser');
    await ext.notify(`The portal says you are ${user.name}.`, { level: 'info' });
  };

  const submit = async ({ values }: { values: Record<string, string | boolean> }) => {
    const name = String(values.name ?? '').trim();
    if (!name) {
      await ext.update(SURFACE, 'form-result', { level: 'error', text: 'Name is required.' });
      return;
    }
    await ext.update(SURFACE, 'form-result', {
      level: 'success',
      text: `Saved ${name} on the ${String(values.plan)} plan${values.newsletter ? ', with newsletter' : ''}.`,
    });
    await ext.notify('Settings saved', { level: 'success' });
  };

  const openInvoice = ({ row }: { row: { id: string } }) => ext.navigate(`/invoices/${row.id}`);

  // Other extensions can call this only if the portal's manifest for them allows it.
  ext.expose('secret', () => 'the hello extension’s secret');

  await ext.render(
    SURFACE,
    ui.stack({ gap: 'md' }, [
      ui.heading({ text: 'Hello extension', level: 1 }),
      ui.text({
        variant: 'muted',
        text: `Running as "${ext.id}" in a sandboxed iframe. Everything below was described as JSON and drawn by the portal.`,
      }),
      ui.tabs({ id: 'tabs', active: 'overview', onSelect: ext.action(selectTab) }, [
        ui.tab({ id: 'overview', label: 'Overview' }, [
          ui.card({ title: 'Counter' }, [
            ui.text({ id: 'count', text: 'Count: 0' }),
            ui.stack({ direction: 'horizontal', gap: 'sm' }, [
              ui.button({ id: 'dec', label: '−1', onClick: ext.action(bump, -1) }),
              ui.button({ id: 'inc', label: '+1', variant: 'primary', onClick: ext.action(bump, 1) }),
            ]),
          ]),
          ui.card({ title: 'Portal API' }, [
            ui.text({ text: 'Extensions can call methods the portal chooses to expose.' }),
            ui.button({ id: 'whoami', label: 'Who am I?', onClick: ext.action(whoAmI) }),
          ]),
        ]),
        ui.tab({ id: 'invoices', label: 'Invoices' }, [
          ui.table({
            id: 'invoice-table',
            columns: [
              { key: 'id', label: 'Invoice' },
              { key: 'customer', label: 'Customer' },
              { key: 'amount', label: 'Amount' },
            ],
            rows: invoices,
            onRowSelect: ext.action(openInvoice),
          }),
        ]),
        ui.tab({ id: 'settings', label: 'Settings' }, [
          ui.form({ id: 'settings-form', submitLabel: 'Save', onSubmit: ext.action(submit) }, [
            ui.textInput({ name: 'name', label: 'Name', placeholder: 'Ada Lovelace' }),
            ui.select({
              name: 'plan',
              label: 'Plan',
              value: 'team',
              options: [
                { value: 'free', label: 'Free' },
                { value: 'team', label: 'Team' },
                { value: 'enterprise', label: 'Enterprise' },
              ],
            }),
            ui.checkbox({ name: 'newsletter', label: 'Send me the newsletter' }),
          ]),
          ui.alert({ id: 'form-result', level: 'info', text: 'Nothing saved yet.' }),
        ]),
      ]),
      // A type this portal does not implement, to show graceful degradation.
      ...(ext.supports('acme.sparkline') ? [] : [{ type: 'acme.sparkline', props: { points: [1, 4, 2, 8] } }]),
    ]),
  );
}

connect().then(main, (error) => console.error('hello extension failed to start', error));
