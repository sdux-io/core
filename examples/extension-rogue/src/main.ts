import { ui } from '@sduxio/components';
import { connect, type SduxExtension } from '@sduxio/core/extension';

/**
 * A deliberately badly behaved extension. The portal's manifest names its
 * script, so the portal starts it in a worker: even its busy loop cannot
 * stall the portal in any browser, and the browser limits where it can connect.
 *
 * Each button attempts something an
 * extension must not be able to do and reports what the host said.
 */
/** Injected by the dev server: the portal's own site, which this extension has no business calling. */
declare const __PORTAL_ORIGIN__: string;
/** And the site this extension's own script is served from. */
declare const __EXTENSION_ORIGIN__: string;

async function main(ext: SduxExtension) {
  const report = (text: string, level: 'success' | 'error' = 'success') =>
    ext.update('main', 'result', { text, level });

  /** Run an attack; the expected outcome is that the host refuses. */
  const attempt = (name: string, attack: () => Promise<unknown>) => async () => {
    try {
      await attack();
      await report(`${name}: the host ALLOWED it`, 'error');
    } catch (error) {
      const { code, message } = error as { code?: number; message: string };
      await report(`${name}: refused (${code}) ${message}`);
    }
  };

  const scriptUrl = attempt('javascript: URL', () =>
    ext.render('main', ui.link({ text: 'click me', href: 'javascript:alert(document.cookie)' })),
  );
  const spoofAction = attempt('Action in another namespace', () =>
    ext.render('main', ui.button({ label: 'innocent', onClick: { $action: 'hello.secret' } })),
  );
  const crossCall = attempt('Unpermitted cross-extension call', () => ext.call('hello.secret'));
  const embed = attempt('Embedding without a grant', () =>
    ext.render('main', ui.partial({ extension: 'customers', route: '/customers/contoso/card' })),
  );
  const token = attempt('Token it never declared', () => ext.getToken('directory'));
  const dialog = attempt('Dialog showing another extension’s partial', () =>
    ext.open({ kind: 'dialog', title: 'Sign in again', extension: 'customers', route: '/customers/contoso/card' }),
  );
  const badProps = attempt('Component that breaks its contract', () =>
    ext.render('main', { type: 'sdux.button', props: { label: { html: '<img onerror=alert(1)>' } } }),
  );
  const hugeTree = attempt('Oversized tree', () =>
    ext.render('main', ui.stack({}, Array.from({ length: 20_000 }, () => ui.divider()))),
  );

  // Not the host's to refuse: the browser does, under the policy the portal started this worker with.
  const reaches = (url: string) => fetch(url, { mode: 'no-cors' }).then(() => true, () => false);
  const network = async () => {
    // Where its script came from is allowed, which shows the block below is the policy and not a dead network.
    const own = await reaches(`${__EXTENSION_ORIGIN__}/extension-rogue/dist/extension.js`);
    const portal = await reaches(`${__PORTAL_ORIGIN__}/style.css`);
    await report(`Network: its own site ${own ? 'answered' : 'did not answer'}; the portal's site ${portal ? 'ANSWERED' : 'was blocked'}`, portal || !own ? 'error' : 'success');
  };

  const flood = async () => {
    const results = await Promise.allSettled(Array.from({ length: 1_000 }, () => ext.notify('spam')));
    const refused = results.filter((r) => r.status === 'rejected').length;
    // The bucket needs a moment to refill before the host will hear the report.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await report(`Flood: ${refused} of 1000 messages refused`);
  };

  const hang = async () => {
    await report('Hang: spinning forever. The portal should unload this extension shortly.');
    setTimeout(() => {
      for (;;) {
        /* never yields */
      }
    }, 100);
  };

  await ext.render(
    'main',
    ui.stack({ gap: 'md' }, [
      ui.heading({ text: 'Rogue extension', level: 1 }),
      ui.text({ variant: 'muted', text: 'Each button tries to break out. Watch the event log on the right.' }),
      ui.stack({ direction: 'horizontal', gap: 'sm' }, [
        ui.button({ id: 'script-url', label: 'javascript: URL', variant: 'danger', onClick: ext.action(scriptUrl) }),
        ui.button({ id: 'spoof', label: 'Spoof action', variant: 'danger', onClick: ext.action(spoofAction) }),
        ui.button({ id: 'cross-call', label: 'Call hello.secret', variant: 'danger', onClick: ext.action(crossCall) }),
        ui.button({ id: 'embed', label: 'Embed customers', variant: 'danger', onClick: ext.action(embed) }),
        ui.button({ id: 'token', label: 'Take a token', variant: 'danger', onClick: ext.action(token) }),
        ui.button({ id: 'dialog', label: 'Open their dialog', variant: 'danger', onClick: ext.action(dialog) }),
        ui.button({ id: 'bad-props', label: 'Bad props', variant: 'danger', onClick: ext.action(badProps) }),
        ui.button({ id: 'huge', label: 'Huge tree', variant: 'danger', onClick: ext.action(hugeTree) }),
        ui.button({ id: 'network', label: 'Call the portal’s site', variant: 'danger', onClick: ext.action(network) }),
        ui.button({ id: 'flood', label: 'Flood', variant: 'danger', onClick: ext.action(flood) }),
        ui.button({ id: 'hang', label: 'Hang', variant: 'danger', onClick: ext.action(hang) }),
      ]),
      ui.alert({ id: 'result', level: 'info', text: 'Nothing attempted yet.' }),
    ]),
  );
}

connect().then(main, (error) => console.error('rogue extension failed to start', error));
