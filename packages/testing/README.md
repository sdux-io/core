# @sduxio/testing

Test an [SDUX](https://github.com/sdux-io/core) extension against a real
host, in the test process. No browser, no portal: the tests are ordinary
unit tests and run in the extension's own CI.

```sh
npm install --save-dev @sduxio/testing
```

```ts
import { createTestPortal } from '@sduxio/testing';
import { start } from '../src/extension';

const portal = createTestPortal({ extension: { id: 'billing', start } });

await portal.goto('/billing');
await portal.screen.get('Open INV-7').click();
expect(portal.url).toBe('/billing/invoices/INV-7');

const form = portal.screen.form();
expect(await form.fill({ amount: 120 }).submit()).toMatchObject({ accepted: true });

expect(portal.violations).toEqual([]);   // nothing the host had to refuse
portal.close();
```

Everything the extension sends is validated as a portal validates it, and
its routes, actions, forms, partials, overlays, grants and method contracts
behave as they do in a browser. What a test sees is the tree the extension
asked for, not pixels.

An extension can be given as a `start(ext)` function or as its unmodified
entry file (`load: () => import('../src/main')`).

Full guide: [docs/testing.md](https://github.com/sdux-io/core/blob/main/docs/testing.md).
