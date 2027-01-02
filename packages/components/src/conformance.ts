import { jsonEqual, type Json, type SduxNode } from '@sduxio/core';
import type { ConformanceCase, ConformanceContext } from '@sduxio/core/testing';
import { ui } from './builders';
import type { Identity } from './types';

/**
 * What a renderer must do to honour the standard vocabulary, as cases for the
 * conformance harness in `@sduxio/core/testing`:
 *
 *     import { conformance } from '@sduxio/core/testing';
 *     import { standardDefinitions } from '@sduxio/components';
 *     import { standardConformance } from '@sduxio/components/conformance';
 *
 *     for (const check of conformance(adapter, standardConformance, { components: standardDefinitions })) {
 *       it(check.name, check.run);
 *     }
 *
 * The cases say nothing about looks. They cover what an extension author
 * relies on: what was sent is shown, as text; each event comes back with the
 * payload its definition gives; forms, tabs and partials behave as documented.
 */

const test = (name: string, run: (context: ConformanceContext) => Promise<void>): ConformanceCase => ({ name, run });
const show = (value: unknown) => JSON.stringify(value);

/** Would be an image and bold text if a renderer treated it as HTML. */
const MARKUP = '<img src="x" onerror="alert(1)"><b>not bold</b>';

const options = [
  { value: 'solo', label: 'Solo plan' },
  { value: 'team', label: 'Team plan' },
];
const whenGift = { properties: { gift: { const: true } }, required: ['gift'] };

/** One node of every type that shows text, with the text it must show. */
const texts: [type: string, node: (text: string) => SduxNode, extra?: string[]][] = [
  ['sdux.heading', (text) => ui.heading({ id: 'node', text })],
  ['sdux.text', (text) => ui.text({ id: 'node', text })],
  ['sdux.button', (label) => ui.button({ id: 'node', label })],
  ['sdux.link', (text) => ui.link({ id: 'node', text, href: 'https://example.com/' })],
  ['sdux.alert', (text) => ui.alert({ id: 'node', text, title: `Title ${text}` })],
  ['sdux.status', (title) => ui.status({ id: 'node', kind: 'notFound', title, text: `About ${title}` })],
  ['sdux.card', (title) => ui.card({ id: 'node', title }, [ui.text({ text: `Inside ${title}` })])],
  [
    'sdux.page',
    (title) => ui.page({ id: 'node', title, subtitle: `About ${title}`, menu: { items: [{ id: 'one', label: `Item ${title}`, href: 'one', group: `Group ${title}` }] } }, [ui.text({ text: `Inside ${title}` })]),
  ],
  ['sdux.text-input', (label) => ui.textInput({ id: 'node', name: 'a', label })],
  ['sdux.number-input', (label) => ui.numberInput({ id: 'node', name: 'a', label })],
  ['sdux.checkbox', (label) => ui.checkbox({ id: 'node', name: 'a', label })],
  ['sdux.select', (label) => ui.select({ id: 'node', name: 'a', label, options: [{ value: 'one', label: `Option ${label}` }] })],
  ['sdux.tabs', (label) => ui.tabs({ id: 'node' }, [ui.tab({ id: 'first', label }, [ui.text({ text: `Inside ${label}` })])])],
  [
    'sdux.table',
    (text) => ui.table({ id: 'node', columns: [{ key: 'name', label: `Column ${text}` }, { key: 'count', label: 'Count' }], rows: [{ name: text, count: 7 }] }),
    ['7'],
  ],
];
const expected = (type: string, text: string, extra: string[] = []) => {
  const also = (type === 'sdux.page' ? ['About', 'Item', 'Group'] : type === 'sdux.status' ? ['About'] : []).map((word) => `${word} ${text}`);
  const prefix = { 'sdux.alert': 'Title', 'sdux.card': 'Inside', 'sdux.page': 'Inside', 'sdux.select': 'Option', 'sdux.tabs': 'Inside', 'sdux.table': 'Column' }[type];
  return [text, ...(prefix ? [`${prefix} ${text}`] : []), ...also, ...extra];
};

