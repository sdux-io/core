# @sdux/core

The core of [SDUX](https://github.com/sdux-io/core) (Server Driven UX): a
portal draws UI that independently hosted, sandboxed extensions describe as
data. This package is the protocol, the host a portal runs and the SDK an
extension uses.

```sh
npm install @sdux/core @sdux/components
```

**In an extension**:

```ts
import { ui } from '@sdux/components';
import { connect } from '@sdux/core/extension';

const ext = await connect();
ext.route('/', () => void ext.render('main', ui.heading({ text: 'Invoices' })));
```

**In a portal**:

```ts
import { standardDefinitions } from '@sdux/components';
import { bindHistory, createHost } from '@sdux/core/host';

const host = createHost({ surfaces: ['main'], components: standardDefinitions });
host.register({ id: 'billing', script: 'https://cdn.example.com/billing/extension.js' });
host.on('render', ({ extensionId, surface, tree }) => { /* draw `tree` */ });
bindHistory(host);
```

| Import | Contents |
| --- | --- |
| `@sdux/core` | Protocol types, tree schema and validation, `defineComponent`, `defineMethod` |
| `@sdux/core/host` | `createHost`, manifests, the registry document, `FormController`, `bindHistory` |
| `@sdux/core/extension` | `connect`, `h` / `builder`, route patterns |
| `@sdux/core/testing` | For portal authors: `conformance`, to check a renderer against component contracts |

Documentation: [github.com/sdux-io/core](https://github.com/sdux-io/core#readme).
To test an extension, see [`@sdux/testing`](https://www.npmjs.com/package/@sdux/testing).
