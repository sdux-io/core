import { optional, standardDefinitions } from '@sduxio/components';
import { identityInputConformance, standardConformance } from '@sduxio/components/conformance';
import { builder } from '@sduxio/core/extension';
import { conformance, type ConformanceCase, type RendererAdapter } from '@sduxio/core/testing';
import { describe, it } from 'vitest';
import { badge } from '../../portal-shared/components';
import { createSurfaceRenderer, type RenderHandlers } from '../src/renderer';

/**
 * Checks this portal's renderer against the contracts it claims to offer:
 * the standard ones, with the cases `@sduxio/components` publishes, and its own
 * `acme.badge`, with a case written here in the same way.
 */

const adapter: RendererAdapter = {
  mount(host, extensionId) {
    const container = document.body.appendChild(document.createElement('div'));
    const handlersFor = (owner: string): RenderHandlers => ({
      invoke: (action, event) => host.invoke(owner, action, event),
      link: (to) => {
        const target = host.resolveLink(owner, to);
        if (target.kind === 'pending') void host.findLink(target.url);
        return target.kind === 'internal' || target.kind === 'external' ? { href: target.url, internal: target.kind === 'internal' } : undefined;
      },
      navigate: (href) => void host.navigate(href),
    });
    const renderer = createSurfaceRenderer(extensionId, handlersFor, host.components);
    // As the portal does: redraw the surface whenever the host has a new tree for it.
    const draw = () => {
      const tree = host.getTree(extensionId, 'main');
      container.replaceChildren(...(tree ? [renderer.render(tree)] : []));
    };
    const stop = [host.on('render', draw), host.on('dispose', draw), host.on('links', draw), host.on('unregistered', draw)];
    draw();
    return {
      container,
      unmount() {
        stop.forEach((off) => off());
        container.remove();
      },
    };
  },
};

const badgeConformance: ConformanceCase[] = [
  {
    name: 'acme.badge shows its text',
    async run(t) {
      await t.render(builder(badge)({ id: 'state', text: 'Overdue', tone: 'bad' }));
      t.check(t.text('state') === 'Overdue', `expected the badge to read "Overdue", not "${t.text('state')}"`);
    },
  },
];

// Two of those in this portal's directory, as an extension is given them.
const identities = identityInputConformance({
  identities: [
    { id: 'u-ada', displayName: 'Ada Lovelace', kind: 'user' },
    { id: 'u-grace', displayName: 'Grace Hopper', kind: 'user' },
  ],
});

describe('the vanilla renderer honours the contracts this portal offers', () => {
  const components = [...standardDefinitions, optional.identityInput, badge];
  for (const check of conformance(adapter, [...standardConformance, ...identities, ...badgeConformance], { components })) it(check.name, check.run);
});
