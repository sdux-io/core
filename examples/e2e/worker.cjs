// What the portal relies on a browser for when it starts an extension's
// script in a worker, checked in one browser at a time:
//
//   SDUX_E2E_BROWSER=firefox node e2e/worker.cjs     (chromium | firefox | webkit)
//
// The full walk through the portals is smoke.cjs, in Chromium. This is the
// part whose guarantees come from the browser itself, so it runs in each.
const assert = require('node:assert/strict');
const playwright = require('playwright');

async function main() {
  const name = process.env.SDUX_E2E_BROWSER ?? 'chromium';
  assert.ok(['chromium', 'firefox', 'webkit'].includes(name), `unknown browser "${name}"`);
  process.env.PORTAL_PORT ??= '5193';
  process.env.EXTENSION_PORT ??= '5194';
  process.env.REACT_PORTAL_PORT ??= '5195';
  process.env.SYNC_PORT ??= '5196';
  process.env.REGISTRY_PORT ??= '5197';
  const { start } = await import('../dev.mjs');
  const server = await start();
  const browser = await playwright[name].launch();
  let steps = 0;
  const step = async (title, fn) => {
    await fn();
    steps++;
    console.log(`  ok  ${title}`);
  };
  try {
    console.log(`\n${name} ${browser.version()}`);
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    if (process.env.SDUX_E2E_CONSOLE) page.on('console', (message) => console.log(`   [${message.type()}] ${message.text().slice(0, 300)}`));
    await page.goto(server.portals.vanilla);
    const view = page.locator('#main');
    const open = (id) => page.locator(`[data-extension="${id}"] button`, { hasText: 'Open' }).click();

    await step('a script is started in a worker, from a page that is the portal’s own', async () => {
      await open('rogue');
      await view.getByRole('heading', { name: 'Rogue extension' }).waitFor();
      const frame = page.locator('iframe[data-sdux-extension="rogue"]');
      assert.equal(await frame.getAttribute('src'), null);
      assert.equal(await frame.getAttribute('sandbox'), 'allow-scripts');
      assert.match(await frame.getAttribute('srcdoc'), /connect-src http:\/\/127\.0\.0\.1:\d+"/);
    });

    await step('the worker can reach its own site and nothing else', async () => {
      await view.getByRole('button', { name: 'Call the portal’s site' }).click();
      await view.getByText('Network: its own site answered; the portal\'s site was blocked').waitFor();
    });

    await step('a script that does not match its integrity hash is never started', async () => {
      const before = errors.length;
      const refused = await page.evaluate(async () => {
        const script = window.sduxHost.list().find(({ manifest }) => manifest.id === 'rogue').manifest.script;
        window.sduxHost.register({ id: 'tampered', script, integrity: 'sha384-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' });
        const outcome = await window.sduxHost.load('tampered').then(() => 'started', (error) => error.message);
        window.sduxHost.unregister('tampered');
        return outcome;
      });
      assert.match(refused, /Extension "tampered" could not be started/);
      // WebKit also reports the refused fetch as an error on the page. That is the refusal, not a fault.
      errors.length = before;
    });

    await step('a worker that hangs does not stall the portal, and is unloaded', async () => {
      await view.getByRole('button', { name: 'Hang', exact: true }).click();
      // While the worker spins, the portal's own page still answers at once.
      const started = Date.now();
      await open('hello');
      await view.getByRole('heading', { name: 'Hello extension' }).waitFor();
      assert.ok(Date.now() - started < 3_000, 'the portal was slow to answer while a worker hung');
      await page.locator('[data-extension="rogue"] .ext-status', { hasText: 'failed' }).waitFor({ timeout: 20_000 });
      assert.equal(await page.locator('iframe[data-sdux-extension="rogue"]').count(), 0);
    });

    assert.deepEqual(errors, []);
    console.log(`\n${steps} steps passed in ${name}`);
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
