# @sduxio/react

React renderer and hooks for building an [SDUX](https://github.com/sdux-io/core)
portal: a page that draws UI described by independently hosted, sandboxed
extensions.

```sh
npm install @sduxio/core @sduxio/components @sduxio/react
```

```tsx
import { standardDefinitions } from '@sduxio/components';
import { createHost } from '@sduxio/core/host';
import { SduxProvider, SduxSurface, useSduxHistory, useSduxRoute } from '@sduxio/react';

const host = createHost({ surfaces: ['main'], components: standardDefinitions });
host.register({ id: 'billing', entry: 'https://billing.example.com/extension/' });

function Portal() {
  const router = useSduxHistory(host);
  return (
    <SduxProvider host={host} router={router}>
      <Page />
    </SduxProvider>
  );
}

function Page() {
  const { extensionId } = useSduxRoute();
  return <SduxSurface extension={extensionId} />;
}
```

- `standardComponents` implements every standard component in plain HTML;
  replace entries with your design system.
- Hooks for components (`useSduxAction`, `useSduxField`, `useSduxLink`) and
  for the portal's own UI (`useSduxRoute`, `useSduxExtensions`,
  `useSduxOverlays`, `useSduxEvent`).
- Works with React 18.2 and later.

Full guide: [docs/react.md](https://github.com/sdux-io/core/blob/main/docs/react.md).

## Licence

[MIT](LICENSE)
