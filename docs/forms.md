# Forms

A form is described by the extension and run by the portal. The portal holds
the values while the user edits, checks them against a schema the extension
supplied, shows and hides conditional parts, and only then asks the extension
to handle the submission.

## Validation rules cross the boundary as JSON Schema

Zod and Valibot schemas are code, and only data can cross. So the wire format
is JSON Schema, and each side uses whatever it likes:

| Side | What it does |
| --- | --- |
| Extension | Writes a schema in Zod, Valibot, anything else, or by hand, and sends its JSON Schema export |
| Core | Evaluates a defined subset with a small interpreter (`compileSchema`); no code generation, safe on untrusted input |
| Portal | Uses `FormController`, or passes the compiled schema (a Standard Schema) to its own form library |

```ts
import { asJsonSchema, issuesToFieldErrors } from '@sduxio/core';
import { z } from 'zod';

const Settings = z.object({ name: z.string().min(2), email: z.email() });

ui.form({ id: 'settings', schema: asJsonSchema(z.toJSONSchema(Settings)), onSubmit: ext.action(submit) }, [
  ui.textInput({ name: 'name', label: 'Name' }),
  ui.textInput({ name: 'email', label: 'Email', kind: 'email' }),
]);
```

### Supported keywords

`type`, `enum`, `const`, `minLength`, `maxLength`, `pattern`, `format`,
`minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `multipleOf`,
`required`, `properties`, `additionalProperties`, `dependentRequired`,
`items`, `minItems`, `maxItems`, `uniqueItems`, `allOf`, `anyOf`, `oneOf`,
`not`, `if`/`then`/`else`, `$ref` to a local `$defs` entry, and `errorMessage`.

Anything else is ignored: the portal then checks less, and the extension's own
validation on submit catches the rest. Built-in formats are `email`, `uri`,
`url`, `uuid`, `date`, `time` and `date-time`. A portal can add its own
(`CompileOptions.formats`) and advertise the names at handshake (`HostOptions.formats`);
unknown formats pass.

### Messages

The portal owns the default messages and can localise them with
`CompileOptions.localize`. An extension can override per schema:

```json
{ "type": "string", "minLength": 3, "errorMessage": { "minLength": "Too short for a name" } }
```

`errorMessage` may also be a single string used for every keyword on that schema.

## Two tiers

1. **In the portal, declarative.** Instant, no round trip. Errors appear once
   a field has been touched or a submit attempted.
2. **In the extension, authoritative.** On submit the extension validates
   again with its real schema and anything only it can know.

Exporting to JSON Schema is lossy (refinements, transforms and async checks
do not export), so tier 2 is not optional. The `onSubmit` handler returns a
`FormSubmitResult`:

```ts
const submit = async ({ values }, _params, context) => {
  const parsed = Settings.safeParse(values);
  if (!parsed.success) return { errors: issuesToFieldErrors(parsed.error.issues) };
  if (await nameTaken(parsed.data.name)) return { errors: { name: 'That name is taken' } };
  return { ok: true };   // or return nothing
};
```

`errors` is keyed by field name; `formError` is for anything that belongs to
no field. An error for a field that is not on screen is shown at form level
rather than dropped. A server error on a field clears when the user edits it.

## Other actions in a form

A button or link inside a form receives the form's current values as its
event, so it can act on them without submitting: "Test connection", "Save
draft", "Check availability".

```ts
const checkName = async ({ values }: { values: { name?: string } }) => {
  const taken = values.name !== undefined && (await nameTaken(values.name));
  await ext.update('main', 'name-hint', { text: taken ? 'Taken' : 'Available' });
};

ui.form({ id: 'settings', schema, onSubmit: ext.action(submit) }, [
  ui.textInput({ name: 'name', label: 'Name' }),
  ui.button({ label: 'Check name', onClick: ext.action(checkName) }),
]);
```

- The values have the same shape as on submit, but **nothing has been
  validated**: required fields may be missing and others may be invalid.
- The form is not marked as submitting and what the handler returns is not
  applied to it. To show a result, update a node.
- Outside a form the event is `null`, as before.

A portal gets the payload from `FormController.actionEvent()`.

## Fields and values

- A field is any node inside an `sdux.form` with a string `name` prop, so
  portal-specific inputs take part automatically.
- Dotted names nest: `address.city` submits as `{ address: { city } }`.
- A field's `value` prop is its **initial** value. Re-rendering the form does
  not overwrite what the user typed. If the extension changes the `value`
  prop, that is a push and replaces the user's input. State is kept per form
  `id`; give forms an id.
- Empty text fields are left out of the values, so `required` means "filled in".
- `sdux.number-input` produces numbers, so `type: "number"` needs no parsing.
- Data the extension wants back with the submission, but which is not user
  input, goes in a node's `context` rather than in a field. It arrives as the
  handler's third argument and stays out of `values` and the schema.

## Conditional elements

Any node inside a form may carry `visibleWhen` and `enabledWhen`. Each is a
JSON Schema tested against the form's current values:

```ts
const isTeam = { properties: { plan: { const: 'team' } }, required: ['plan'] };

ui.card({ title: 'Team options', visibleWhen: isTeam }, [
  ui.numberInput({ name: 'seats', label: 'Seats' }),
]);
```

- The portal evaluates conditions locally on every change.
- **A hidden field keeps its value and is submitted.** Its declarative errors
  do not block the submit, because the user could not fix them, so the
  extension must be ready for stale or invalid values in fields it hid.
- Conditional *rules* belong in the schema, not the condition:
  `{ "if": isTeam, "then": { "required": ["seats"] } }`.
- For anything a schema predicate cannot express, give the field an
  `onChange` action and re-render. That round trip is a local message, not a
  network call.

## Building a portal form component

`FormController` (from `@sduxio/core/host`) implements all of the rules above
without any UI. A form component needs to:

1. Keep one controller per form id, made with
   `new FormController(node, { components: host.components })` so each kind
   of field's value is read as its definition says; call `sync(node)` on
   every re-render.
2. Bind inputs with `getValue` / `setValue` / `touch`.
3. On each change (`subscribe`), apply `isVisible(node)`, `isEnabled(node)`,
   `errorFor(name)`, `isRequired(name)`, `formError` and `pending`.
4. On submit: `beginSubmit()`; if it returns a payload, `host.invoke` the
   `onSubmit` action with it, then `endSubmit(result)` or `failSubmit(message)`.

`examples/portal-vanilla/src/renderer.ts` does exactly this in plain DOM.
