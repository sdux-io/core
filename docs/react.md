# A portal in React

`@sduxio/react` draws what extensions describe with React components, and gives
the portal's own UI hooks onto the host. It sits on top of `@sduxio/core`: the
host, the protocol and the extensions are unchanged, and an extension cannot
tell which kind of portal it is running in.

```sh
npm install @sduxio/core @sduxio/components @sduxio/react
```

React 18.2 or later.

## A minimal portal

```tsx
import { standardDefinitions } from '@sduxio/components';
import { createHost } from '@sduxio/core/host';
import { SduxProvider, SduxSurface, useSduxHistory, useSduxRoute } from '@sduxio/react';

const host = createHost({ surfaces: ['main'], components: standardDefinitions });
host.register({ id: 'billing', script: 'https://billing.example.com/extension.js' });

function Portal() {
  const router = useSduxHistory(host); // the address bar decides which extension is shown
  return (
    <SduxProvider host={host} router={router}>
      <Page />
    </SduxProvider>
  );
}

function Page() {
  const { extensionId } = useSduxRoute();
  return <SduxSurface extension={extensionId} empty={<p>Nothing here yet.</p>} />;
}
```

Create the host once, outside any component. `<SduxSurface>` shows what one
extension has put on one surface and follows every render and update.

Because React changes the page in place, focus, scroll position and what the
user has typed survive an extension's re-render with no extra work. Form
state is kept per `sdux.form`; give forms an `id` so it also survives the
form moving within the tree. It is dropped when `extension` changes.

## Your own components

`standardComponents` implements every standard component type in plain HTML
with class names and no styling. It is enough to get going and to run the
examples. To use your design system, replace entries; to offer more than the
standard vocabulary, add entries under your own namespace:

```tsx
import { standardComponents, useSduxAction, type SduxComponent } from '@sduxio/react';

const Button: SduxComponent = ({ node, root }) => {
  const invoke = useSduxAction();
  return (
    <MyButton {...root} kind={node.props?.variant} onClick={() => void invoke(node.props?.onClick).catch(() => {})}>
      {String(node.props?.label ?? '')}
    </MyButton>
  );
};

const components = { ...standardComponents, 'sdux.button': Button, 'acme.chart': Chart };
// The host is given the contracts; `chart` comes from `defineComponent` (see components.md).
const host = createHost({ surfaces: ['main'], components: [...standardDefinitions, chart] });
// <SduxProvider host={host} components={components}>
```

A component receives:

| Prop | What it is |
| --- | --- |
| `node` | The node to draw. For a type the host has a definition for, `node.props` has been checked against it |
| `root` | Attributes to spread on the outermost element (`data-sdux-id`, `data-sdux-type`, and `inert` while a form disables the node) |
| `children` | The node's children, already rendered |
| `disabled` | True while a form's `enabledWhen` says the node is not usable |

Hooks for writing components:

| Hook | Use it for |
| --- | --- |
| `useSduxAction()` | Firing an action prop: `invoke(node.props.onClick, event)`. It goes to the extension that owns the node |
| `useSduxChannel(ref)` | The portal's end of a channel prop, for the extension that owns the node. See [channels.md](channels.md) |
| `useSduxLink(href)` | Turning an extension's link into a safe `href` and a `navigate()`. Undefined when it leads nowhere, or not yet: draw the text without a link |
| `useSduxField(node, initial)` | An input: its value, `setValue`, `commit` (fires `onChange`), the error to show, and attributes for the control |
| `useSduxForm()` | The `FormController` of the enclosing form, re-rendering when it changes |
| `<SduxChildren node={…} />` | Rendering the children of some other node, as tabs do for the active tab |

Two rules keep a component safe, the same as in any portal: put text on the
page only as React text (never `dangerouslySetInnerHTML`), and have event
handlers do nothing but hand an action back through `useSduxAction`.

A type with no entry is drawn by `fallback` ("Unsupported component"), and a
component that throws is replaced by a placeholder without taking the page
down.

### The identity input

