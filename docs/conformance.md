# Checking a renderer

A component definition is a contract between extensions and a portal. The
host enforces the half an extension is responsible for: a tree that breaks a
definition is refused. The other half is the portal's renderer: showing what
was sent, and sending back the events the definition promises. Nothing can
enforce that at run time, because the renderer is the portal's own code.

So it is checked in tests. The conformance harness runs a real host with
in-process extensions, has your renderer draw what they send, operates the
result as a user would and looks at what comes back.

```ts
import { standardDefinitions } from '@sduxio/components';
import { standardConformance } from '@sduxio/components/conformance';
import { conformance, type RendererAdapter } from '@sduxio/core/testing';
import { it } from 'vitest';

const adapter: RendererAdapter = {
  mount(host, extensionId) {
    const container = document.body.appendChild(document.createElement('div'));
    const stop = myPortal.drawSurface(host, extensionId, container);
    return { container, unmount: () => (stop(), container.remove()) };
  },
};

for (const check of conformance(adapter, standardConformance, { components: standardDefinitions })) {
  it(check.name, check.run);
}
```

It needs a DOM (a browser, jsdom or happy-dom) and no particular test runner:
each check is a name and a function that rejects with a message saying what
the renderer did wrong.

## The adapter

| Member | What it does |
| --- | --- |
| `mount(host, extensionId)` | Draw that extension's `main` surface into the document and keep it up to date, as the portal does. Return the container and a way to remove it |
| `settle()` | Optional. Resolve once the renderer has drawn everything it was told. Default: a short wait |
| `driver` | Optional. Replacements for how the harness finds and operates what was drawn |

With `@sduxio/react` the whole adapter is a `createRoot` and a
`<SduxSurface>`; see
[`packages/react/test/conformance.test.tsx`](../packages/react/test/conformance.test.tsx).
For a hand-written renderer see
[`examples/portal-vanilla/test/conformance.test.ts`](../examples/portal-vanilla/test/conformance.test.ts).

## The driver

The cases never look at tag names or class names. They go through a driver,
whose defaults expect native HTML controls or the matching ARIA roles:

| Method | Default |
| --- | --- |
| `find(container, id)` | `[data-sdux-id="…"]` |
| `visible(element)` | Drawn, and nothing around it has `hidden` |
| `enabled(element)` | Not `disabled`, and nothing around it is `inert` |
| `value(element)` | The `value` of the `input`, `textarea` or `select` inside; `checked` for a checkbox |
| `click(element)` | Clicks the `button`, `a` or `[role=button]` |
| `fill(element, text)` | Sets the `input` or `textarea`, fires `input` and `change`, and moves focus away |
| `choose(element, value)` | Sets the `select` and fires `change` |
| `toggle(element)` | Clicks the checkbox, `[role=checkbox]` or `[role=switch]` |
| `submit(element)` | Clicks the form's submit button |
| `selectTab(element, label)` | Clicks the `[role=tab]` with that label |
| `selectRow(element, index)` | Clicks that `tr` or `[role=row]`, not counting the header |

A design system that draws a select as a listbox, or a table as a grid of
`div`s, overrides the methods that differ and keeps the rest:

```ts
const adapter: RendererAdapter = {
  mount,
  driver: {
    async choose(element, value) {
      element.querySelector<HTMLElement>('[role="combobox"]')!.click();
      document.querySelector<HTMLElement>(`[role="option"][data-value="${value}"]`)!.click();
    },
  },
};
```

## What the standard cases cover

`standardConformance` from `@sduxio/components/conformance` has a case for each
of these. None of them says anything about looks.

- Every component shows the text it was given, and shows it as text: markup
  written by an extension never becomes elements.
- A surface follows updates, new renders and being cleared; a component the
  portal does not offer leaves the rest of the page standing.
- Each event arrives with the payload its definition gives: a click, a tab
  chosen, a row chosen, a field changed. A disabled button or tab stays quiet.
- Tabs show the active tab only and wait for the extension before switching.
- A form submits what is on screen, checks its schema first, shows errors the
  extension returns, keeps what was typed across renders, and hands its
  values to buttons and links inside it. `visibleWhen` and `enabledWhen` work.
- A partial shows the other extension's content, sends its actions to that
  extension, keeps its fields out of a form around it, and does not take the
  page down when it has nothing to show.

On top of the checks a case makes itself, the harness checks **every event an
action receives** against the event schema of the component that carried it.
A renderer that sends `{ value: true }` where the definition says
`{ checked: boolean }` fails whichever case touched it.

To leave a case out, for a component your portal does not offer, name it:
`conformance(adapter, cases, { components, skip: ['sdux.table reports the row chosen'] })`.

### Optional controls

A portal that offers [`optional.identityInput`](components.md#controls-a-portal-may-leave-out)
adds its cases. They need to know two users in the directory the test uses:

```ts
import { identityInputConformance, standardConformance } from '@sduxio/components/conformance';

const identities = identityInputConformance({
  identities: [
    { id: 'u-1', displayName: 'Ada Lovelace', kind: 'user' },
    { id: 'u-2', displayName: 'Grace Hopper', kind: 'user' },
  ],
});
conformance(adapter, [...standardConformance, ...identities], { components: [...standardDefinitions, optional.identityInput] });
```

By default somebody is chosen by typing their name into the `input` and
clicking the `[role="option"]` that appears, and taken out with the `button`
labelled with their name. Pass `pick` and `remove` if yours works otherwise.

## Cases for your own components

A portal that defines components of its own writes cases for them the same
way, and publishes them next to the definitions so that every portal offering
that vocabulary can run them:

```ts
import type { ConformanceCase } from '@sduxio/core/testing';

export const chartConformance: ConformanceCase[] = [
  {
    name: 'acme.chart reports the point chosen',
    async run(t) {
      await t.render(chart({ id: 'sales', points: [3, 5, 8], onSelect: t.action('chosen') }));
      t.node('sales').querySelectorAll<HTMLElement>('[data-point]')[1]!.click();
      const event = await t.fired('chosen');
      t.check(JSON.stringify(event) === '{"index":1}', `expected {"index":1}, got ${JSON.stringify(event)}`);
    },
  },
];

conformance(adapter, [...standardConformance, ...chartConformance], { components: [...standardDefinitions, chart] });
```

A case is given:

| Member | Use |
| --- | --- |
| `render(tree)`, `update(id, props)` | Send something from the page's extension and wait for it to be drawn |
| `action(name, { owner?, result? })` | An action to put in a tree. Its events are recorded under `name` |
| `fired(name, count?)`, `events(name)` | Wait for an event and get it; or look at what has arrived |
| `node(id)`, `text(id?)`, `visible(id)` | What was drawn |
| `driver` | Operate it |
| `partial(route, tree)` | Have the second extension, `other`, serve a partial |
| `check(condition, message)`, `eventually(test, message)`, `settle()` | Assert, wait for, or let things come to rest |
| `host`, `page`, `other`, `container` | The real objects, for anything else |

## What it does not cover

Looks, layout, accessibility beyond the roles the default driver relies on,
and the portal's own chrome: navigation, overlays' frames, toasts. Those stay
with the portal's own tests.
