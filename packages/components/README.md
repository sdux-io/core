# @sduxio/components

The standard [SDUX](https://github.com/sdux-io/core) component vocabulary:
what an extension can ask a portal to draw. It contains contracts, not
components. How each one looks is the portal's business.

```sh
npm install @sduxio/core @sduxio/components
```

**In an extension**, `ui` builds nodes with typed props:

```ts
import { ui } from '@sduxio/components';

await ext.render('main', ui.stack({ gap: 'md' }, [
  ui.heading({ text: 'Invoices' }),
  ui.button({ label: 'New invoice', onClick: ext.action(create) }),
]));
```

**In a portal**, `standardDefinitions` tells the host what to check:

```ts
import { standardDefinitions } from '@sduxio/components';

const host = createHost({ surfaces: ['main'], components: standardDefinitions });
```

| Export | What it is |
| --- | --- |
| `standardDefinitions` | All 17 definitions, for `createHost` |
| `standard` | The same, one by one: `standard.button`, `standard.table`... |
| `optional` | Controls a portal may leave out, to add one by one: `optional.identityInput` |
| `ui` | A typed builder for each |
| `StandardComponents` | The props of each type |
| `standardConformance` | From `@sduxio/components/conformance`: test cases a renderer of this vocabulary must pass |

## Checking a renderer

A definition says what a portal sends back as well as what it accepts. To
check that your renderer does, run the published cases with the harness in
`@sduxio/core/testing`, in any test runner with a DOM:

```ts
import { standardDefinitions } from '@sduxio/components';
import { standardConformance } from '@sduxio/components/conformance';
import { conformance } from '@sduxio/core/testing';

for (const check of conformance(adapter, standardConformance, { components: standardDefinitions })) {
  it(check.name, check.run);
}
```

See [docs/conformance.md](https://github.com/sdux-io/core/blob/main/docs/conformance.md)
for the adapter.

## A model for your own

Everything here is made with `defineComponent` and `builder` from
`@sduxio/core`, the same calls a portal uses for components of its own. Nothing
in this package is privileged, so it is also a worked example of a
definitions package: see
[docs/components.md](https://github.com/sdux-io/core/blob/main/docs/components.md).

`sdux.form` and `sdux.partial` are defined in `@sduxio/core`, because the host
gives them their meaning, and are re-exported here so one `ui` and one list
cover the whole vocabulary.

## Licence

[MIT](LICENSE)
