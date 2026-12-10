import { ui } from '@sduxio/components';
import { connect, type SduxExtension } from '@sduxio/core/extension';

/** Set by the build in preview.cjs, which rebuilds with another value to stand in for an edit. */
declare const __GREETING__: string;

/** The extension preview.cjs runs `sdux-dev` on: a page, a portal method, and one broken rule. */
async function main(ext: SduxExtension) {
  const page = async (extra: string) => {
    const user = (await ext.call('portal.getUser')) as { name: string };
    await ext.render(
      'main',
      ui.stack({ gap: 'md' }, [
        ui.heading({ text: `${__GREETING__}, ${user.name}`, level: 1 }),
        ui.text({ text: extra }),
        ui.link({ text: 'Details', href: 'details' }),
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
