# Components and their contracts

An extension describes UI as a tree of nodes, each with a `type`. What a type
means is a **contract** between extensions and portals, and SDUX keeps the
contract apart from the component that draws it.

| The contract says | The portal decides |
| --- | --- |
| The props: their names, types and which are required | Markup, styling, layout, animation |
| Which props are actions, and the payload each sends back | Which component of its design system draws it |
| Which children are allowed | How it is made accessible |
| What the data means (a hidden form field is still submitted; tabs change only when the extension says) | How an interaction feels |

A button's contract is "a `label`, optionally `variant`, `disabled` and an
`onClick` that sends nothing, or the form's values inside a form". Whether
it is a Material button or a link-styled span is not the extension's concern
and it cannot find out.

## Definitions

A contract is written down as a **definition**: plain data, checked at run
time, with a TypeScript type for authors.

```ts
import { defineComponent, type SduxAction } from '@sdux/core';

export const chart = defineComponent<{ points: number[]; kind?: 'line' | 'bar'; onSelect?: SduxAction }>({
  type: 'acme.chart',
  version: 1,
  description: 'A small chart of one series.',
  props: {
    type: 'object',
    required: ['points'],
    properties: { points: { type: 'array', items: { type: 'number' } }, kind: { enum: ['line', 'bar'] } },
  },
  events: { onSelect: { type: 'object', required: ['index'], properties: { index: { type: 'number' } } } },
  children: 'none',
});
```

| Field | Meaning |
| --- | --- |
| `type` | Namespaced name. `sdux.*` is the standard vocabulary; use your own namespace for yours |
| `version` | A whole number, default 1. See [Versions](#versions) |
| `props` | JSON Schema for the props, leaving out the actions |
| `events` | The props that are actions, each with a schema for the payload the portal sends when it fires |
| `children` | `any` (the default), `none`, or a list of allowed child types |

The schemas are read by the same interpreter as form schemas: no code is
generated and nothing is fetched.

The standard vocabulary is nothing special. It is a set of definitions that
ships in the box, as `standardDefinitions` (or one by one, as
`standard.button`), and you can read them in
[`schema/standard.ts`](../packages/core/src/schema/standard.ts).

## In a portal

Give the host the definitions of everything you can draw:

```ts
import { standardDefinitions } from '@sdux/core';
import { createHost } from '@sdux/core/host';
import { chart } from '@acme/sdux-components';

const host = createHost({ surfaces: ['main'], components: [...standardDefinitions, chart] });
```

From then on the host checks every node of those types before you see it, on
`render` and on `update`:

- props match the schema,
- event props are actions,
- children are of an allowed type.

A tree that breaks a contract is refused, and the extension gets an error
that names the problem, such as `sdux.button: prop "label" is required
(at $.children[2])`. What was on screen stays. Your components can rely on
the shape of what they are given.

Things that are deliberately loose:

- **Props a definition does not mention are allowed** and ignored, so a
  contract can gain props without breaking extensions written for a newer
  version of it.
- **A type with no definition is passed through** unchecked, for your
  renderer to draw or to show as unsupported.
- **A type given only by name** (`components: ['acme.legacy']`) is advertised
  to extensions and passed through unchecked.

`createHost({ invalidComponents: 'warn' })` draws a broken node anyway and
reports it through the `violation` event. That can help while adopting
definitions in a portal that already has extensions.

Then implement each type once, in your renderer. With `@sdux/react` that is
an entry in the `components` map; see [react.md](react.md).

## In an extension

```ts
import { builder } from '@sdux/core/extension';
import { chart } from '@acme/sdux-components';

const salesChart = builder(chart); // typed from the definition

if (ext.supports(chart.type)) {
  await ext.render('main', salesChart({ id: 'sales', points: [3, 5, 4], onSelect: ext.action(showMonth) }));
}
```

The standard components already have builders in `ui`. `h(type, props)`
builds a node of any type without checking.

An extension that may run in more than one portal should ask
`ext.supports(type)` before using a type outside the standard set, and have
something else to show when the answer is no.

## Versions

`ext.supports('acme.chart', 2)` asks for at least version 2 of the contract.
A portal offering version N is taken to offer everything in earlier versions
too, so:

- **Adding** an optional prop, an event, or a value to an enum: raise the
  version if extensions will want to test for it. Older extensions keep
  working.
- **Removing or changing the meaning of** something: do not. Define a new
  type (`acme.chart2`) and offer both while extensions move.

The handshake carries `components` (the types) and `componentVersions` (the
version of each type that has a definition).

## Sharing definitions

Because a definition is data with a type attached, the natural home for a
portal's own components is a small package that the portal and its extension
authors both depend on. It holds no rendering code and no dependency on any
UI framework. The examples do this in miniature:
[`examples/portal-shared/components.ts`](../examples/portal-shared/components.ts)
defines `acme.badge`, both example portals draw it their own way, and the
hello extension imports the definition to build it.

## Other messages

Components are one of two ways a portal extends what extensions can do. The
other is methods: `host.expose('portal.getUser', …)` adds a call any
extension can make, and extensions can offer methods to each other under
grants (see [partials.md](partials.md)). Those are namespaced in the same way
(`sdux.*` is reserved) but do not yet have declared contracts like the ones
above.
