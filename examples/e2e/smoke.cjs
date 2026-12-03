// End-to-end smoke test: a real browser, the portal on one site and the
// extensions on another, talking through sandboxed iframes.
//
// Needs Playwright with Chromium available (`npm i -g playwright` or
// `npx playwright install chromium`); it is deliberately not a dependency.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const SHOTS = process.env.SDUX_E2E_SHOTS; // optional directory for screenshots

async function main() {
  process.env.PORTAL_PORT ??= '5183';
  process.env.EXTENSION_PORT ??= '5184';
  const { start } = await import('../dev.mjs');
  const server = await start();
  const browser = await chromium.launch();
  const steps = [];
  const step = async (name, fn) => {
    await fn();
    steps.push(name);
    console.log(`  ok  ${name}`);
  };

  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(server.url);
    const main = page.locator('#main');
    const log = page.locator('#log');
    const open = (id) => page.locator(`[data-extension="${id}"] button`, { hasText: 'Open' }).click();
    const status = (id) => page.locator(`[data-extension="${id}"] .ext-status`);
    const shot = (name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });

    await step('extension loads in a sandboxed, hidden, cross-origin iframe', async () => {
      await open('hello');
      await main.getByRole('heading', { name: 'Hello extension' }).waitFor();
      const frame = page.locator('iframe[data-sdux-extension="hello"]');
      assert.equal(await frame.getAttribute('sandbox'), 'allow-scripts');
      assert.equal(await frame.isVisible(), false);
      assert.notEqual(new URL(await frame.getAttribute('src')).origin, new URL(server.url).origin);
      assert.equal(await status('hello').textContent(), 'active');
    });

    await step('button action round-trips and updates one node', async () => {
      await main.getByRole('button', { name: '+1' }).click();
      await main.getByRole('button', { name: '+1' }).click();
      await main.getByRole('button', { name: '−1' }).click();
      await main.getByText('Count: 1', { exact: true }).waitFor();
    });

    await step('extension calls a portal-exposed method', async () => {
      await main.getByRole('button', { name: 'Who am I?' }).click();
      await page.locator('.toast', { hasText: 'Ada Lovelace' }).waitFor();
    });

    await step('tabs are driven by the extension', async () => {
      await main.getByRole('tab', { name: 'Invoices' }).click();
      await main.getByRole('cell', { name: 'Contoso' }).waitFor();
      assert.equal(await main.getByRole('tab', { name: 'Invoices' }).getAttribute('aria-selected'), 'true');
      await main.getByRole('cell', { name: 'Contoso' }).click();
      await page.locator('#location', { hasText: '/invoices/INV-1002' }).waitFor();
    });

    await step('form validates in the portal before the extension is asked', async () => {
      await main.getByRole('tab', { name: 'Settings' }).click();
      await main.getByLabel('Name').waitFor();
      const renders = () => log.locator('li').count();
      const before = await renders();
      await main.getByRole('button', { name: 'Save' }).click();
      await main.locator('.field', { hasText: 'Name' }).getByText('This field is required').waitFor();
      await main.locator('.field', { hasText: 'Email' }).getByText('This field is required').waitFor();
      assert.equal(await renders(), before, 'an invalid submit must not reach the extension');

      await main.getByLabel('Name').fill('A');
      await main.locator('.field', { hasText: 'Name' }).getByText('Must be at least 2 characters').waitFor();
      await main.getByLabel('Name').fill('admin');
      await main.getByLabel('Email').fill('nope');
      await main.locator('.field', { hasText: 'Email' }).getByText('Must be a valid email address').waitFor();
      await main.getByLabel('Email').fill('grace@example.com');
      assert.equal(await main.locator('.field-error:visible').count(), 0);
    });

    await step('conditional section follows the values without a round trip', async () => {
      const team = main.locator('[data-sdux-id="team-options"]');
      assert.equal(await team.isVisible(), false);
      const before = await log.locator('li').count();
      await main.getByLabel('Plan').selectOption('team');
      await team.waitFor();
      assert.equal(await log.locator('li').count(), before);
      await main.getByRole('button', { name: 'Save' }).click();
      await team.getByText('This field is required').waitFor(); // required only while "team"
      await main.getByLabel('Seats').fill('1');
      await team.getByText('Must be at least 2').waitFor();
      await main.getByLabel('Seats').fill('5');
    });

    await step('extension-side errors come back onto the field', async () => {
      await main.getByRole('button', { name: 'Save' }).click();
      await main.locator('.field', { hasText: 'Name' }).getByText('That name is taken').waitFor();
      await main.getByLabel('Name').fill('Grace');
      assert.equal(await main.getByText('That name is taken').count(), 0);
    });

    await step('submit carries visible, hidden and conditionally hidden values', async () => {
      await main.getByLabel('Plan').selectOption('enterprise'); // hides seats; its value is kept
      await main.getByLabel('Plan').selectOption('team');
      assert.equal(await main.getByLabel('Seats').inputValue(), '5');
      await main.getByLabel('Send me the newsletter').check();
      await main.getByRole('button', { name: 'Save' }).click();
      await main.getByText('Saved Grace on the team plan with 5 seats (account acct_42).').waitFor();
      // The extension re-rendered the surface; what the user typed is still there.
      assert.equal(await main.getByLabel('Name').inputValue(), 'Grace');
      assert.equal(await main.getByLabel('Send me the newsletter').isChecked(), true);
      await shot('hello');
    });

    await step('unknown component types degrade to a placeholder', async () => {
      await main.getByText('Unsupported component: acme.sparkline').waitFor();
    });

    await step('host refuses hostile requests', async () => {
      await open('rogue');
      await main.getByRole('heading', { name: 'Rogue extension' }).waitFor();
      const result = main.locator('[data-sdux-id="result"]');
      for (const [button, expected] of [
        ['javascript: URL', /javascript: URL: refused \(-32002\)/],
        ['Spoof action', /Action in another namespace: refused \(-32002\)/],
        ['Call hello.secret', /Unpermitted cross-extension call: refused \(-32001\)/],
        ['Huge tree', /Oversized tree: refused \(-32002\)/],
      ]) {
        await main.getByRole('button', { name: button, exact: true }).click();
        await result.filter({ hasText: expected }).waitFor();
      }
      assert.equal(await main.locator('a[href^="javascript"]').count(), 0);
    });

    await step('flooding is rate-limited and other extensions keep working', async () => {
      await main.getByRole('button', { name: 'Flood', exact: true }).click();
      const result = main.locator('[data-sdux-id="result"]').filter({ hasText: /Flood: \d+ of 1000/ });
      await result.waitFor();
      const refused = Number(/Flood: (\d+)/.exec(await result.textContent())[1]);
      assert.ok(refused >= 700, `expected most of the flood to be refused, got ${refused}`);
      await shot('rogue');
      await open('hello');
      await main.getByRole('tab', { name: 'Overview' }).click();
      await main.getByRole('button', { name: '+1' }).click();
      await main.getByText('Count: 2', { exact: true }).waitFor();
    });

    await step('a hung extension is unloaded and the portal stays responsive', async () => {
      await open('rogue');
      await main.getByRole('button', { name: 'Hang', exact: true }).click();
      await log.getByText('rogue: failed (unresponsive)').waitFor({ timeout: 15_000 });
      assert.equal(await status('rogue').textContent(), 'failed');
      assert.equal(await page.locator('iframe[data-sdux-extension="rogue"]').count(), 0);
      await main.getByText('“rogue” has nothing on screen.').waitFor();
      // The other extension never noticed.
      await open('hello');
      await main.getByRole('button', { name: '+1' }).click();
      await main.getByText('Count: 3', { exact: true }).waitFor();
    });

    await step('unload removes the frame and clears the surface', async () => {
      await page.locator('[data-extension="hello"] button', { hasText: 'Unload' }).click();
      await main.getByText('“hello” has nothing on screen.').waitFor();
      await page.waitForFunction(() => !document.querySelector('iframe[data-sdux-extension="hello"]'));
    });

    assert.deepEqual(errors, [], 'the portal page threw');
    console.log(`\n${steps.length} steps passed`);
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
