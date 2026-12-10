import { asJsonSchema, issuesToFieldErrors, type FormSubmitResult, type JsonSchema } from '@sduxio/core';
import { ui } from '@sduxio/components';
import { builder, connect, type SduxExtension } from '@sduxio/core/extension';
import { z } from 'zod';
// The portal's published contract for its own component; `builder` turns it into a typed helper.
import { badge } from '../../portal-shared/components';

const statusBadge = builder(badge);

const SURFACE = 'main';

const invoices = [
  { id: 'INV-1001', customer: 'Northwind', amount: '$1,200.00' },
  { id: 'INV-1002', customer: 'Contoso', amount: '$860.50' },
  { id: 'INV-1003', customer: 'Fabrikam', amount: '$2,430.00' },
];

// One schema, written with the extension's library of choice. It never crosses
// the boundary as code: the portal gets its JSON Schema export for instant
// checks, and the extension runs the real thing again on submit.
const Settings = z
  .object({
    name: z.string().min(2),
    email: z.email(),
    plan: z.enum(['free', 'team', 'enterprise']),
    seats: z.number().int().min(2).max(500).optional(),
    newsletter: z.boolean().optional(),
  })
  .refine((value) => value.plan !== 'team' || value.seats !== undefined, {
    path: ['seats'],
    message: 'Team plans need a seat count',
  });

const isTeam: JsonSchema = { properties: { plan: { const: 'team' } }, required: ['plan'] };

// Refinements do not export, so the one rule the portal should also know about is added declaratively.
const settingsSchema: JsonSchema = {
  ...(asJsonSchema(z.toJSONSchema(Settings)) as object),
  if: isTeam,
  then: { required: ['seats'] },
};

