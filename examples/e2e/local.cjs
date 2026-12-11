// A developer's own copy of an extension, running in a portal that is not
// theirs: the registry offers the signed-in user a `local` profile, they
// choose it in the developer tools, and `sdux-dev` (from @sduxio/dev) serves
// what they are building.
//
//   pnpm e2e:local        (builds @sduxio/dev first)
//   SDUX_E2E_BROWSER=firefox pnpm e2e:local     (chromium | firefox | webkit)
const assert = require('node:assert/strict');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { build } = require('esbuild');
const playwright = require('playwright');

const packages = resolve(__dirname, '../../packages');

async function main() {
  const name = process.env.SDUX_E2E_BROWSER ?? 'chromium';
  assert.ok(['chromium', 'firefox', 'webkit'].includes(name), `unknown browser "${name}"`);
  process.env.PORTAL_PORT ??= '5183';
  process.env.EXTENSION_PORT ??= '5184';
  process.env.REACT_PORTAL_PORT ??= '5185';
  process.env.SYNC_PORT ??= '5186';
  process.env.REGISTRY_PORT ??= '5187';
  const localPort = Number(process.env.LOCAL_PORT ?? 5188);
  // Where the registry says the developer's copy is. Nothing is there yet.
  process.env.LOCAL_ORIGIN = `http://127.0.0.1:${localPort + 1}`;

  const { start } = await import('../dev.mjs');
  const { resolvePreview, startPreview } = await import('../../packages/dev/dist/index.js');
  const server = await start();
  await fetch(`${server.registry}/applications/storage`, { method: 'PUT' });

  // The developer's working copy: the storage extension, built to one file somewhere of their own.
  const dir = await mkdtemp(join(tmpdir(), 'sdux-local-'));
  const script = join(dir, 'dist/extension.js');
  const bundle = (note) =>
    build({
      entryPoints: [join(__dirname, '../extension-storage/src/main.ts')],
      outfile: script,
      bundle: true,
      format: 'iife',
      target: 'es2022',
      logLevel: 'silent',
      define: { __BUILD_NOTE__: JSON.stringify(note) },
      alias: {
        '@sduxio/core/extension': join(packages, 'core/src/extension/index.ts'),
        '@sduxio/core': join(packages, 'core/src/index.ts'),
        '@sduxio/components': join(packages, 'components/src/index.ts'),
      },
    });

  const browser = await playwright[name].launch();
  let preview;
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
    const shot = (title) => process.env.SDUX_E2E_SHOTS && page.screenshot({ path: `${process.env.SDUX_E2E_SHOTS}/local-${title}.png` });
    const view = page.locator('#main');
    const tools = page.locator('[data-sdux-devtools]');
    const local = tools.locator('[data-profiles="storage"] .option[data-profile="local"]');

    await step('choosing the local profile with nothing serving says so, where it was chosen', async () => {
      await page.goto(`${server.url}storage`);
      await view.getByRole('heading', { name: 'Storage accounts', level: 1 }).waitFor();
      await tools.locator('.launcher').click();
      await tools.locator('[data-tab="profiles"]').click();
      assert.equal(await local.locator('.source').textContent(), `${process.env.LOCAL_ORIGIN}/storage/extension.js`);
      await local.locator('input').check();
      await local.locator('.badge[data-status="failed"]').waitFor();
      await local.locator('.note').getByText(`Is something serving ${process.env.LOCAL_ORIGIN}? Start sdux-dev there, then try again.`).waitFor();
      await shot('not-serving');
      // The portal's banner says what is not as everyone else has it, working or not.
      await page.locator('#profile-banner').getByText('Storage accounts is running from its “local” profile').waitFor();
    });

    await step('once sdux-dev serves the copy, trying again runs it in the real portal', async () => {
      await bundle('Local build 1');
      preview = await startPreview(resolvePreview({ cwd: dir, script: 'dist/extension.js', id: 'storage', port: localPort }));
      assert.equal(preview.scripts.storage, `${process.env.LOCAL_ORIGIN}/storage/extension.js`);
      await local.getByRole('button', { name: 'Try again' }).click();
      await view.getByText('Local build 1').waitFor();
      await local.locator('.badge[data-status="active"]').waitFor();
      // It is the portal's page, with the portal's other extensions around it and the registry's manifest for this one.
      assert.equal(new URL(page.url()).pathname, '/storage');
      assert.ok((await page.locator('#nav [data-extension]').count()) > 1);
      const manifest = await page.evaluate(() => window.sduxHost.list().find(({ manifest }) => manifest.id === 'storage').manifest);
      assert.equal(manifest.profile, 'local');
      assert.equal(manifest.integrity, undefined);
      assert.ok(manifest.resources['storage.account']);
    });

    await step('a rebuild reaches the page without anyone touching it', async () => {
      await local.getByText('follows rebuilds').waitFor();
      await shot('following');
      await view.getByRole('row', { name: /media/ }).click();
      await view.getByRole('heading', { name: 'media', level: 1 }).waitFor();
      await page.goBack();
      await view.getByText('Local build 1').waitFor();
      await bundle('Local build 2');
      await view.getByText('Local build 2').waitFor();
      assert.equal(await view.getByText('Local build 1').count(), 0);
      assert.equal(new URL(page.url()).pathname, '/storage');
    });

    await step('the choice and the rebuilds survive a reload of the portal', async () => {
      await page.reload();
      await view.getByText('Local build 2').waitFor();
      await bundle('Local build 3');
      await view.getByText('Local build 3').waitFor();
    });

    await step('back to the default, the developer’s machine is no longer listened to', async () => {
      const closed = page.waitForEvent('requestfinished', (request) => request.url().endsWith('/_sdux/events')).catch(() => undefined);
      await page.locator('#profile-banner').getByRole('button', { name: 'Back to defaults' }).click();
      await view.getByRole('heading', { name: 'Storage accounts', level: 1 }).waitFor();
      await page.waitForFunction(() => !document.body.textContent.includes('Local build'));
      await Promise.race([closed, new Promise((done) => setTimeout(done, 2_000))]);
      await bundle('Local build 4');
      await page.waitForTimeout(600);
      assert.equal(await view.getByText('Local build').count(), 0);
      assert.equal(await page.evaluate(() => window.sduxHost.list().find(({ manifest }) => manifest.id === 'storage').manifest.profile), undefined);
    });

    assert.deepEqual(errors, []);
    console.log(`\n${steps} steps passed in ${name}`);
  } finally {
    await browser.close();
    await preview?.close();
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
