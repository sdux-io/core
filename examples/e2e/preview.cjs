// The preview portal an extension author runs (`sdux-dev`, from @sduxio/dev),
// from the built package and in a real browser: an extension is built to one
// file, previewed, edited and rebuilt.
//
//   pnpm e2e:preview        (builds @sduxio/dev first)
const assert = require('node:assert/strict');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { build } = require('esbuild');
const playwright = require('playwright');

const packages = resolve(__dirname, '../../packages');

async function main() {
  const { resolvePreview, startPreview } = await import('../../packages/dev/dist/index.js');
  const dir = await mkdtemp(join(tmpdir(), 'sdux-preview-'));
  const script = join(dir, 'dist/extension.js');
  const bundle = (greeting) =>
    build({
      entryPoints: [join(__dirname, 'preview/main.ts')],
      outfile: script,
      bundle: true,
      format: 'iife',
      target: 'es2022',
      logLevel: 'silent',
      define: { __GREETING__: JSON.stringify(greeting) },
      alias: {
        '@sduxio/core/extension': join(packages, 'core/src/extension/index.ts'),
        '@sduxio/core': join(packages, 'core/src/index.ts'),
        '@sduxio/components': join(packages, 'components/src/index.ts'),
      },
    });
  await bundle('Hello');
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: '@acme/Fixture_UI' }));
  await writeFile(join(dir, 'sdux.dev.json'), JSON.stringify({ script: 'dist/extension.js', manifest: { name: 'Fixture' }, methods: { 'portal.getUser': { name: 'Ada' } }, asks: { pickColour: { answers: { Red: 'red', Blue: 'blue' } } }, identities: [{ id: 'u1', displayName: 'Ada Lovelace' }, { id: 'u2', displayName: 'Grace Hopper' }], port: Number(process.env.PREVIEW_PORT ?? 5198) }));

  const preview = resolvePreview({ cwd: dir });
  const server = await startPreview(preview);
  const browser = await playwright.chromium.launch();
  let steps = 0;
  const step = async (title, fn) => {
    await fn();
    steps++;
    console.log(`  ok  ${title}`);
  };
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    if (process.env.SDUX_E2E_CONSOLE) page.on('console', (message) => console.log(`   [${message.type()}] ${message.text().slice(0, 300)}`));
    const view = page.locator('#main');

    await step('the extension is named after its package and opens at its own address', async () => {
      assert.equal(preview.extensions[0].id, 'fixture-ui');
      await page.goto(`${server.url}/fixture-ui`);
      await view.getByRole('heading', { name: 'Hello, Ada' }).waitFor();
      assert.equal(await page.locator('[data-extension="fixture-ui"] .ext-name').textContent(), 'Fixture');
    });

    await step('it runs in a worker the portal started, from another site', async () => {
      const frame = page.locator('iframe[data-sdux-extension="fixture-ui"]');
      assert.equal(await frame.getAttribute('src'), null);
      assert.equal(await frame.getAttribute('sandbox'), 'allow-scripts');
      assert.notEqual(new URL(server.extensionOrigin).host, new URL(server.url).host);
    });

    await step('its pages have addresses, titles and breadcrumbs', async () => {
      await view.getByRole('link', { name: 'Details' }).click();
      await view.getByText('Details page').waitFor();
      assert.equal(new URL(page.url()).pathname, '/fixture-ui/details');
      assert.equal(await page.title(), 'Details · SDUX preview');
      assert.deepEqual(await page.locator('#breadcrumbs li').allTextContents(), ['Home', 'Fixture', 'Details']);
    });

    await step('a rebuilt script replaces the extension, on the page it was on', async () => {
      await bundle('Good evening');
      await view.getByRole('heading', { name: 'Good evening, Ada' }).waitFor();
      await view.getByText('Details page').waitFor();
      assert.equal(new URL(page.url()).pathname, '/fixture-ui/details');
    });

    await step('a stand-in picker shows what was asked, and answers with a sample', async () => {
      await view.getByRole('button', { name: 'Pick a colour' }).click();
      const picker = page.locator('dialog[data-ask="pickColour"]');
      await picker.getByText('"current": "green"').waitFor();
      await picker.getByRole('button', { name: 'Blue' }).click();
      await picker.waitFor({ state: 'detached' });
      await page.locator('.toast', { hasText: 'Picked blue' }).waitFor();
    });

    await step('a field for people finds those in the config', async () => {
      await view.getByRole('combobox', { name: 'Owner' }).fill('gra');
      await view.getByRole('option', { name: 'Grace Hopper' }).click();
      await page.locator('.toast', { hasText: 'Chose Grace Hopper' }).waitFor();
    });

    await step('what the portal refuses is shown on the page', async () => {
      assert.equal(await page.locator('.problem').count(), 0);
      await view.getByRole('button', { name: 'Break a rule' }).click();
      const problem = page.locator('.problem[data-problem="fixture-ui"]');
      await problem.waitFor();
      assert.match(await problem.textContent(), /refused/);
      await problem.getByRole('button', { name: 'Dismiss' }).click();
      assert.equal(await page.locator('.problem').count(), 0);
    });

    await step('an address nothing owns gets the portal’s own page', async () => {
      await page.goto(`${server.url}/nowhere`);
      await page.locator('[data-outcome="notFound"]').waitFor();
    });

    assert.deepEqual(errors, []);
    console.log(`\n${steps} steps passed`);
  } finally {
    await browser.close();
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
