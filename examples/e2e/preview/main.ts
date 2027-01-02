import { ui, type Identity } from '@sduxio/components';
import { defineAsk } from '@sduxio/core';
import { connect, type SduxExtension } from '@sduxio/core/extension';

/** Set by the build in preview.cjs, which rebuilds with another value to stand in for an edit. */
declare const __GREETING__: string;

/** What the real portal would answer with a picker of its own. */
const pickColour = defineAsk({ name: 'pickColour', params: { type: 'object', properties: { current: { type: 'string' } } }, result: { type: 'string' } });

/** The extension preview.cjs runs `sdux-dev` on: a page, a portal method, and one broken rule. */
async function main(ext: SduxExtension) {
  const pick = async () => {
    const { dismissed, value } = await ext.portal.ask(pickColour, { current: 'green' });
    if (!dismissed) await ext.notify(`Picked ${value}`);
  };
  const choose = ({ value }: { value: Identity[] }) => ext.notify(`Chose ${value.map(({ displayName }) => displayName).join()}`);
  const page = async (extra: string) => {
    const user = (await ext.call('portal.getUser')) as { name: string };
    await ext.render(
      'main',
      ui.stack({ gap: 'md' }, [
        ui.heading({ text: `${__GREETING__}, ${user.name}`, level: 1 }),
        ui.text({ text: extra }),
        ui.link({ text: 'Details', href: 'details' }),
        ...(ext.supports('sdux.identity-input') ? [ui.identityInput({ name: 'owner', label: 'Owner', onChange: ext.action(choose) })] : []),
        ui.button({ label: 'Pick a colour', onClick: ext.action(pick) }),
        ui.button({ label: 'Break a rule', onClick: ext.action(() => ext.render('main', ui.link({ text: 'x', href: 'javascript:alert(1)' })).catch(() => undefined)) }),
      ]),
    );
  };
  ext.route('/', async () => {
    await page('Home');
    return { title: 'Fixture' };
  });
  ext.route('/details', async () => {
    await page('Details page');
    return { title: 'Details', breadcrumbs: [{ label: 'Details' }] };
  });
}

connect().then(main, (error) => console.error('the preview fixture failed to start', error));