export const standardConformance: ConformanceCase[] = [
  // ---- what was sent is what is shown ---------------------------------------

  ...texts.map(([type, node, extra]) =>
    test(`${type} shows the text it was given`, async (t) => {
      await t.render(ui.stack({}, [node('Quarterly totals')]));
      for (const text of expected(type, 'Quarterly totals', extra)) {
        t.check(t.text('node').includes(text), `expected to find "${text}" in what was drawn, which reads ${show(t.text('node'))}`);
      }
    }),
  ),

  test('text from an extension is shown as text, never as markup', async (t) => {
    await t.render(ui.stack({}, texts.map(([, node], index) => ({ ...node(MARKUP), id: `node-${index}` }))));
    texts.forEach(([type, , extra], index) => {
      for (const text of expected(type, MARKUP, extra)) {
        t.check(t.text(`node-${index}`).includes(text), `${type} did not show ${show(text)} as written; it reads ${show(t.text(`node-${index}`))}`);
      }
    });
    const made = t.container.querySelector('img, b');
    t.check(!made, `text was turned into markup: the surface contains a <${made?.tagName.toLowerCase()}> element the extension only wrote about`);
  }),

  test('sdux.stack and sdux.card draw their children, in order', async (t) => {
    await t.render(ui.stack({ id: 'page' }, [ui.text({ text: 'First.' }), ui.card({ id: 'card' }, [ui.text({ text: 'Second.' }), ui.text({ text: 'Third.' })]), ui.divider(), ui.text({ text: 'Fourth.' })]));
    const text = t.text('page');
    const places = ['First.', 'Second.', 'Third.', 'Fourth.'].map((part) => text.indexOf(part));
    t.check(places.every((place, index) => place >= 0 && (index === 0 || place > places[index - 1]!)), `expected the four texts in order, but the stack reads ${show(text)}`);
    t.check(t.text('card').includes('Second.') && !t.text('card').includes('Fourth.'), `the card should hold its own children only; it reads ${show(t.text('card'))}`);
  }),

  test('a surface follows updates, new renders and being cleared', async (t) => {
    await t.render(ui.stack({}, [ui.text({ id: 'status', text: 'Draft' })]));
    await t.update('status', { text: 'Sent' });
    t.check(t.text('status') === 'Sent', `after an update the text should read "Sent", not ${show(t.text('status'))}`);
    await t.render(ui.stack({}, [ui.heading({ id: 'title', text: 'Another page' })]));
    t.check(t.text().includes('Another page') && !t.text().includes('Sent'), `after a new render the surface should show only the new tree; it reads ${show(t.text())}`);
    await t.page.dispose('main');
    await t.eventually(() => !t.text().includes('Another page'), 'the surface was cleared, but what it showed is still drawn');
  }),

  test('a component the portal does not offer leaves the rest of the page standing', async (t) => {
    await t.render(ui.stack({}, [ui.text({ id: 'before', text: 'Before' }), { type: 'conformance.not-offered', props: { text: 'x' } }, ui.text({ id: 'after', text: 'After' })]));
    t.check(t.text('before') === 'Before' && t.text('after') === 'After', 'the nodes either side of an unknown component should still be drawn');
  }),

  // ---- events ---------------------------------------------------------------

  test('sdux.button reports a click with a null event', async (t) => {
    await t.render(ui.stack({}, [ui.button({ id: 'go', label: 'Go', onClick: t.action('clicked') })]));
    await t.driver.click(t.node('go'));
    const event = await t.fired('clicked');
    t.check(event === null, `outside a form the event should be null, not ${show(event)}`);
  }),

  test('sdux.button does nothing while disabled', async (t) => {
    await t.render(ui.stack({}, [ui.button({ id: 'go', label: 'Go', disabled: true, onClick: t.action('clicked') })]));
    t.check(!t.driver.enabled(t.node('go')), 'a button with `disabled: true` should not be usable');
    await t.driver.click(t.node('go'));
    await t.settle();
    t.check(t.events('clicked').length === 0, 'a disabled button fired its onClick');
  }),

  test('sdux.link fires onClick, when it has one, instead of navigating', async (t) => {
    await t.render(ui.stack({}, [ui.link({ id: 'more', text: 'More', onClick: t.action('clicked') })]));
    await t.driver.click(t.node('more'));
    const event = await t.fired('clicked');
    t.check(event === null, `outside a form the event should be null, not ${show(event)}`);
  }),

  test('sdux.link to a page of another extension is text until that page is known, and text again when it is gone', async (t) => {
    t.other.route('/things/:id', () => undefined, { link: 'thing' });
    const at = (extension: string) => t.page.extension(extension).link('thing', { id: '7' });
    await t.render(ui.stack({}, [ui.link({ id: 'there', text: 'Thing 7', href: at('other') }), ui.link({ id: 'absent', text: 'Thing 8', href: at('absent') })]));
    const href = (id: string) => (t.node(id).matches('a') ? t.node(id) : t.node(id).querySelector('a'))?.getAttribute('href') ?? undefined;
    await t.eventually(() => href('there')?.endsWith('/other/things/7') === true, 'the link should lead to the page once the other extension has said which links it has');
    t.check(t.text('absent') === 'Thing 8' && href('absent') === undefined, `a link to an extension the portal does not have should be its text and no link; its href is ${show(href('absent'))}`);
    t.host.unregister('other');
    await t.eventually(() => t.text('there') === 'Thing 7' && href('there') === undefined, 'the link should be plain text again once the other extension is gone');
  }),

  test('sdux.page marks the menu item it is at, and links each item to its place', async (t) => {
    const page = (active?: string) =>
      ui.stack({}, [
        ui.page({ id: 'page', title: 'Account 42', menu: { ...(active ? { active } : {}), items: [{ id: 'overview', label: 'Overview', href: 'accounts/42' }, { id: 'keys', label: 'Access keys', href: 'accounts/42/keys' }] } }, [
          ui.text({ id: 'content', text: 'The content.' }),
        ]),
      ]);
    const current = () => [...t.node('page').querySelectorAll('[aria-current="page"]')].map((element) => element.textContent?.trim());
    await t.render(page('keys'));
    t.check(show(current()) === show(['Access keys']), `the active item should be the one marked aria-current="page"; marked: ${show(current())}`);
    const links = [...t.node('page').querySelectorAll('a')].map((link) => link.getAttribute('href') ?? '');
    t.check(links.length === 2 && links[1]!.endsWith('/page/accounts/42/keys'), `each item should be a link to its href, resolved against the extension's mount; the links are ${show(links)}`);
    t.check(t.visible('content'), 'the content should be drawn beside the menu');
    await t.render(page());
    t.check(current().length === 0, `with no \`active\`, no item should be marked; marked: ${show(current())}`);
  }),

  test('sdux.tabs shows the active tab only, and the first when none is named', async (t) => {
    const tabs = (active?: string) =>
      ui.stack({}, [
        ui.tabs({ id: 'tabs', ...(active ? { active } : {}) }, [
          ui.tab({ id: 'a', label: 'Alpha' }, [ui.text({ id: 'in-a', text: 'Alpha content' })]),
          ui.tab({ id: 'b', label: 'Beta' }, [ui.text({ id: 'in-b', text: 'Beta content' })]),
        ]),
      ]);
    await t.render(tabs());
    t.check(t.visible('in-a') && !t.visible('in-b'), 'with no `active`, the first tab’s content should be showing and the second’s not');
    t.check(t.text('tabs').includes('Alpha') && t.text('tabs').includes('Beta'), 'every tab’s label should be showing');
    await t.render(tabs('b'));
    t.check(t.visible('in-b') && !t.visible('in-a'), 'with `active: "b"`, the second tab’s content should be showing and the first’s not');
  }),

  test('sdux.tabs reports the tab chosen and waits to be told before switching', async (t) => {
    await t.render(
      ui.stack({}, [
        ui.tabs({ id: 'tabs', active: 'a', onSelect: t.action('selected') }, [
          ui.tab({ id: 'a', label: 'Alpha' }, [ui.text({ id: 'in-a', text: 'Alpha content' })]),
          ui.tab({ id: 'b', label: 'Beta' }, [ui.text({ id: 'in-b', text: 'Beta content' })]),
          ui.tab({ id: 'c', label: 'Gamma', disabled: true }, [ui.text({ id: 'in-c', text: 'Gamma content' })]),
        ]),
      ]),
    );
    await t.driver.selectTab(t.node('tabs'), 'Beta');
    const event = await t.fired('selected');
    t.check(jsonEqual(event, { tab: 'b' }), `the event should be {"tab":"b"}, the tab’s id, not ${show(event)}`);
    await t.settle();
    t.check(t.visible('in-a') && !t.visible('in-b'), 'the extension decides which tab is active: the content must not switch until it sends a new `active`');
    await t.update('tabs', { active: 'b' });
    t.check(t.visible('in-b') && !t.visible('in-a'), 'after `active` changed to "b", the second tab’s content should be showing');
    await t.driver.selectTab(t.node('tabs'), 'Gamma');
    await t.settle();
    t.check(t.events('selected').length === 1, 'a disabled tab reported being chosen');
  }),

  test('sdux.table reports the row chosen', async (t) => {
    const rows = [
      { id: 'INV-1', total: 120 },
      { id: 'INV-2', total: 80 },
    ];
    await t.render(ui.stack({}, [ui.table({ id: 'invoices', columns: [{ key: 'id', label: 'Invoice' }, { key: 'total', label: 'Total' }], rows, onRowSelect: t.action('chosen') })]));
    for (const cell of ['Invoice', 'Total', 'INV-1', '120', 'INV-2', '80']) t.check(t.text('invoices').includes(cell), `expected to find "${cell}" in the table, which reads ${show(t.text('invoices'))}`);
    await t.driver.selectRow(t.node('invoices'), 1);
    const event = await t.fired('chosen');
    t.check(jsonEqual(event, { index: 1, row: rows[1] }), `the event should be ${show({ index: 1, row: rows[1] })}, not ${show(event)}`);
  }),

  test('sdux.text-input shows its value and reports a change', async (t) => {
    await t.render(ui.stack({}, [ui.textInput({ id: 'name', name: 'name', label: 'Name', value: 'Ada', onChange: t.action('changed') })]));
    t.check(t.driver.value(t.node('name')) === 'Ada', `the field should show its value "Ada", not ${show(t.driver.value(t.node('name')))}`);
    await t.driver.fill(t.node('name'), 'Grace');
    const event = await t.fired('changed');
    t.check(jsonEqual(event, { value: 'Grace' }), `the event should be {"value":"Grace"}, not ${show(event)}`);
  }),

  test('sdux.number-input reports a number, and null when emptied', async (t) => {
    await t.render(ui.stack({}, [ui.numberInput({ id: 'seats', name: 'seats', label: 'Seats', value: 2, onChange: t.action('changed') })]));
    t.check(t.driver.value(t.node('seats')) === '2', `the field should show its value 2, not ${show(t.driver.value(t.node('seats')))}`);
    await t.driver.fill(t.node('seats'), '42');
    let event = await t.fired('changed');
    t.check(jsonEqual(event, { value: 42 }), `the event should be {"value":42}, a number, not ${show(event)}`);
    await t.driver.fill(t.node('seats'), '');
    event = await t.fired('changed', 2);
    t.check(jsonEqual(event, { value: null }), `an emptied field should report {"value":null}, not ${show(event)}`);
  }),

  test('sdux.select shows its value and reports a choice', async (t) => {
    await t.render(ui.stack({}, [ui.select({ id: 'plan', name: 'plan', label: 'Plan', value: 'team', options, onChange: t.action('changed') })]));
    t.check(t.driver.value(t.node('plan')) === 'team', `the field should show its value "team", not ${show(t.driver.value(t.node('plan')))}`);
    await t.driver.choose(t.node('plan'), 'solo');
    const event = await t.fired('changed');
    t.check(jsonEqual(event, { value: 'solo' }), `the event should be {"value":"solo"}, the option’s value, not ${show(event)}`);
  }),

  test('sdux.checkbox shows whether it is ticked and reports a change', async (t) => {
    await t.render(ui.stack({}, [ui.checkbox({ id: 'news', name: 'news', label: 'Send me news', checked: true, onChange: t.action('changed') })]));
    t.check(t.driver.value(t.node('news')) === true, 'a checkbox with `checked: true` should be ticked');
    await t.driver.toggle(t.node('news'));
    const event = await t.fired('changed');
    t.check(jsonEqual(event, { checked: false }), `the event should be {"checked":false}, not ${show(event)}`);
  }),

  // ---- forms ----------------------------------------------------------------

  test('sdux.form submits the values as they are on screen', async (t) => {
    await t.render(
      ui.stack({}, [
        ui.form({ id: 'form', onSubmit: t.action('submitted') }, [
          ui.textInput({ id: 'name', name: 'name', label: 'Name' }),
          ui.card({}, [ui.textInput({ id: 'city', name: 'address.city', label: 'City' })]),
          ui.textInput({ id: 'nickname', name: 'nickname', label: 'Nickname' }),
          ui.textInput({ id: 'ref', name: 'ref', label: 'Reference', value: 'R-1' }),
          ui.numberInput({ id: 'seats', name: 'seats', label: 'Seats' }),
          ui.select({ id: 'plan', name: 'plan', label: 'Plan', options }),
          ui.checkbox({ id: 'news', name: 'news', label: 'Send me news' }),
          ui.checkbox({ id: 'terms', name: 'terms', label: 'I agree' }),
        ]),
      ]),
    );
    await t.driver.fill(t.node('name'), 'Ada');
    await t.driver.fill(t.node('city'), 'Paris');
    await t.driver.fill(t.node('seats'), '3');
    await t.driver.toggle(t.node('terms'));
    await t.settle();
    await t.driver.submit(t.node('form'));
    const event = await t.fired('submitted');
    // Dotted names nest, an empty text field is left out, a number field gives a number,
    // a select gives the option it shows and an unticked checkbox is false.
    const values: Json = { name: 'Ada', address: { city: 'Paris' }, ref: 'R-1', seats: 3, plan: 'solo', news: false, terms: true };
    t.check(jsonEqual(event, { values }), `the event should be ${show({ values })}, not ${show(event)}`);
  }),

  test('sdux.form checks the values against its schema before submitting, and says what is wrong', async (t) => {
    const schema = { type: 'object', properties: { name: { type: 'string', minLength: 3, errorMessage: 'Names have three letters or more' } } };
    await t.render(ui.stack({}, [ui.form({ id: 'form', schema, onSubmit: t.action('submitted') }, [ui.textInput({ id: 'name', name: 'name', label: 'Name' })])]));
    await t.driver.fill(t.node('name'), 'Al');
    await t.driver.submit(t.node('form'));
    await t.settle();
    t.check(t.events('submitted').length === 0, 'values that fail the form’s schema were submitted to the extension');
    t.check(t.text('form').includes('Names have three letters or more'), `the schema’s own message should be showing; the form reads ${show(t.text('form'))}`);
    await t.driver.fill(t.node('name'), 'Alan');
    await t.driver.submit(t.node('form'));
    const event = await t.fired('submitted');
    t.check(jsonEqual(event, { values: { name: 'Alan' } }), `once valid, the form should submit {"values":{"name":"Alan"}}, not ${show(event)}`);
  }),

  test('sdux.form shows the errors its extension answers with', async (t) => {
    const result = { errors: { name: 'That name is taken' }, formError: 'Nothing was saved' };
    await t.render(ui.stack({}, [ui.form({ id: 'form', onSubmit: t.action('submitted', { result }) }, [ui.textInput({ id: 'name', name: 'name', label: 'Name' })])]));
    await t.driver.fill(t.node('name'), 'admin');
    await t.driver.submit(t.node('form'));
    await t.fired('submitted');
    await t.eventually(
      () => t.text('form').includes('That name is taken') && t.text('form').includes('Nothing was saved'),
      'the field error and the form error returned by onSubmit should both be showing',
    );
  }),

  test('sdux.form keeps what the user typed across renders, until the extension sends a new value', async (t) => {
    const form = (note: string, value?: string) =>
      ui.stack({}, [ui.text({ id: 'note', text: note }), ui.form({ id: 'form' }, [ui.textInput({ id: 'name', name: 'name', label: 'Name', ...(value === undefined ? {} : { value }) })])]);
    await t.render(form('one'));
    await t.driver.fill(t.node('name'), 'Ada');
    await t.render(form('two'));
    t.check(t.text('note') === 'two', 'the second render should be showing');
    t.check(t.driver.value(t.node('name')) === 'Ada', `rendering again must not lose what was typed; the field shows ${show(t.driver.value(t.node('name')))}`);
    await t.render(form('three', 'Grace'));
    t.check(t.driver.value(t.node('name')) === 'Grace', `a changed \`value\` prop replaces what was typed; the field shows ${show(t.driver.value(t.node('name')))}`);
  }),

  test('sdux.button and sdux.link inside a form send its values, not validated', async (t) => {
    const schema = { type: 'object', required: ['email'], properties: { name: { type: 'string', minLength: 10 } } };
    await t.render(
      ui.stack({}, [
        ui.form({ id: 'form', schema }, [
          ui.textInput({ id: 'name', name: 'name', label: 'Name' }),
          ui.button({ id: 'check', label: 'Check name', onClick: t.action('checked') }),
          ui.link({ id: 'draft', text: 'Save draft', onClick: t.action('drafted') }),
        ]),
      ]),
    );
    await t.driver.fill(t.node('name'), 'Ada');
    await t.driver.click(t.node('check'));
    let event = await t.fired('checked');
    t.check(jsonEqual(event, { values: { name: 'Ada' } }), `the button’s event should be {"values":{"name":"Ada"}}, not ${show(event)}`);
    await t.driver.click(t.node('draft'));
    event = await t.fired('drafted');
    t.check(jsonEqual(event, { values: { name: 'Ada' } }), `the link’s event should be {"values":{"name":"Ada"}}, not ${show(event)}`);
  }),

  test('visibleWhen shows a node only while the form’s values match', async (t) => {
    await t.render(
      ui.stack({}, [ui.form({ id: 'form' }, [ui.checkbox({ id: 'gift', name: 'gift', label: 'This is a gift' }), ui.textInput({ id: 'message', name: 'message', label: 'Message', visibleWhen: whenGift })])]),
    );
    t.check(!t.visible('message'), 'the field should be hidden until its `visibleWhen` matches');
    await t.driver.toggle(t.node('gift'));
    await t.eventually(() => t.visible('message'), 'the field should show once its `visibleWhen` matches');
    await t.driver.toggle(t.node('gift'));
    await t.eventually(() => !t.visible('message'), 'the field should hide again when its `visibleWhen` stops matching');
  }),

  test('enabledWhen makes a node usable only while the form’s values match', async (t) => {
    await t.render(
      ui.stack({}, [ui.form({ id: 'form' }, [ui.checkbox({ id: 'gift', name: 'gift', label: 'This is a gift' }), ui.textInput({ id: 'message', name: 'message', label: 'Message', enabledWhen: whenGift })])]),
    );
    t.check(!t.driver.enabled(t.node('message')), 'the field should not be usable until its `enabledWhen` matches');
    await t.driver.toggle(t.node('gift'));
    await t.eventually(() => t.driver.enabled(t.node('message')), 'the field should be usable once its `enabledWhen` matches');
  }),

  // ---- partials -------------------------------------------------------------

  test('sdux.partial shows the other extension’s content and sends its actions to that extension', async (t) => {
    t.partial('/card', ui.card({ id: 'card', title: 'From the other extension' }, [ui.button({ id: 'note', label: 'Add note', onClick: t.action('noted', { owner: 'other' }) })]));
    await t.render(ui.stack({}, [ui.text({ id: 'own', text: 'From the page' }), ui.partial({ id: 'slot', extension: 'other', route: '/card' })]));
    await t.eventually(() => t.text().includes('From the other extension'), 'the partial’s content should be showing inside the page');
    await t.driver.click(t.node('note'));
    // The action belongs to `other`. Invoked on the page's extension it would be refused and never arrive.
    await t.fired('noted');
  }),

  test('sdux.form leaves out fields that belong to a partial inside it', async (t) => {
    t.partial('/fields', ui.textInput({ id: 'theirs', name: 'theirs', label: 'Theirs', value: 'yours' }));
    await t.render(
      ui.stack({}, [ui.form({ id: 'form', onSubmit: t.action('submitted') }, [ui.textInput({ id: 'ours', name: 'ours', label: 'Ours' }), ui.partial({ id: 'slot', extension: 'other', route: '/fields' })])]),
    );
    await t.eventually(() => t.driver.find(t.container, 'theirs') !== null, 'the partial’s content should be showing inside the form');
    await t.driver.fill(t.node('ours'), 'mine');
    await t.driver.submit(t.node('form'));
    const event = await t.fired('submitted');
    t.check(jsonEqual(event, { values: { ours: 'mine' } }), `a partial belongs to another extension, so its fields are not this form’s: expected {"values":{"ours":"mine"}}, not ${show(event)}`);
  }),

  test('sdux.partial with nothing to show leaves the rest of the page standing', async (t) => {
    await t.render(ui.stack({}, [ui.text({ id: 'before', text: 'Before' }), ui.partial({ id: 'slot', extension: 'other', route: '/missing' }), ui.text({ id: 'after', text: 'After' })]));
    await t.settle();
    t.check(t.text('before') === 'Before' && t.text('after') === 'After', 'the nodes either side of an empty partial should still be drawn');
  }),
];