async function main(ext: SduxExtension) {
  let count = 0;

  // Handlers are hoisted: each function maps to exactly one action.
  // Tabs are URLs: selecting one asks the portal to navigate, and the route handler does the rest.
  const selectTab = ({ tab }: { tab: string }) => ext.navigate(tab === 'overview' ? '' : tab);

  const bump = (_event: null, by: number) => {
    count += by;
    return ext.update(SURFACE, 'count', { text: `Count: ${count}` });
  };

  const whoAmI = async () => {
    const user = await ext.call<{ name: string }>('portal.getUser');
    await ext.notify(`The portal says you are ${user.name}.`, { level: 'info' });
  };

  // Tokens come from the portal, each for one audience. In real use: `ext.fetch(url, { resource: 'self' })`.
  const showToken = async (_event: null, resource: string) => {
    const { token, expiresAt } = await ext.getToken(resource);
    const claims = JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { aud: string; azp: string };
    const minutes = Math.round((expiresAt - Date.now()) / 60_000);
    await ext.update(SURFACE, 'token-result', {
      text: `Token for ${claims.aud}, issued to “${claims.azp}”, valid for ${minutes} more minutes.`,
    });
  };

  const checkName = async ({ values }: { values: { name?: string } }) => {
    const name = values.name?.trim();
    const text = !name ? 'Enter a name to check.' : name.toLowerCase() === 'admin' ? `“${name}” is taken.` : `“${name}” is available.`;
    await ext.update(SURFACE, 'form-result', { level: 'info', text });
  };

  const submit = async (
    { values }: { values: unknown },
    _params: null,
    context: { accountId: string },
  ): Promise<FormSubmitResult> => {
    const parsed = Settings.safeParse(values);
    if (!parsed.success) return { errors: issuesToFieldErrors(parsed.error.issues) };
    // Something only the extension can know.
    if (parsed.data.name.toLowerCase() === 'admin') return { errors: { name: 'That name is taken' } };

    const { name, plan, seats } = parsed.data;
    await ext.update(SURFACE, 'form-result', {
      level: 'success',
      text: `Saved ${name} on the ${plan} plan${plan === 'team' ? ` with ${seats} seats` : ''} (account ${context.accountId}).`,
    });
    await ext.notify('Settings saved', { level: 'success' });
    return { ok: true };
  };

  const openInvoice = ({ row }: { row: { id: string } }) => ext.navigate(`invoices/${row.id}`);

  // Other extensions can call this only if the portal's manifest for them allows it.
  ext.expose('secret', () => 'the hello extension’s secret');

  const tabsPage = (active: string) =>
    ui.stack({ gap: 'md' }, [
      ui.heading({ text: 'Hello extension', level: 1 }),
      ui.text({
        variant: 'muted',
        text: `Running as "${ext.id}" in a sandboxed iframe. Everything below was described as JSON and drawn by the portal.`,
      }),
      ui.tabs({ id: 'tabs', active, onSelect: ext.action(selectTab) }, [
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
          ui.card({ title: 'Tokens' }, [
            ui.text({ text: 'The portal issues tokens for this extension’s own backend and for services its manifest requires.' }),
            ui.stack({ direction: 'horizontal', gap: 'sm' }, [
              ui.button({ id: 'token-self', label: 'Token for my API', onClick: ext.action(showToken, 'self') }),
              ui.button({ id: 'token-directory', label: 'Token for the directory', onClick: ext.action(showToken, 'directory') }),
            ]),
            ui.text({ id: 'token-result', variant: 'muted', text: 'No token requested yet.' }),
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
        // Context is never rendered. It comes back with every action fired at or below this node.
        ui.tab({ id: 'settings', label: 'Settings', context: { accountId: 'acct_42' } }, [
          ui.form({ id: 'settings-form', submitLabel: 'Save', schema: settingsSchema, onSubmit: ext.action(submit) }, [
            ui.textInput({ name: 'name', label: 'Name', placeholder: 'Ada Lovelace' }),
            // Not a submit: a button inside a form is handed the values as they stand, unvalidated.
            ui.button({ id: 'check-name', label: 'Check name', onClick: ext.action(checkName) }),
            ui.textInput({ name: 'email', label: 'Email', kind: 'email', placeholder: 'ada@example.com' }),
            ui.select({
              name: 'plan',
              label: 'Plan',
              value: 'free',
              options: [
                { value: 'free', label: 'Free' },
                { value: 'team', label: 'Team' },
                { value: 'enterprise', label: 'Enterprise' },
              ],
            }),
            // Appears as soon as "Team" is chosen, with no round trip to the extension.
            ui.card({ id: 'team-options', title: 'Team options', visibleWhen: isTeam }, [
              ui.numberInput({ name: 'seats', label: 'Seats', min: 2, max: 500 }),
            ]),
            ui.checkbox({ name: 'newsletter', label: 'Send me the newsletter' }),
          ]),
          ui.alert({ id: 'form-result', level: 'info', text: 'Nothing saved yet.' }),
        ]),
      ]),
      // A type this portal does not implement, to show graceful degradation.
      ...(ext.supports('acme.sparkline') ? [] : [{ type: 'acme.sparkline', props: { points: [1, 4, 2, 8] } }]),
    ]);

  // A dialog is modal and answers a question. Its content is given inline here, and `close` hands back the answer.
  const voided = new Set<string>();
  const voidInvoice = async (_event: null, _params: null, context: { invoiceId: string }) => {
    const { dismissed, value } = await ext.open<{ confirmed: boolean }>({
      kind: 'dialog',
      title: 'Void invoice',
      size: 'sm',
      content: ({ close, action }) =>
        ui.stack({ gap: 'md' }, [
          ui.text({ text: `Void invoice ${context.invoiceId}? This cannot be undone.` }),
          ui.stack({ direction: 'horizontal', gap: 'sm' }, [
            ui.button({ id: 'confirm-void', label: 'Void it', variant: 'danger', onClick: action(() => close({ confirmed: true })) }),
            ui.button({ id: 'keep', label: 'Keep it', onClick: action(() => close({ confirmed: false })) }),
          ]),
        ]),
    });
    if (dismissed || !value?.confirmed) return;
    voided.add(context.invoiceId);
    await ext.update(SURFACE, 'invoice-status', { text: 'This invoice is void.' });
    if (ext.supports(badge.type)) await ext.update(SURFACE, 'invoice-badge', { text: 'Void', tone: 'bad' });
  };

  // An aside sits beside the page, which stays usable. This one shows a partial that belongs to
  // another extension, by route; the same grant that lets hello embed it lets hello open it.
  const showCustomer = (_event: null, _params: null, context: { customer: string }) => {
    // Not awaited: the action should finish now, not when the user closes the aside.
    // The portal may refuse (it shows one aside at a time), so the rejection is handled.
    ext
      .open({ kind: 'aside', title: 'Customer', extension: 'customers', route: `/customers/${context.customer.toLowerCase()}/card` })
      .catch((error: Error) => ext.notify(error.message, { level: 'warning' }));
  };

  // Routes are relative to wherever the portal mounted this extension.
  let showing: 'tabs' | 'invoice' | undefined;
  const showTab = async (tab: string, title: string) => {
    // The tabs page stays in place between tabs so the form keeps its state.
    if (showing === 'tabs') await ext.update(SURFACE, 'tabs', { active: tab });
    else await ext.render(SURFACE, tabsPage(tab));
    showing = 'tabs';
    return { title };
  };
  ext.route('/', () => showTab('overview', 'Hello'));
  ext.route('/invoices', () => showTab('invoices', 'Invoices'));
  ext.route('/settings', () => showTab('settings', 'Settings'));
  ext.route('/invoices/:id', async ({ params }) => {
    const invoice = invoices.find((candidate) => candidate.id === params.id);
    if (!invoice) return { notFound: true };
    showing = 'invoice';
    await ext.render(
      SURFACE,
      ui.stack({ gap: 'md' }, [
        ui.link({ id: 'back', text: '← All invoices', href: 'invoices' }),
        ui.heading({ text: `Invoice ${invoice.id}`, level: 1 }),
        // A component this portal defines beyond the standard set. Another portal may not have it.
        ...(ext.supports(badge.type)
          ? [statusBadge({ id: 'invoice-badge', text: voided.has(invoice.id) ? 'Void' : 'Open', tone: voided.has(invoice.id) ? 'bad' : 'good' })]
          : []),
        ui.card({ title: 'Amount due' }, [ui.text({ text: invoice.amount })]),
        ui.stack({ direction: 'horizontal', gap: 'sm', context: { invoiceId: invoice.id, customer: invoice.customer } }, [
          ui.button({ id: 'void', label: 'Void invoice', variant: 'danger', onClick: ext.action(voidInvoice) }),
          ui.button({ id: 'customer-aside', label: 'Customer details', onClick: ext.action(showCustomer) }),
        ]),
        ui.text({ id: 'invoice-status', variant: 'muted', text: voided.has(invoice.id) ? 'This invoice is void.' : 'This invoice is open.' }),
        ui.heading({ text: 'Customer', level: 2 }),
        // Rendered and handled by the customers extension, in its own sandbox.
        ui.partial({ id: 'customer', extension: 'customers', route: `/customers/${invoice.customer.toLowerCase()}/card` }),
      ]),
    );
    return { title: `Invoice ${invoice.id}` };
  });
}

connect().then(main, (error) => console.error('hello extension failed to start', error));
