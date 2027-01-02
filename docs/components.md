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
time. The TypeScript type authors see is read from the same schemas, so the
two cannot drift apart.

```ts
import { defineComponent, type PropsOf } from '@sduxio/core';

export const chart = defineComponent({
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

type ChartProps = PropsOf<typeof chart>;
// { points: number[]; kind?: 'line' | 'bar'; onSelect?: SduxAction }
```

| Field | Meaning |
| --- | --- |
| `type` | Namespaced name. `sdux.*` is the standard vocabulary; use your own namespace for yours |
| `version` | A whole number, default 1. See [Versions](#versions) |
| `props` | JSON Schema for the props, leaving out the actions |
| `events` | The props that are actions, each with a schema for the payload the portal sends when it fires |
| `channels` | The props that are channels, each with the protocol the component speaks. See [channels.md](channels.md) |
| `children` | `any` (the default), `none`, or a list of allowed child types |
| `field` | For a form input: which prop holds its value. See [Form fields](#form-fields) |

### The props type

`PropsOf<typeof definition>` is worked out from the definition:

- The `props` schema gives the data props. The keywords that shape a value
  are read: `type`, `properties` and `required`, `items`, `enum`, `const`,
  `anyOf` and `oneOf`. Keywords that only narrow a value, such as `minLength`
  or `format`, are checked at run time and leave the type alone.
- Each entry in `events` is an `SduxAction` prop and each entry in `channels`
  an `SduxChannel` prop. They are optional unless the props schema lists
  them in `required`, which the host then enforces too.
- An object with no `properties` is a record of JSON values; a `$ref`, or
  anything else whose shape cannot be read, is `Json`.

Write the definition inline, or build it from pieces declared `as const`, so
that TypeScript sees the literal schema. A schema typed as plain
`JsonSchema` has lost its shape and gives `JsonObject` props.

Where the schema cannot say what you mean, state the type yourself and the
schema is checked only at run time, as before:
`defineComponent<{ points: number[] }>({ … })`. `FromSchema<S>` is exported
for the same reading of any other schema, an event payload for instance.


The schemas are read by the same interpreter as form schemas: no code is
generated and nothing is fetched.

## Where the standard vocabulary lives

The standard vocabulary is not part of the core. It is a separate package,
`@sduxio/components`, made with the same `defineComponent` and `builder` a
portal uses for its own types, and with no access to anything else. If it can
be written that way, so can yours. Read it in
[`packages/components/src/definitions.ts`](../packages/components/src/definitions.ts).

Besides the usual controls it has `sdux.page`: a titled page with an optional
side menu of links, for a thing with several pages (see
[routing.md](routing.md#a-page-with-a-side-menu)), and `sdux.status`, which
stands in for content that is empty, missing, not allowed or failed (see
[routing.md](routing.md#when-there-is-no-page-to-show)).

It gives you `standardDefinitions` (or one by one, `standard.button`) for a
portal, and the `ui` builders for extensions.

### Controls a portal may leave out

Some controls are worth a standard contract, but need something only the
portal has. They are in `optional` and not in `standardDefinitions`, so a
portal never offers one it cannot draw. There is one so far:

| | |
| --- | --- |
| `optional.identityInput` | `sdux.identity-input`, built with `ui.identityInput`: a field for people, groups and services, found in the portal's own directory |

A portal that wants it adds the definition and draws it:

```ts
import { optional, standardDefinitions } from '@sduxio/components';

createHost({ surfaces: ['main'], components: [...standardDefinitions, optional.identityInput] });
```

and an extension asks `ext.supports('sdux.identity-input')` before using it.
See [forms.md](forms.md#people-and-groups).

Two types are defined in `@sduxio/core` instead, because the host itself gives
them meaning: `sdux.form` (the portal owns the values and validates them) and
`sdux.partial` (the host fills it with another extension's tree).
`@sduxio/components` re-exports both, so one list and one `ui` cover everything.
A portal that builds its whole vocabulary itself can start from
`coreDefinitions`.

## In a portal

Give the host the definitions of everything you can draw:

```ts
import { standardDefinitions } from '@sduxio/components';
import { createHost } from '@sduxio/core/host';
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

Then implement each type once, in your renderer. With `@sduxio/react` that is
an entry in the `components` map; see [react.md](react.md).

The host checks what extensions send. Whether your renderer keeps its side
of each contract is checked in your tests, with the conformance cases
published alongside the definitions; see [conformance.md](conformance.md).

## In an extension

```ts
import { builder } from '@sduxio/core/extension';
import { chart } from '@acme/sdux-components';

const salesChart = builder(chart); // typed from the definition

if (ext.supports(chart.type)) {
  await ext.render('main', salesChart({ id: 'sales', points: [3, 5, 4], onSelect: ext.action(showMonth) }));
}
```

The standard components have builders ready-made: `ui` in
`@sduxio/components`. `h(type, props)` builds a node of any type without
checking.

An extension that may run in more than one portal should ask
`ext.supports(type)` before using a type outside the standard set, and have
something else to show when the answer is no.

## Form fields

Inside an `sdux.form`, any node with a `name` prop is a field, whatever its
type, so an input of your own takes part in forms with no extra work: its
value is collected, validated against the form's schema and submitted.

By default a field's starting value is its `value` prop, and it is unset when
there is none. A component that holds its value differently says so:

```ts
export const toggle = defineComponent({
  type: 'acme.toggle',
  props: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, on: { type: 'boolean' } } },
  field: { value: 'on', default: false }, // read `on`; off is `false`, not unset
});
```

The standard checkbox is declared exactly this way. A renderer hands the
host's definitions to the form controller so it can apply them:
`new FormController(node, { components: host.components })`. `@sduxio/react`
does this for you.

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
UI framework. `@sduxio/components` is one such package, and the examples have
another in miniature:
[`examples/portal-shared/components.ts`](../examples/portal-shared/components.ts)
defines `acme.badge`, both example portals draw it their own way, and the
hello extension imports the definition to build it.

## Other messages

Components are one of two ways a portal extends what extensions can do. The
other is methods: `host.expose('portal.getUser', …)` adds a call any
extension can make, and extensions can offer methods to each other under
grants (see [partials.md](partials.md)). Those are namespaced in the same way
(`sdux.*` is reserved) and take contracts of their own, declared with
`defineMethod`: see [methods.md](methods.md).
