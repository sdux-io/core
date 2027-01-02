# Method contracts

Besides rendering, an extension can call methods: ones the portal offers
(`host.expose`) and ones another extension offers (`ext.expose`, under
[grants](partials.md)). The portal can call an extension's methods too
(`host.call`).

A method contract says what one of those calls may carry and what comes
back. With one, the host checks both directions, so neither side has to
defend itself against the other's data.

## Defining one

```ts
import { defineMethod } from '@sduxio/core';

export const total = defineMethod({
  name: 'billing.total',
  params: { type: 'object', required: ['year'], properties: { year: { type: 'integer' } } },
  result: { type: 'object', required: ['total'], properties: { total: { type: 'number' } } },
});
```

- `name` is the full method name: `<extension id>.<method>` for an
  extension's method, any other namespace for a portal's.
- `params` and `result` are JSON Schema, the same dialect as component props.
  The types authors see are read from them, as for
  [component props](components.md#the-props-type): here
  `{ year: number }` and `{ total: number }`. To state them yourself, give
  type arguments: `defineMethod<Params, Result>({ … })`.
- Leave out `params` and the method takes none: a call that sends any is
  refused. Leave out `result` and it returns nothing: whatever the provider
  returns is dropped, and the caller gets `null`.
- `version` works as it does for components: a positive whole number,
  default 1, raised when you add something callers may want to test for.

A definition is plain data. Publish it in a package the provider, its callers
and the portal all import.

## A portal's methods

```ts
host.expose(getUser, (_params, { extensionId }) => currentUserFor(extensionId));
```

The host checks the params before the handler runs and the handler's result
before it is sent. `host.expose('portal.getUser', handler)`, with a name
instead of a definition, still works and is not checked.

## An extension's methods

The contract goes in the provider's manifest, next to who may call it:

```ts
host.register({
  id: 'billing',
  script: 'https://billing.example.com/extension.js',
  methods: [total],
  permits: { call: { total: ['reports'] } },
});
host.register({ id: 'reports', script: '…', requires: { call: ['billing.total'] } });
```

```ts
// billing
ext.expose(total, ({ year }) => ({ total: sumFor(year) }));

// reports
const { total: amount } = await ext.call(total, { year: 2026 });
```

The manifest is where it belongs because the portal chose it: the contract
holds whatever code the extension later serves. The definition passed to
`ext.expose` and `ext.call` only supplies the types.

What the host does with a call to a method that has a contract:

1. Checks the grant, as before.
2. Checks the params. If they break the contract the caller gets
   `InvalidParams`, naming the first problem, and the provider is never
   started or told.
3. Forwards the call, then checks the result. If it breaks the contract the
   caller gets `InvalidResult` with no detail, so nothing from a misbehaving
   provider reaches it. The detail goes to the portal's console.

`host.call(total, { year: 2026 })`, the portal calling the extension, is
checked the same way. A method with no contract is passed through unchecked,
as before.

Contracts do not cover actions. An action's handler receives what the portal
passes to `host.invoke`, and that is described by the component's `events`.

A method is answered by code, within the usual timeout. For something the user
has to answer, define an [ask](asks.md) instead.

## Who is blamed

The host's `violation` event names the side that broke the contract: the
caller for bad params, the provider for a bad result. A portal handler that
breaks its own contract is logged and reported to nobody.

## Finding out what can be called

At handshake the host tells each extension what it could call at that
moment: the portal's methods, and other extensions' methods that the
manifests allow, each with its contract version.

```ts
if (ext.canCall(total)) { … }          // offered, at the definition's version or later
if (ext.canCall('portal.getUser')) { … }
```

The list is a snapshot. An extension registered later, or a method the portal
exposes later, is callable but not listed. To ask about another extension as
things stand now:

```ts
const billing = ext.extension('billing');
await billing.supports.method('total');   // by name, at any version
await billing.supports.method(total);     // by definition, at its version or later
billing.onChange(async () => { … });      // it came, went or was replaced: ask again
```

The answer is `true` when both manifests allow the call. It starts nothing,
so it says nothing about whether billing has registered a handler.
