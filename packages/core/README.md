# @sduxio/core

The core of [SDUX](https://github.com/sdux-io/core) (Server Driven UX): a
portal draws UI that independently hosted, sandboxed extensions describe as
data. This package is the protocol, the host a portal runs and the SDK an
extension uses.

```sh
npm install @sduxio/core @sduxio/components
```

**In an extension**:

```ts
import { ui } from '@sduxio/components';
import { connect } from '@sduxio/core/extension';

const ext = await connect();
ext.route('/', () => void ext.render('main', ui.heading({ text: 'Invoices' })));
```

**In a portal**:

```ts
import { standardDefinitions } from '@sduxio/components';
import { bindHistory, createHost } from '@sduxio/core/host';

const host = createHost({ surfaces: ['main'], components: standardDefinitions });
host.register({ id: 'billing', script: 'https://cdn.example.com/billing/extension.js' });
host.on('render', ({ extensionId, surface, tree }) => { /* draw `tree` */ });
bindHistory(host);
```

| Import | Contents |
| --- | --- |
| `@sduxio/core` | Protocol types, tree schema and validation, `defineComponent`, `defineMethod`, `defineAsk` |
| `@sduxio/core/host` | `createHost`, manifests, the registry document, `FormController`, `bindHistory` |
| `@sduxio/core/extension` | `connect`, `h` / `builder`, route patterns |
| `@sduxio/core/testing` | For portal authors: `conformance`, to check a renderer against component contracts |

Documentation: [github.com/sdux-io/core](https://github.com/sdux-io/core#readme).
To test an extension, see [`@sduxio/testing`](https://www.npmjs.com/package/@sduxio/testing).
