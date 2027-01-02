# Asking the portal

Some things only the portal should handle, and only the user can answer:
which people, which file, which project. An extension **asks** for one and
waits. The portal shows an interface of its own, and the extension gets back
what the user chose and nothing else. It never sees what was searched or
offered, and needs no access to where the choices came from.

To show a dialog of the extension's own, use [`ext.open`](overlays.md).

## The contract

Whoever asks and whoever answers share a definition:

```ts
import { defineAsk } from '@sduxio/core';

export const lookupIdentities = defineAsk({
  name: 'lookupIdentities',
  params: {
    type: 'object',
    additionalProperties: false,
    properties: {
      multiple: { type: 'boolean' },
      reason: { type: 'string', maxLength: 200 },
    },
  },
  result: {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'displayName'],
      properties: { id: { type: 'string' }, displayName: { type: 'string' } },
    },
  },
});
```

- `params` and `result` are JSON Schema, as in a [method contract](methods.md),
  and the types on both sides are read from them. Leave out `params` and the
  ask takes none. `result` is required.
- **Say `additionalProperties: false` in `result`.** Without it, a field the
  portal returns by mistake, such as an email address, reaches the extension.
- `version` works as it does for methods.
- sdux defines no asks itself. Each portal decides what it answers and
  publishes the definitions to the authors of its extensions.

## In an extension

```ts
const { dismissed, value } = await ext.portal.ask(lookupIdentities, {
  multiple: true,
  reason: 'Choose who can read this account',
});
if (dismissed) return;
await addReaders(value); // { id: string; displayName: string }[]
```

- **There is no timeout.** An action handler may await an ask: the host stops
  timing what the extension was already handling until the ask is over.
- **`dismissed` means no answer**, never consent. Confirming an empty
  selection is an answer: `{ dismissed: false, value: [] }`.
- `await ext.portal.supports.ask(lookupIdentities)` says whether this portal
  answers it now, at the definition's version or later. It is false in a
  portal too old to be asked anything.
- The promise rejects if the portal does not answer this, if the params break
  the contract, or if a rule below is broken.

An answer passes through the extension on its way to any backend, so it
proves nothing there. The backend must still check that the thing exists and
that the user may do what they ask with it.

## In the portal

```ts
host.answer(lookupIdentities, (params, { askedBy, signal }) =>
  openIdentityPicker({ ...params, askedBy: nameOf(askedBy), signal }),
);
```

- Return what the user chose, or `undefined` if they chose nothing. It may be
  a promise, settled whenever they are done.
- **Close your picker when `signal` aborts**: the answer is no longer wanted.
  Whatever the handler returns after that is ignored.
- Show who is asking, by the name in your own manifest data. Anything in
  `params` is the extension's text: show it as text, and not as the portal's
  own words.
- Every extension on screen may ask. To refuse one, throw an
  `RpcError(ErrorCode.Forbidden, …)`. Any other error is logged, and the
  extension is told only that something went wrong.
- In React, `createAnswers()` from `@sduxio/react` turns a component into a
  handler and does the closing for you. See [react.md](react.md#pickers).
- `host.asks()` lists what is open. The `ask` and `askClosed` events say when
  one starts and ends, and not what was answered.

The example portals answer `lookupIdentities` for the same extension, one with
[a dialog in React](../examples/portal-react/src/identities.tsx) and one with
[an aside in plain DOM](../examples/portal-vanilla/src/identities.ts). The
contract is [theirs](../examples/portal-shared/asks.ts), to copy and change.

While writing an extension, `sdux-dev` can stand in for a portal's picker: see
[preview.md](preview.md#pickers).

## Rules the host enforces

| Situation | What happens |
| --- | --- |
| The user goes to another page, including one of the same extension | The ask is dismissed and `signal` aborts |
| The extension stops | `signal` aborts |
| The card or dialog it was asked from leaves the page, and the extension is no longer on screen | The ask is dismissed and `signal` aborts |
| An extension that is not on screen asks | Refused |
| An extension asks while its last ask is open | Refused. Across the portal, at most three may be open |
| The params break the contract | Refused, and the handler does not run |
| The answer breaks the contract | The extension gets `InvalidResult` with no detail; the detail goes to the portal's console |

As for overlays, without routing (`host.navigate` was never called) the host
cannot tell who is on screen and allows everyone.

## In a form

When the choice is one of a form's fields, a component of the portal's own is
usually better: the user picks in place, and the value arrives with the others
on submit. See [components.md](components.md). Asking suits a button, such as
"Add people".