/** What `identityInputConformance` needs to know about the renderer it is checking. */
export interface IdentityInputSubject {
  /** Two users the renderer's directory has, exactly as choosing them gives them. */
  identities: readonly [Required<Identity>, Required<Identity>];
  /**
   * Choose somebody, as the user would. Default: type their name into the
   * `input` and click the `[role="option"]` with that name once it is there.
   */
  pick?(element: Element, identity: Required<Identity>): void | Promise<void>;
  /** Take somebody out again. Default: click the `button` whose label (`aria-label`, or else its text) has their name in it. */
  remove?(element: Element, identity: Required<Identity>): void | Promise<void>;
}

/**
 * Cases for a portal that offers `optional.identityInput`. Have the renderer
 * use a directory of the test's own, and name two of the users in it.
 */
export function identityInputConformance({ identities: [first, second], pick, remove }: IdentityInputSubject): ConformanceCase[] {
  const choose = async (t: ConformanceContext, id: string, who: Required<Identity>) => {
    if (pick) return void (await pick(t.node(id), who));
    const input = t.node(id).querySelector('input');
    t.check(input, 'found no input to search with; if this renderer draws it another way, pass `pick`');
    const view = input!.ownerDocument.defaultView!;
    input!.focus();
    // Through the element's own setter, as typing does, so a framework that tracks the value notices.
    Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, 'value')!.set!.call(input, who.displayName);
    input!.dispatchEvent(new view.Event('input', { bubbles: true }));
    const option = () => [...t.node(id).querySelectorAll<HTMLElement>('[role="option"]')].find((each) => each.textContent?.includes(who.displayName));
    await t.eventually(() => option() !== undefined, `searching for ${show(who.displayName)} should offer them as an option; if this renderer draws it another way, pass \`pick\``);
    option()!.click();
    await t.settle();
  };
  const takeOut = async (t: ConformanceContext, id: string, who: Required<Identity>) => {
    if (remove) return void (await remove(t.node(id), who));
    const button = [...t.node(id).querySelectorAll('button')].find((each) => (each.getAttribute('aria-label') ?? each.textContent ?? '').includes(who.displayName));
    t.check(button, `found no button to take ${show(who.displayName)} out with; if this renderer draws it another way, pass \`remove\``);
    button!.click();
    await t.settle();
  };
  const shows = (t: ConformanceContext, id: string, who: Required<Identity>) =>
    t.eventually(() => t.text(id).includes(who.displayName), `expected to find ${show(who.displayName)} among those chosen`);

  return [
    test('sdux.identity-input shows its label, as text', async (t) => {
      await t.render(ui.stack({}, [ui.identityInput({ id: 'owners', name: 'owners', label: MARKUP })]));
      t.check(t.text('owners').includes(MARKUP), `the label should be showing as written; the field reads ${show(t.text('owners'))}`);
    }),

    test('sdux.identity-input shows people by the name its directory has, whatever the extension calls them', async (t) => {
      await t.render(ui.stack({}, [ui.identityInput({ id: 'owners', name: 'owners', label: 'Owners', value: [{ id: first.id, displayName: 'Somebody else' }] })]));
      await shows(t, 'owners', first);
      t.check(!t.text('owners').includes('Somebody else'), 'the extension’s own name for somebody was shown, so it could pass one person off as another');
    }),

    test('sdux.identity-input reports whom the user chose, and when they are taken out', async (t) => {
      await t.render(ui.stack({}, [ui.identityInput({ id: 'owners', name: 'owners', label: 'Owners', multiple: true, onChange: t.action('changed') })]));
      await choose(t, 'owners', first);
      let event = await t.fired('changed');
      t.check(jsonEqual(event, { value: [first] }), `the event should be ${show({ value: [first] })}, with nothing else from the directory, not ${show(event)}`);
      await choose(t, 'owners', second);
      event = await t.fired('changed', 2);
      t.check(jsonEqual(event, { value: [first, second] }), `the event should be ${show({ value: [first, second] })}, not ${show(event)}`);
      await takeOut(t, 'owners', first);
      event = await t.fired('changed', 3);
      t.check(jsonEqual(event, { value: [second] }), `the event should be ${show({ value: [second] })}, not ${show(event)}`);
    }),

    test('sdux.identity-input holds one at a time, unless told otherwise', async (t) => {
      await t.render(ui.stack({}, [ui.form({ id: 'form', onSubmit: t.action('submitted') }, [ui.identityInput({ id: 'owner', name: 'owner', label: 'Owner' })])]));
      await choose(t, 'owner', first);
      await choose(t, 'owner', second);
      await t.driver.submit(t.node('form'));
      const event = await t.fired('submitted');
      t.check(jsonEqual(event, { values: { owner: [second] } }), `the event should be ${show({ values: { owner: [second] } })}, not ${show(event)}`);
    }),

    test('sdux.identity-input does not tell the extension the name of an id it supplied', async (t) => {
      await t.render(
        ui.stack({}, [ui.form({ id: 'form', onSubmit: t.action('submitted') }, [ui.identityInput({ id: 'owners', name: 'owners', label: 'Owners', multiple: true, value: [{ id: first.id }] })])]),
      );
      await shows(t, 'owners', first);
      await choose(t, 'owners', second);
      await t.driver.submit(t.node('form'));
      const event = await t.fired('submitted');
      const values = { owners: [{ id: first.id }, second] };
      t.check(jsonEqual(event, { values }), `those the extension supplied should go back as they came: expected ${show({ values })}, not ${show(event)}`);
    }),

    test('sdux.identity-input with nobody in it is a field not filled in', async (t) => {
      const schema = { type: 'object', required: ['owner'] };
      await t.render(ui.stack({}, [ui.form({ id: 'form', schema, onSubmit: t.action('submitted') }, [ui.identityInput({ id: 'owner', name: 'owner', label: 'Owner', value: [{ id: first.id }] })])]));
      await shows(t, 'owner', first);
      await takeOut(t, 'owner', first);
      await t.driver.submit(t.node('form'));
      await t.settle();
      t.check(t.events('submitted').length === 0, 'the form requires the field, and was submitted with nobody in it');
      await choose(t, 'owner', second);
      await t.driver.submit(t.node('form'));
      const event = await t.fired('submitted');
      t.check(jsonEqual(event, { values: { owner: [second] } }), `the event should be ${show({ values: { owner: [second] } })}, not ${show(event)}`);
    }),
  ];
}
