# Testing an extension

An extension is code with a contract on the other side of it. `@sduxio/testing`
lets its owner test it against that contract without a browser and without
a portal: it runs a real host in the test process and the extension next to
it. The tests are ordinary unit tests. They run wherever your test runner
does, so they fit in the extension's own CI with nothing else to deploy.

```sh
npm install --save-dev @sduxio/testing
```

It needs `@sduxio/core` and `@sduxio/components`, which an extension already
has. The examples use [Vitest](https://vitest.dev); nothing depends on it.

## What is real, and what is not

The host is the one a portal uses. So in a test:

- every tree the extension sends is validated against the component
  contracts, and a bad one is refused exactly as a portal would refuse it;
- routes, actions, forms, partials, overlays, navigation, notifications and
  method calls go through the protocol, as JSON, both ways;
- grants are enforced: an embed or a call the manifests do not permit fails;
- method contracts are checked on the way in and on the way out.

What is missing is what only a browser adds: the sandbox, the worker, the
network policy, and anything drawn. A test sees the **tree** the extension
asked for, not pixels. How a portal draws a button is the portal's test to
write ([conformance.md](conformance.md)).

## A first test

```ts
import { createTestPortal } from '@sduxio/testing';
import { afterEach, expect, it } from 'vitest';
import { start } from '../src/extension';

let portal: ReturnType<typeof createTestPortal>;
afterEach(() => portal.close());

it('lists the invoices and opens one', async () => {
  portal = createTestPortal({
    extension: { id: 'billing', start },
    methods: { 'portal.getUser': () => ({ name: 'Ada' }) },
  });

  await portal.goto('/billing');
  expect(portal.screen.get({ type: 'sdux.heading' }).props.text).toBe('Invoices');

  await portal.screen.get('Open INV-7').click();
  expect(portal.url).toBe('/billing/invoices/INV-7');
  expect(portal.outcome).toMatchObject({ title: 'Invoice INV-7' });
  expect(portal.violations).toEqual([]);
});
```

## Giving it your extension

Two ways, and you can mix them.

**As a function.** Write the extension so that everything hangs off one
function of the connection, and keep the entry file to one line:

```ts
// src/extension.ts
export function start(ext: SduxExtension) { ext.route('/', …); }

// src/main.ts — what the portal loads
connect().then(start);
```

Tests pass `start`. This is the form to prefer: a test can hand `start` its
own fakes for whatever the extension reaches outside itself.

**As the entry file itself.** Nothing to restructure:

```ts
createTestPortal({ extension: { id: 'billing', load: () => import('../src/main') } });
```

The file's own `connect()` is given the test portal's channel. Two things to
know: the file must call `connect()` while it loads, and a module loads once
per test file, so reset the module cache between tests
(`beforeEach(() => vi.resetModules())` in Vitest) to start each from scratch.

Either way the extension starts only when something needs it, as in a
portal: the first `goto` to one of its URLs, or `portal.load()`.

### Its manifest

`manifest` is what the portal would register for it, less where it runs
from: `mount`, `requires`, `permits`, `methods`, `tokens`.
Use the one your registry entry has. Grants in particular are only tested if
they are there.

```ts
createTestPortal({
  extension: {
    id: 'storage',
    start,
    manifest: {
      requires: { embed: ['access:/resources/:type/:id/assignments'] },
    },
  },
});
```

## Pages

`portal.goto(url)` does what the address bar does and resolves when the
owner has handled the route, to the same outcome a portal gets:

```ts
expect(await portal.goto('/storage/instances/nope')).toMatchObject({
  status: 'notFound',
  message: 'There is no storage account called “nope”.',
});
```

`portal.url`, `portal.history` and `portal.outcome` (title, breadcrumbs,
status, message) say where things stand. When the extension calls
`ext.navigate`, the test portal goes there, as `bindHistory` would. Links
out of the portal are recorded in `portal.external` and not followed.

To test [links to another extension](routing.md#links-to-other-extensions),
put a stand-in for it in `others` whose `start` names the route. `follow()` on
a link to one that is not there resolves to a `missing` target and goes
nowhere, since a portal draws such a link as text.

## What is on screen

`portal.screen` is what the page's owner drew on the first surface.
`portal.surface(name, extensionId?)` is any other. Each reads the tree as it
is at that moment.

| | |
| --- | --- |
| `get(query)` | The one node that matches. Throws if there is none, or more than one, and prints the tree. |
| `query(query)` | The same, or `undefined` when there is none. |
| `all(query)` | Every match. |
| `has(query)` | Whether anything matches. |
| `find(query)` | `get`, waiting for the node to appear. |
| `form(query?)` | A form, to fill in and submit. |
| `print()` | The tree as indented text. |
| `tree` | The tree itself. |

A query is text, or an object:

```ts
screen.get('Save');                                  // a node holding exactly this text, in any prop
screen.get(/^Saved \d+ times$/);                     // or matching this
screen.get({ id: 'instances' });
screen.get({ type: 'sdux.button', text: 'Delete' });
screen.all({ type: 'sdux.text', props: { variant: 'muted' } });
```

Text is looked for in a node's own props at any depth, so a cell of a
table's `rows` finds the table. Prefer ids for nodes a test depends on:
they are the extension's to choose and do not change with the wording.

A node gives its `type`, `id`, `props`, `owner` (the extension it belongs
to) and `within`, a screen of what is below it.

## Acting

```ts
await node.click();                       // fires onClick
await node.fire('onRowSelect', { row });  // any action prop, with the event a portal would send
await node.follow();                      // a link: goes where `href` leads
```

Each resolves when the extension's handler has returned and any navigation
it asked for has finished. `click` refuses a node whose `disabled` is true.
Something the extension does later, on a timer or when a request comes
back, is waited for:

```ts
await portal.screen.find('Ready');
await portal.waitFor(() => expect(rows()).toHaveLength(2));
```

## Forms

A form in a test behaves as it does in a portal: the portal holds the
values, checks them against the form's schema, and only then sends them.

```ts
const form = portal.screen.form();
expect(form.values()).toEqual({ tier: 'cool', publicAccess: false });

// Stopped by the schema: the extension never hears of it.
expect(await form.fill({ contact: 'not an address' }).submit()).toEqual({ sent: false, accepted: false });
expect(form.errors()).toHaveProperty('contact');

// Sent, and refused by a rule only the extension knows.
expect(await form.fill({ contact: 'a@b.example', publicAccess: true }).submit()).toMatchObject({ sent: true, accepted: false });
expect(form.error('minimumTls')).toBe('Public accounts need TLS 1.3');
```

`fields`, `isVisible(name)` and `isRequired(name)` cover conditional forms.
A button inside a form is clicked with the form's values in its event, as
in a portal.

## Overlays, notifications, methods

```ts
await portal.screen.get('Delete…').click();
const dialog = portal.overlay();                 // the one that is open
expect(dialog).toMatchObject({ kind: 'dialog', title: 'Delete?' });
await dialog.screen.get('Yes, delete').click();
dialog.dismiss();                                // the portal's own close button

expect(portal.notifications).toMatchObject([{ message: 'Deleted', level: 'success' }]);

expect(await portal.call('billing.total', { year: 2026 })).toEqual({ total: 1200 });  // as the portal
```

Portal methods the extension calls are given in `methods`, or added with
`portal.host.expose`. Tokens, metadata and everything else `createHost`
takes go in `host`.

## Asks

List what the portal answers in `asks`, and the test plays the user:

```ts
const portal = createTestPortal({ extension: { id: 'access', start }, asks: [lookupIdentities] });
await portal.goto('/access');

const clicked = portal.screen.get('Add people').click();   // not awaited yet: it ends when the ask does
const ask = await portal.waitFor(() => portal.ask());
expect(ask.params).toEqual({ multiple: true });
ask.answer([{ id: 'u1', displayName: 'Ada Lovelace' }]);   // or ask.dismiss()
await clicked;
```

`answer` throws if the value does not fit the contract. See [asks.md](asks.md).

## Other extensions

An extension that embeds or calls another needs that other to be there.
Give a stand-in in `others`, with the grants your real manifests have:

```ts
createTestPortal({
  extension: { id: 'storage', start, manifest: { requires: { embed: ['access:/for/:id'] } } },
  others: [{
    id: 'access',
    manifest: { permits: { embed: { '/for/:id': ['storage'] } } },
    start(ext) { ext.partial('/for/:id', ({ params }) => ui.text({ text: `Access to ${params.id}` })); },
  }],
});
```

Inside the slot, nodes belong to the extension that filled it, and say so:

```ts
const slot = portal.screen.get({ type: 'sdux.partial' });
expect((await slot.within.find('Access to media')).owner).toBe('access');
```

Leave the other one out to test what your extension does when it is not
installed.

To test a partial your extension **offers**, embed it as a consumer would:

```ts
const card = await portal.embed('/for/media', { as: 'storage' });
expect(card.tree?.props).toMatchObject({ status: 'ready' });
```

`as` is the embedding extension's id. The harness stands in for it, and the
embed succeeds only if your `permits` allows that id.

## What the host refused

`portal.violations` lists everything an extension sent that the host
rejected: an invalid tree, a prop of the wrong type, an embed nobody
permitted. A healthy extension causes none, so end tests with

```ts
afterEach(() => { expect(portal.violations).toEqual([]); portal.close(); });
```

and a mistake that a portal would have swallowed into a console warning
fails the build instead. A test that expects a refusal takes it out first:
`expect(portal.violations.splice(0)).toMatchObject([{ method: 'sdux.render' }])`.

`portal.host` is the real `SduxHost`, for anything this page does not cover.

## A worked example

[`examples/extension-storage/test/storage.test.ts`](../examples/extension-storage/test/storage.test.ts)
tests the storage example from its entry file: its list and pages, its
form, the pages it cannot show, and its access page both with and without
the extension it embeds.