`sdux.identity-input` is [optional](components.md#controls-a-portal-may-leave-out),
and not in `standardComponents`, since only the portal has the directory.
Supply that, and `createIdentityInput` does the rest:

```tsx
const IdentityInput = createIdentityInput({
  search: (text, { kinds, signal }) => directory.search({ text, kinds, signal }),
  lookup: (ids, { signal }) => directory.getMany(ids, { signal }),
});

const components = { ...standardComponents, 'sdux.identity-input': IdentityInput };
const host = createHost({ surfaces: ['main'], components: [...standardDefinitions, optional.identityInput] });
```

Both resolve with `{ id, displayName, kind, detail? }`. `lookup` names the
people an extension supplied, for the user to see. `detail`, such as an email
address, helps the user tell two people apart and is not given to extensions.

To draw it with your design system instead, write it as any other field with
`useSduxField`, and check it with
[`identityInputConformance`](conformance.md#optional-controls).

## The portal's own UI

| Hook | Gives you |
| --- | --- |
| `useSduxRoute()` | `{ url, extensionId, pending, notFound, status, message, link, title, breadcrumbs, error }` for where the portal is |
| `useSduxExtensions()` | Every registered extension with its status |
| `useSduxOverlays()` | The dialogs and asides that are open |
| `useSduxEvent(name, listener)` | Any host event, such as `notify` for toasts or `violation` for diagnostics |
| `useSduxNavigate()` | Going to a portal URL |
| `useSduxHost()` | The host itself: `unload`, `closeOverlay`, `call`... |

### Dialogs and asides

The frame is the portal's to draw, including the title and which extension
the content is from. `<SduxOverlayContent>` is the inside:

```tsx
function Overlays() {
  const host = useSduxHost();
  return useSduxOverlays().map((overlay) => (
    <MyDialog key={overlay.id} title={overlay.title} modal={overlay.kind === 'dialog'} onClose={() => host.closeOverlay(overlay.id)}>
      <SduxOverlayContent overlay={overlay} />
    </MyDialog>
  ));
}
```

Enable the kinds you draw with `createHost({ overlays: { dialog: true, aside: true } })`.

### Pickers

`createAnswers()` lets the portal answer an [ask](asks.md) with a component of
its own:

```tsx
const pickers = createAnswers();
host.answer(lookupIdentities, pickers.show(IdentityPicker));

function IdentityPicker({ params, askedBy, answer, dismiss }: SduxAnswerProps<typeof lookupIdentities>) {
  return (
    <MyDialog title="Choose people" from={nameOf(askedBy)} onClose={dismiss}>
      <PeopleList multiple={params.multiple} onConfirm={answer} />
    </MyDialog>
  );
}

// once, near the root of the portal and inside <SduxProvider>
<pickers.Outlet />
```

The component is shown until it calls `answer` or `dismiss`, or until the host
no longer wants the answer, and is then unmounted. Without an `Outlet` on the
page the ask fails, so that the extension is not left waiting.

### Routing

`useSduxHistory(host)` connects the host to the address bar, and suits a
portal with no router of its own. With React Router or similar, give
`<SduxProvider>` a `router` of your own instead, and tell the host when the
location changes:

```tsx
const router = { href: (url: string) => `/apps${url}`, navigate: (url: string) => navigate(`/apps${url}`) };
useEffect(() => void host.navigate(pathBelowApps), [pathBelowApps]);
useSduxEvent('navigate', ({ target }) => target.kind === 'internal' && router.navigate(target.url)); // inside the provider
```

## Testing

`createMemoryConnector` from `@sduxio/core/testing` runs an extension
in-process, so a portal's components can be tested with a real host and a
real extension SDK in jsdom. This package's own tests are written that way.

When you replace `standardComponents` with components from your own design
system, run the conformance cases against them: they check that each
component still shows what it was sent and sends back the events its
contract promises. The adapter is a few lines; see
[conformance.md](conformance.md).

## Example

[`examples/portal-react`](../examples/portal-react) is the reference portal
written with this package. It loads the same extensions as the plain-DOM
portal and passes the same browser test.
