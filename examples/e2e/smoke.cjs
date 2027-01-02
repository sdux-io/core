// End-to-end smoke test: a real browser, the portal on one site and the
// extensions on another, talking through sandboxed iframes.
//
// Needs Chromium for Playwright: `pnpm --filter sdux-examples exec playwright install chromium`.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const SHOTS = process.env.SDUX_E2E_SHOTS; // optional directory for screenshots

async function main() {
  process.env.PORTAL_PORT ??= '5183';
  process.env.EXTENSION_PORT ??= '5184';
  process.env.REACT_PORTAL_PORT ??= '5185';
  process.env.SYNC_PORT ??= '5186';
  process.env.REGISTRY_PORT ??= '5187';
  const { start } = await import('../dev.mjs');
  const server = await start();
  const browser = await chromium.launch();
  // The same walk through both portals: the plain-DOM one and the React one.
  const only = process.env.SDUX_E2E_PORTAL;
  let total = 0;
  try {
    for (const [portal, url] of Object.entries(server.portals)) {
      if (only && only !== portal) continue;
      console.log(`\n${portal} portal`);
      total += await walk(browser, portal, url, server.registry);
    }
    if (!only) {
      console.log('\ncollaboration');
      total += await collaborate(browser, server.portals);
    }
    console.log(`\n${total} steps passed`);
  } finally {
    await browser.close();
    server.close();
  }
}

/**
 * Two people in the React portal and a third in the plain-DOM one, all on the
 * same notes: a Yjs document the extension keeps in step with a Hocuspocus
 * server and shares with the portal's editor over a channel.
 */
async function collaborate(browser, portals) {
  let steps = 0;
  const step = async (name, fn) => {
    await fn();
    steps++;
    console.log(`  ok  ${name}`);
  };
  const errors = [];
  const person = async (name, url) => {
    // A context of its own: separate storage, as a separate person's browser would have.
    const context = await browser.newContext({ viewport: { width: 1100, height: 800 } });
    // Runs in every frame, the sandboxed extension frames included, where storage is not available.
    await context.addInitScript((user) => {
      try {
        localStorage.setItem('sdux-demo-user', user);
      } catch {
        // an extension's frame
      }
    }, name);
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(`${name}: ${error.message}`));
    if (process.env.SDUX_E2E_CONSOLE) page.on('console', (message) => console.log(`   [${name} ${message.type()}] ${message.text().slice(0, 300)}`));
    await page.goto(`${url}notes`);
    return { page, main: page.locator('#main'), editor: page.locator('#main .ProseMirror[contenteditable="true"]'), close: () => context.close() };
  };
  /** Wait until an editor reads exactly this, leaving out the other people's cursor labels drawn inside it. */
  const reads = (who, text) =>
    who.page.waitForFunction((expected) => {
      const editor = document.querySelector('#main .ProseMirror')?.cloneNode(true);
      editor?.querySelectorAll('.collaboration-carets__caret').forEach((caret) => caret.remove());
      return editor?.textContent === expected;
    }, text);
  const ada = await person('Ada Lovelace', portals.react);
  const grace = await person('Grace Hopper', portals.react);

  await step('the editor is drawn by the portal, in a document that arrived over a channel', async () => {
    await ada.editor.waitFor();
    await grace.editor.waitFor();
    assert.equal(await ada.page.locator('[data-sdux-type="acme.rich-text"]').count(), 1);
    // The extension itself is still a hidden sandboxed frame: the editor is the portal's own.
    assert.equal(await ada.page.locator('iframe[data-sdux-extension="notes"]').getAttribute('sandbox'), 'allow-scripts');
  });

  await step('what one person types appears for the other', async () => {
    await ada.editor.click();
    await ada.page.keyboard.type('Hello from Ada');
    await reads(grace, 'Hello from Ada');
  });

  await step('both can type, and the edits merge', async () => {
    await grace.editor.click();
    await grace.page.keyboard.press('Control+End');
    await grace.page.keyboard.type(' and Grace');
    await reads(ada, 'Hello from Ada and Grace');
    await reads(grace, 'Hello from Ada and Grace');
  });

  await step('each sees where the other is', async () => {
    await ada.page.locator('.collaboration-carets__label', { hasText: 'Grace Hopper' }).waitFor();
    await ada.editor.click();
    await grace.page.locator('.collaboration-carets__label', { hasText: 'Ada Lovelace' }).waitFor();
  });

  await step('read-only parts of the page follow the document as it changes', async () => {
    await ada.main.getByText('5 words', { exact: true }).waitFor();
    await grace.main.getByText('5 words', { exact: true }).waitFor();
    await ada.main.getByRole('button', { name: 'Mark as reviewed' }).click();
    await grace.main.getByText('Reviewed', { exact: true }).waitFor();
    await grace.main.getByRole('button', { name: 'Reopen' }).waitFor();
    if (SHOTS) await grace.page.screenshot({ path: `${SHOTS}/collaboration.png` });
  });

  await step('a portal without the editor still shows the live summary', async () => {
    const reader = await person('Reader', portals.vanilla);
    await reader.main.getByText('This portal has no rich-text editor').waitFor();
    await reader.main.getByText('5 words', { exact: true }).waitFor();
    await reader.main.getByText('Reviewed', { exact: true }).waitFor();
    await grace.editor.click();
    await grace.page.keyboard.press('Control+End');
    await grace.page.keyboard.type(' together');
    await reader.main.getByText('6 words', { exact: true }).waitFor();
    await reader.close();
  });

  await step('someone who arrives later gets the document as it stands', async () => {
    await ada.page.reload();
    await reads(ada, 'Hello from Ada and Grace together');
    await ada.main.getByText('6 words', { exact: true }).waitFor();
  });

  assert.deepEqual(errors, [], 'a portal page threw');
  await ada.close();
  await grace.close();
  return steps;
}

async function walk(browser, portal, url, registry) {
  const server = { url };
  const steps = [];
  const step = async (name, fn) => {
    await fn();
    steps.push(name);
    console.log(`  ok  ${name}`);
  };

  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    // SDUX_E2E_CONSOLE=1 prints what the portal page logged, e.g. to look for framework warnings.
    if (process.env.SDUX_E2E_CONSOLE) page.on('console', (message) => console.log(`   [${message.type()}] ${message.text().slice(0, 300)}`));
    await page.goto(server.url);
    const main = page.locator('#main');
    // What the host did, as the developer tools recorded it. The portals keep no log of their own.
    const hostEvent = (text, timeout = 5_000) =>
      page.waitForFunction((part) => window.__SDUX_DEVTOOLS__.inspector.entries().some((entry) => entry.kind === 'event' && entry.summary.includes(part)), text, { timeout });
    /** Changes whenever the host emits an event: the newest one, and how often it has repeated. */
    const lastEvent = () =>
      page.evaluate(() => {
        const last = window.__SDUX_DEVTOOLS__.inspector.entries().filter((entry) => entry.kind === 'event').at(-1);
        return last ? `${last.seq}x${last.repeats ?? 1}` : 'none';
      });
    const open = (id) => page.locator(`[data-extension="${id}"] button`, { hasText: 'Open' }).click();
    const status = (id) => page.locator(`[data-extension="${id}"] .ext-status`);
    const shot = (name) => SHOTS && page.screenshot({ path: `${SHOTS}/${portal}-${name}.png` });

    await step('extension runs in a worker the portal started, from a sandboxed, hidden frame', async () => {
      await open('hello');
      await main.getByRole('heading', { name: 'Hello extension' }).waitFor();
      const frame = page.locator('iframe[data-sdux-extension="hello"]');
      assert.equal(await frame.getAttribute('sandbox'), 'allow-scripts');
      assert.equal(await frame.isVisible(), false);
      // The page in the frame is the portal's own; the extension is a script from another site, pinned by the registry.
      assert.equal(await frame.getAttribute('src'), null);
      const { script, integrity } = await page.evaluate(() => window.sduxHost.list().find(({ manifest }) => manifest.id === 'hello').manifest);
      assert.notEqual(new URL(script).origin, new URL(server.url).origin);
      assert.match(integrity, /^sha384-/);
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

    await step('the portal issues tokens for the audiences an extension is entitled to', async () => {
      await main.getByRole('button', { name: 'Token for my API' }).click();
      await main.getByText('Token for api://hello, issued to “hello”, valid for 5 more minutes.').waitFor();
      await main.getByRole('button', { name: 'Token for the directory' }).click();
      await main.getByText('Token for https://directory.example.com, issued to “hello”').waitFor();
    });

    await step('tabs are driven by the extension', async () => {
      await main.getByRole('tab', { name: 'Invoices' }).click();
      await main.getByRole('cell', { name: 'Contoso' }).waitFor();
      assert.equal(await main.getByRole('tab', { name: 'Invoices' }).getAttribute('aria-selected'), 'true');
      assert.equal(new URL(page.url()).pathname, '/hello/invoices');
    });

    await step('a route with a parameter renders the matching page', async () => {
      await main.getByRole('cell', { name: 'Contoso' }).click();
      await main.getByRole('heading', { name: 'Invoice INV-1002' }).waitFor();
      assert.equal(new URL(page.url()).pathname, '/hello/invoices/INV-1002');
      await page.waitForFunction(() => document.title.startsWith('Invoice INV-1002'));
      const back = main.getByRole('link', { name: '← All invoices' });
      assert.equal(await back.getAttribute('href'), '/hello/invoices'); // relative link resolved against the mount
    });

    await step('a partial from another extension is rendered in place and stays its own', async () => {
      const slot = main.locator('[data-sdux-id="customer"]');
      await slot.getByText('Contact: li@contoso.example').waitFor();
      await slot.getByText('Shown inside “hello”.', { exact: false }).waitFor();
      assert.equal(await status('customers').textContent(), 'active'); // loaded because it was embedded
      assert.equal(await page.locator('iframe[data-sdux-extension="customers"]').count(), 1);
      // Its button is handled by the customers extension and updates only its slot.
      await slot.getByRole('button', { name: 'Add note' }).click();
      await slot.getByRole('button', { name: 'Add note' }).click();
      await slot.getByText('Notes: 2').waitFor();
      await main.getByRole('heading', { name: 'Invoice INV-1002' }).waitFor();
      // Its links resolve against its own mount, not the embedder's.
      assert.equal(await slot.getByRole('link', { name: 'Open customer' }).getAttribute('href'), '/customers/customers/contoso');
      await shot('partial');
    });

    await step('a dialog asks a question in the portal’s frame and returns the answer', async () => {
      await main.getByRole('button', { name: 'Void invoice' }).click();
      const dialog = page.locator('dialog.overlay[open]');
      await dialog.getByText('Void invoice INV-1002? This cannot be undone.').waitFor();
      assert.equal(await dialog.locator('.overlay-title').textContent(), 'Void invoice');
      assert.equal(await dialog.locator('.overlay-from').textContent(), 'from Hello'); // drawn by the portal
      // Escape is the portal's to handle: the extension is told it was dismissed and does nothing.
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
      await main.getByText('This invoice is open.').waitFor();
      // A component the portal defined itself, drawn by whichever portal this is.
      assert.equal(await main.locator('[data-sdux-id="invoice-badge"].badge.good').textContent(), 'Open');

      await main.getByRole('button', { name: 'Void invoice' }).click();
      await page.locator('dialog.overlay[open]').getByRole('button', { name: 'Void it' }).click();
      await main.getByText('This invoice is void.').waitFor();
      assert.equal(await main.locator('[data-sdux-id="invoice-badge"].badge.bad').textContent(), 'Void');
      assert.equal(await page.locator('dialog.overlay').count(), 0);
    });

    await step('an aside shows another extension’s partial beside a page that stays usable', async () => {
      await main.getByRole('button', { name: 'Customer details' }).click();
      const aside = page.locator('aside.overlay');
      await aside.getByText('Contact: li@contoso.example').waitFor();
      assert.equal(await aside.locator('.overlay-from').textContent(), 'from Customers');
      // Its button goes to the customers extension. The card is a live view, so the copy in the
      // page behind follows the one in the aside.
      const slot = main.locator('[data-sdux-id="customer"]');
      await aside.getByRole('button', { name: 'Add note' }).click();
      await aside.getByText('Notes: 3').waitFor();
      await slot.getByText('Notes: 3').waitFor();
      // The page behind is still usable, and the aside follows it in turn.
      await slot.getByRole('button', { name: 'Add note' }).click();
      await slot.getByText('Notes: 4').waitFor();
      await aside.getByText('Notes: 4').waitFor();
      // State made inside the partial handler belongs to one copy: the details open here only.
      await aside.getByRole('button', { name: 'Show details' }).click();
      await aside.getByText('Customer since 2021.').waitFor();
      await aside.getByRole('button', { name: 'Hide details' }).waitFor();
      assert.equal(await slot.getByText('Customer since 2021.').count(), 0);
      assert.equal(await slot.getByRole('button', { name: 'Show details' }).count(), 1);
      await shot('aside');
      // Only one aside at a time in this portal.
      await main.getByRole('button', { name: 'Customer details' }).click();
      await hostEvent('sdux.open refused: Too many open');
      await aside.getByRole('button', { name: 'Close' }).click();
      await aside.waitFor({ state: 'detached' });
    });

    await step('back and forward are routed to the extension', async () => {
      await page.goBack();
      await main.getByRole('cell', { name: 'Contoso' }).waitFor();
      await page.goForward();
      await main.getByRole('heading', { name: 'Invoice INV-1002' }).waitFor();
      await main.getByRole('link', { name: '← All invoices' }).click();
      await main.getByRole('cell', { name: 'Contoso' }).waitFor();
    });

    await step('form validates in the portal before the extension is asked', async () => {
      await main.getByRole('tab', { name: 'Settings' }).click();
      await main.getByLabel('Name').waitFor();
      const before = await lastEvent();
      await main.getByRole('button', { name: 'Save' }).click();
      await main.locator('.field', { hasText: 'Name' }).getByText('This field is required').waitFor();
      await main.locator('.field', { hasText: 'Email' }).getByText('This field is required').waitFor();
      assert.equal(await lastEvent(), before, 'an invalid submit must not reach the extension');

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
      const before = await lastEvent();
      await main.getByLabel('Plan').selectOption('team');
      await team.waitFor();
      assert.equal(await lastEvent(), before);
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

    await step('a button inside a form sees the current values without submitting', async () => {
      await main.getByRole('button', { name: 'Check name' }).click();
      await main.getByText('“Grace” is available.').waitFor();
      assert.equal(await main.locator('[aria-invalid="true"]').count(), 0);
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
        ['Embed customers', /Embedding without a grant: refused \(-32001\)/],
        ['Take a token', /Token it never declared: refused \(-32001\)/],
        ['Open their dialog', /Dialog showing another extension’s partial: refused \(-32001\)/],
        ['Bad props', /Component that breaks its contract: refused \(-32002\) sdux.button: prop "label" must be a string/],
        ['Huge tree', /Oversized tree: refused \(-32002\)/],
      ]) {
        await main.getByRole('button', { name: button, exact: true }).click();
        await result.filter({ hasText: expected }).waitFor();
      }
      assert.equal(await main.locator('a[href^="javascript"]').count(), 0);
    });

    await step('an extension given as a script is started in a worker by the portal, under its network policy', async () => {
      const frame = page.locator('iframe[data-sdux-extension="rogue"]');
      // The page in the frame is the portal's own; the extension supplied only a script.
      assert.equal(await frame.getAttribute('src'), null);
      assert.equal(await frame.getAttribute('sandbox'), 'allow-scripts');
      const bootstrap = await frame.getAttribute('srcdoc');
      assert.match(bootstrap, /Content-Security-Policy/);
      assert.match(bootstrap, /connect-src http:\/\/127\.0\.0\.1:\d+"/);
      // The browser, not the host, stops it calling anywhere else.
      await main.getByRole('button', { name: 'Call the portal’s site' }).click();
      await main.getByText('Network: its own site answered; the portal\'s site was blocked').waitFor();
      // A script that is not the one the portal was told to expect is never started.
      const refused = await page.evaluate(async () => {
        const script = window.sduxHost.list().find(({ manifest }) => manifest.id === 'rogue').manifest.script;
        window.sduxHost.register({ id: 'tampered', script, integrity: 'sha384-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' });
        const outcome = await window.sduxHost.load('tampered').then(() => 'started', (error) => error.message);
        window.sduxHost.unregister('tampered');
        return outcome;
      });
      assert.match(refused, /Extension "tampered" could not be started/);
      // Nor does the portal take an extension that brings a page of its own: it has not said it allows them.
      const paged = await page.evaluate(() => {
        try {
          window.sduxHost.register({ id: 'paged', entry: 'https://paged.example.com/' });
          return 'registered';
        } catch (error) {
          return error.message;
        }
      });
      assert.match(paged, /has an entry page; this portal runs extensions from a script, in a worker/);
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
      await hostEvent('rogue: failed (unresponsive)', 15_000);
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

    await step('the developer tools show the extensions and can load and unload them', async () => {
      const tools = page.locator('[data-sdux-devtools]');
      const card = (id) => tools.locator(`.card[data-id="${id}"]`);
      await tools.locator('.launcher').click();
      await tools.locator('.panel').waitFor();
      assert.equal(await tools.locator('.card').count(), await page.locator('#nav [data-extension]').count());
      // The same status the portal's own list shows, without the portal having wired anything.
      assert.equal(await card('rogue').locator('.badge').first().textContent(), 'failed');
      // `customers` is running, from the partials it served earlier.
      await card('customers').getByRole('button', { name: 'Unload' }).click();
      await card('customers').locator('.badge[data-status="unloaded"]').waitFor();
      await card('customers').getByRole('button', { name: 'Load', exact: true }).click();
      await card('customers').locator('.badge[data-status="active"]').waitFor();
      // One frame: the old one is given a moment to shut down, then removed.
      await page.waitForFunction(() => document.querySelectorAll('iframe[data-sdux-extension="customers"]').length === 1);
      await shot('devtools');
    });

    await step('the developer tools list events, messages, trees and what the portal offers', async () => {
      const tools = page.locator('[data-sdux-devtools]');
      const tab = (name) => tools.getByRole('tab', { name }).click();
      await tab('Events');
      await tools.locator('ol.log .what', { hasText: 'customers: active' }).first().waitFor();
      await tools.locator('ol.log li[data-level="error"]', { hasText: 'rogue: failed (unresponsive)' }).first().waitFor();
      await tab('Messages');
      await tools.locator('ol.log .what', { hasText: 'customers → host: sdux.handshake' }).first().click();
      await tools.locator('ol.log pre', { hasText: '"protocolVersion"' }).waitFor();
      await tab('Portal');
      await tools.locator('.chip', { hasText: 'sdux.button v1' }).waitFor();
      await tools.locator('.chip', { hasText: 'portal.getUser' }).waitFor();
      await tab('Extensions');
      await tools.locator('.card[data-id="customers"]').getByRole('button', { name: 'Unload' }).click();
      await page.waitForFunction(() => !document.querySelector('iframe[data-sdux-extension="customers"]'));
      await tools.getByRole('button', { name: 'Close developer tools' }).click();
      await tools.locator('.launcher').waitFor();
    });

    await step('the developer tools dock to either edge and resize along it', async () => {
      const tools = page.locator('[data-sdux-devtools]');
      const panel = tools.locator('.panel');
      const box = async () => (await panel.boundingBox());
      const drag = async (dx, dy) => {
        const edge = await tools.locator('.resizer').boundingBox();
        const x = edge.x + edge.width / 2;
        const y = edge.y + edge.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + dx, y + dy, { steps: 4 });
        await page.mouse.up();
      };
      await tools.locator('.launcher').click();
      await tools.getByRole('button', { name: 'Dock to bottom' }).click();
      const bottom = await box();
      await drag(60, -100); // up: taller, and no wider
      const taller = await box();
      assert.equal(Math.round(taller.height - bottom.height), 100);
      assert.equal(taller.width, bottom.width);
      // Room is made below the page too: it can be scrolled clear of the panel.
      assert.equal(await page.evaluate(() => document.documentElement.style.paddingBottom), `${Math.round(taller.height)}px`);
      await shot('devtools-bottom');

      await tools.getByRole('button', { name: 'Dock to right' }).click();
      assert.equal(await tools.getByRole('button', { name: 'Dock to right' }).getAttribute('aria-pressed'), 'true');
      const right = await box();
      await drag(-120, 60); // left: wider, and no taller
      const wider = await box();
      assert.equal(Math.round(wider.width - right.width), 120);
      assert.equal(wider.height, right.height);
      // The page makes room: it ends where the panel begins, until that is turned off.
      const pageRight = async () => { const box = await page.locator('.shell').boundingBox(); return Math.round(box.x + box.width); };
      assert.equal(await pageRight(), Math.round(wider.x));
      await shot('devtools-right');
      await tools.getByRole('button', { name: 'Make room for the panel' }).click();
      assert.equal(await pageRight(), page.viewportSize().width);
      await shot('devtools-right-over');
      await tools.getByRole('button', { name: 'Make room for the panel' }).click();
      assert.equal(await pageRight(), Math.round(wider.x));
      await tools.locator('.resizer').dblclick();
      assert.equal((await box()).width, right.width);

      // Each edge keeps its own size.
      await tools.getByRole('button', { name: 'Dock to bottom' }).click();
      assert.equal((await box()).height, taller.height);
      await tools.locator('.resizer').dblclick();
      await tools.getByRole('button', { name: 'Close developer tools' }).click();
      await tools.locator('.launcher').waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.style.paddingBottom), '');
    });

    await step('the portal has the extensions its registry lists, and follows the registry when it changes', async () => {
      const listed = async () => (await (await fetch(`${registry}/registry.json`)).json());
      const registered = () => page.evaluate(() => window.sduxHost.list().map(({ manifest }) => manifest.id));
      const document = await listed();
      assert.equal(document.sdux, 'registry');
      assert.equal(document.v, 1);
      assert.deepEqual(await registered(), document.extensions.map(({ id }) => id));
      // Every one is a script pinned to the file the registry hashed; none brings a page of its own.
      assert.ok(document.extensions.every(({ script, entry, integrity }) => script && !entry && /^sha384-/.test(integrity)));
      // Somebody changes the registry elsewhere. The portal takes it on when it next looks, without a reload.
      await fetch(`${registry}/applications/access`, { method: 'PUT' });
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await page.locator('[data-extension="access"]').waitFor();
      await page.getByRole('button', { name: 'Remove Access control' }).waitFor();
      await fetch(`${registry}/applications/access`, { method: 'DELETE' });
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await page.locator('[data-extension="access"]').waitFor({ state: 'detached' });
      assert.deepEqual(await registered(), document.extensions.map(({ id }) => id));
    });

    await step('an application is added from the catalogue while the portal runs', async () => {
      const crumbs = () => page.locator('#breadcrumbs li').allTextContents();
      // Nobody owns this address yet.
      await page.goto(`${server.url}storage/instances/media`);
      await main.getByText('Nothing lives at /storage/instances/media.').waitFor();
      assert.equal(await page.locator('[data-extension="storage"]').count(), 0);
      // Adding its owner is enough: the page the portal is already on is delivered to it.
      await page.getByRole('button', { name: 'Add Storage accounts' }).click();
      await main.getByRole('heading', { name: 'media', level: 1 }).waitFor();
      await main.getByText('Replication: GRS').waitFor();
      await page.waitForFunction(() => document.title.startsWith('media'));
      assert.deepEqual(await crumbs(), ['Home', 'Storage accounts', 'media']);
      await shot('page');
    });

    await step('a side menu is links: each item is a page with its own address and trail', async () => {
      const item = (name) => main.getByRole('navigation', { name: 'Storage account' }).getByRole('link', { name });
      assert.equal(await item('Overview').getAttribute('aria-current'), 'page');
      await item('Configuration').click();
      await main.getByLabel('Replication').waitFor();
      assert.equal(await page.locator('#location').textContent(), '/storage/instances/media/configuration');
      assert.equal(await item('Configuration').getAttribute('aria-current'), 'page');
      assert.equal(await item('Overview').getAttribute('aria-current'), null);
      assert.deepEqual(await page.locator('#breadcrumbs li').allTextContents(), ['Home', 'Storage accounts', 'media', 'Configuration']);

      // Configuration is saved for this instance and no other.
      await main.getByLabel('Replication').selectOption('LRS');
      await main.getByLabel('Allow public access').uncheck();
      await main.getByRole('button', { name: 'Save' }).click();
      await page.locator('.toast', { hasText: 'Saved configuration for media' }).waitFor();
      await page.goBack();
      await main.getByText('Replication: LRS').waitFor();
      // The trail is links too, up to the application's first page.
      await page.locator('#breadcrumbs').getByRole('link', { name: 'Storage accounts' }).click();
      await main.getByRole('cell', { name: 'backups' }).click();
      await main.getByText('Replication: ZRS').waitFor();
      assert.deepEqual(await page.locator('#breadcrumbs li').allTextContents(), ['Home', 'Storage accounts', 'backups']);
    });

    await step('a menu item can be another application\'s partial, once that application is there', async () => {
      const item = (name) => main.getByRole('navigation', { name: 'Storage account' }).getByRole('link', { name });
      await item('Access control').click();
      await main.getByText('Access control is not available').waitFor();
      await page.getByRole('button', { name: 'Add Access control' }).click();
      // Storage hears that it came, and puts its card in the page without anyone asking.
      await main.getByText('For account “backups”, shown inside “storage”.').waitFor();
      assert.equal(await status('access').textContent(), 'active');
      await shot('page-partial');
    });

    await step('an extension asks the portal for people, and gets only the ones the user picked', async () => {
      // The same extension in both portals. One answers with a dialog, the other with an aside.
      const picker = page.locator(`${portal === 'react' ? 'dialog' : 'aside'}[data-ask="lookupIdentities"]`);
      const add = main.getByRole('button', { name: 'Add people' });
      await add.click();
      assert.equal(await picker.locator('.overlay-from').textContent(), 'for Access control'); // the portal's own record of who asked
      await picker.getByText('Access control says: “Choose who can read account backups”').waitFor();
      assert.equal(await picker.getByLabel('Nightly backup').count(), 0); // a service, and it asked for people and groups
      await shot('picker');

      // Cancelling changes nothing. Waiting past the ten seconds any other call may take does not either.
      const started = Date.now();
      if (portal === 'vanilla') await page.waitForTimeout(11_000);
      await page.keyboard.press('Escape');
      await picker.waitFor({ state: 'detached' });
      assert.equal(await main.getByRole('row').count(), 2);

      await add.click();
      await picker.getByLabel('Search the directory').fill('gra');
      await picker.getByLabel('Alan Turing').waitFor({ state: 'detached' });
      await picker.getByLabel('Grace Hopper').check();
      await picker.getByLabel('Search the directory').fill('');
      await picker.getByLabel('Platform team').check();
      if (portal === 'react') await page.waitForTimeout(11_000);
      assert.ok(Date.now() - started > 10_000);
      await picker.getByRole('button', { name: 'Choose 2' }).click();
      await main.getByRole('cell', { name: 'Grace Hopper' }).waitFor();
      await main.getByRole('cell', { name: 'Platform team' }).waitFor();
      assert.equal(await picker.count(), 0);

      // Leaving the page takes the picker with it.
      await add.click();
      await picker.waitFor();
      await page.evaluate(() => history.back());
      await picker.waitFor({ state: 'detached' });
      await page.goForward();
      await add.waitFor();
      assert.equal(await main.getByRole('row').count(), 4);
    });

    await step('a page of another application is reached by the name its owner gave it', async () => {
      // Access control knows the account only by its owner, type and id. Its link names those, not a URL.
      await open('access');
      const link = main.getByRole('link', { name: 'account “backups”: 3 assignments' });
      assert.equal(new URL(await link.getAttribute('href'), server.url).pathname, '/storage/instances/backups/access');
      await link.click();
      await main.getByText('For account “backups”, shown inside “storage”.').waitFor();
      assert.equal(await page.locator('#location').textContent(), '/storage/instances/backups/access');
      // The portal can do the same from its own code.
      const found = await page.evaluate(() => window.sduxHost.findLink({ extension: 'storage', type: 'account', params: { id: 'media' } }));
      assert.equal(found.url, '/storage/instances/media');
    });

    await step('the portal draws pages that are missing, not allowed or failed, with the owner\'s own words', async () => {
      const outcome = (kind) => main.locator(`[data-outcome="${kind}"]`);
      // Not found, with a reason only the extension knows.
      await page.goto(`${server.url}storage/instances/nope`);
      await outcome('notFound').getByText('Page not found').waitFor();
      await outcome('notFound').getByText('There is no storage account called “nope”. It may have been deleted.').waitFor();
      // Not allowed.
      await open('storage');
      await main.getByRole('cell', { name: 'payroll' }).click();
      await outcome('forbidden').getByText('You do not have access to this page').waitFor();
      await outcome('forbidden').getByText('Only the finance team can open “payroll”.').waitFor();
      // Failed: the portal offers to try again, and the second time it works.
      await page.goBack();
      await main.getByRole('cell', { name: 'archive' }).click();
      await outcome('error').getByText('The Southeast Asia region did not answer in time.').waitFor();
      await shot('outcome-error');
      await outcome('error').getByRole('button', { name: 'Try again' }).click();
      await main.getByRole('heading', { name: 'archive', level: 1 }).waitFor();
      assert.equal(await outcome('error').count(), 0);
      // A partial that may not be seen says so in place, and the page around it stands.
      await page.goto(`${server.url}storage/instances/logs/access`);
      await main.getByRole('heading', { name: 'logs', level: 1 }).waitFor();
      await main.locator('.partial [data-status="forbidden"]').getByText('Only an owner can see who has access to “logs”.').waitFor();
    });

    await step('a page of an application that is not there is text, and going there ends on the portal\'s not-found page', async () => {
      await open('access');
      await main.getByText('An invoice from an application that is not installed').waitFor();
      assert.equal(await main.getByRole('link', { name: 'An invoice from an application that is not installed' }).count(), 0);
      await main.getByRole('button', { name: 'Open it anyway' }).click();
      await main.locator('[data-outcome="notFound"]').getByText('“billing” is not available').waitFor();
      await shot('outcome-link');
      // It has no URL of its own, so the address stays; it is still a step in history, and Back leaves it.
      assert.equal(new URL(page.url()).pathname, '/access');
      await page.goBack();
      await main.getByRole('heading', { name: 'Access control' }).waitFor();
      // A mistyped address is the same page, and keeps what was typed.
      await page.goto(`${server.url}storage/instnaces/media`);
      await main.locator('[data-outcome="notFound"]').getByText('Nothing lives at /storage/instnaces/media.').waitFor();
      assert.equal(new URL(page.url()).pathname, '/storage/instnaces/media');
    });

    await step('a wiki page mentions a ticket: text, a link once ticketing is there, and text again', async () => {
      const mention = main.getByRole('link', { name: 'TICK-42' });
      await page.getByRole('button', { name: 'Add Wiki' }).click();
      await open('wiki');
      await main.getByText('TICK-42').waitFor();
      await main.getByText('To report a problem, write to').waitFor();
      assert.equal(await mention.count(), 0);
      await shot('wiki-text');
      // Nobody opens ticketing or reloads the page: the portal asks it, and the page follows.
      await page.getByRole('button', { name: 'Add Ticketing' }).click();
      await mention.waitFor();
      await main.getByRole('link', { name: 'Report a problem with this release' }).waitFor();
      await shot('wiki-link');
      assert.equal(new URL(await mention.getAttribute('href'), server.url).pathname, '/ticketing/projects/web/tickets/TICK-42');
      await mention.click();
      await main.getByText('Fixed by the next release.').waitFor();
      assert.equal(new URL(page.url()).search, '?tab=comments');
      await page.goBack();
      await main.getByRole('link', { name: 'Report a problem with this release' }).click();
      assert.equal(await main.getByLabel('Title').inputValue(), 'Problem with the release');

      // The same people as in the picker, in the form itself: the portal draws the field and searches the directory.
      const assignee = main.getByRole('combobox', { name: 'Assign to' });
      await assignee.fill('hopper');
      await main.getByRole('option', { name: 'Grace Hopper' }).waitFor();
      assert.equal(await main.getByRole('option').count(), 1);
      await shot('identity-input');
      await assignee.press('Enter');
      await main.locator('[data-identity="u-grace"]').waitFor();
      // One person only: choosing another takes the place of the first.
      await assignee.fill('ada');
      await main.getByRole('option', { name: 'Ada Lovelace' }).click();
      await main.locator('[data-identity="u-ada"]').waitFor();
      assert.equal(await main.locator('[data-identity]').count(), 1);
      await main.getByRole('button', { name: 'Create' }).click();
      await page.locator('.toast', { hasText: 'Ticket created for Ada Lovelace' }).waitFor();
      await page.goBack();
      await mention.waitFor();
    });

    await step('one extension asks another, which asks the portal in turn', async () => {
      const mention = main.getByRole('link', { name: 'TICK-42' });
      const ask = main.getByRole('button', { name: 'Mention a ticket' });
      const dialog = page.locator('dialog[data-overlay="dialog"]');
      const people = page.locator('[data-ask="lookupIdentities"]');
      await page.locator('[data-extension="ticketing"]').getByRole('button', { name: 'Unload' }).click();
      await ask.click(); // ticketing is not running: being asked starts it
      await dialog.getByRole('button', { name: 'TICK-43' }).waitFor();
      assert.equal(await dialog.locator('.overlay-title').textContent(), 'Choose a ticket');
      assert.equal(await dialog.locator('.overlay-from').textContent(), 'from Ticketing');
      await shot('ask-extension');
      await dialog.getByRole('button', { name: 'TICK-43' }).click();
      await main.getByRole('link', { name: 'Dates are shown in the wrong order' }).waitFor();
      assert.equal(await dialog.count(), 0);

      // Creating one instead. Its form asks the portal for a person, above the dialog it is in.
      await ask.click();
      await dialog.getByRole('button', { name: 'New ticket' }).click();
      await dialog.getByLabel('Title').fill('Typo in the notes');
      const assign = dialog.getByRole('button', { name: 'Choose an assignee' });
      await assign.click();
      assert.equal(await people.locator('.overlay-from').textContent(), 'for Ticketing');
      await shot('ask-nested');
      await page.keyboard.press('Escape'); // closes the picker, and not the form under it
      await people.waitFor({ state: 'detached' });
      await assign.click();
      await people.getByLabel('Grace Hopper').check();
      await people.getByRole('button', { name: 'Choose 1' }).click();
      await dialog.getByText('Assigned to: Grace Hopper').waitFor();
      await dialog.getByRole('button', { name: 'Create and choose' }).click();
      await main.getByRole('link', { name: 'Typo in the notes' }).click();
      await main.getByText('Assigned to: Grace Hopper').waitFor();
      await page.goBack();

      // Leaving the page takes the whole pile with it.
      await ask.click();
      await dialog.getByRole('button', { name: 'New ticket' }).click();
      await assign.click();
      await people.waitFor();
      await page.evaluate(() => history.back());
      await dialog.waitFor({ state: 'detached' });
      await people.waitFor({ state: 'detached' });
      await page.goForward();
      await mention.waitFor();
      await page.getByRole('button', { name: 'Remove Ticketing' }).click();
      await ask.waitFor({ state: 'detached' });
      await mention.waitFor({ state: 'detached' });
      await main.getByText('TICK-42').waitFor();
      await main.getByText('To report a problem, write to').waitFor();
      await page.getByRole('button', { name: 'Remove Wiki' }).click();
      await page.locator('[data-extension="wiki"]').waitFor({ state: 'detached' });
    });

    await step('a profile the registry offers this user is chosen in the developer tools, and nobody gets one they were not sent', async () => {
      const tools = page.locator('[data-sdux-devtools]');
      const entry = async (user) => (await (await fetch(`${registry}/registry.json${user ? `?user=${user}` : ''}`)).json()).extensions.find(({ id }) => id === 'storage');
      // The registry decides who is offered what: this portal's user gets a second version, pinned like the first. A guest gets no choice.
      const offered = await entry('ada');
      assert.deepEqual(Object.keys(offered.profiles), ['canary', 'local']);
      // The local one is an address on the developer's own machine, fixed by the registry and not pinned to a file.
      assert.equal(new URL(offered.profiles.local.script).hostname, '127.0.0.1');
      assert.equal(offered.profiles.local.integrity, null);
      assert.match(offered.profiles.canary.integrity, /^sha384-/);
      assert.notEqual(offered.profiles.canary.integrity, offered.integrity);
      assert.equal((await entry('guest')).profiles, undefined);
      assert.equal((await entry()).profiles, undefined);

      await page.goto(`${server.url}storage`);
      await main.getByRole('heading', { name: 'Storage accounts', level: 1 }).waitFor();
      assert.equal(await main.getByText('Canary build').count(), 0);
      assert.equal(await page.locator('#profile-banner').isVisible(), false);

      if (!(await tools.locator('.panel').isVisible())) await tools.locator('.launcher').click();
      await tools.locator('[data-tab="profiles"]').click();
      // Only extensions with a choice are listed, and only what was offered.
      assert.deepEqual(await tools.locator('[data-profiles]').evaluateAll((cards) => cards.map((card) => card.dataset.profiles)), ['storage']);
      assert.deepEqual(await tools.locator('[data-profiles="storage"] .option').evaluateAll((options) => options.map((option) => option.dataset.profile)), ['', 'canary', 'local']);
      await tools.locator('[data-profiles="storage"] .option[data-profile="canary"] input').check();
      // The extension is replaced where it stands, and the page the user is on is drawn by the new one.
      await main.getByText('Canary build').waitFor();
      const running = () => page.evaluate(() => window.sduxHost.list().find(({ manifest }) => manifest.id === 'storage').manifest);
      assert.equal((await running()).profile, 'canary');
      assert.equal((await running()).script, offered.profiles.canary.script);
      // The portal says so on every page.
      await page.locator('#profile-banner').getByText('Storage accounts is running from its “canary” profile').waitFor();
      await shot('profiles');
      // The choice lasts as long as the tab.
      await page.reload();
      await main.getByText('Canary build').waitFor();
      await page.locator('#profile-banner').waitFor();
      // A page cannot run a profile it was not sent, whatever it asks for or has stored.
      await page.evaluate(() => sessionStorage.setItem('sdux.profiles', JSON.stringify({ storage: 'canary', hello: 'local' })));
      await page.reload();
      await main.getByText('Canary build').waitFor();
      assert.equal(await page.evaluate(() => window.sduxHost.list().find(({ manifest }) => manifest.id === 'hello').manifest.profile), undefined);
      // And back, from the portal's own banner.
      await page.locator('#profile-banner').getByRole('button', { name: 'Back to defaults' }).click();
      await main.getByRole('heading', { name: 'Storage accounts', level: 1 }).waitFor();
      await page.waitForFunction(() => !document.body.textContent.includes('Canary build'));
      assert.equal((await running()).profile, undefined);
      assert.equal(await page.locator('#profile-banner').isVisible(), false);
    });

    await step('what was added survives a reload, and can be taken away again', async () => {
      await page.goto(`${server.url}storage/instances/backups/access`);
      await page.reload();
      await main.getByText('For account “backups”, shown inside “storage”.').waitFor();
      await page.getByRole('button', { name: 'Remove Storage accounts' }).click();
      await main.getByText('Nothing lives at /storage/instances/backups/access.').waitFor();
      assert.equal(await page.locator('[data-extension="storage"]').count(), 0);
      await page.waitForFunction(() => !document.querySelector('iframe[data-sdux-extension="storage"]'));
      assert.deepEqual(await page.locator('#breadcrumbs li').allTextContents(), ['Home']);
      await page.getByRole('button', { name: 'Remove Access control' }).click();
      await page.getByRole('button', { name: 'Add Access control' }).waitFor();
    });

    await step('a deep link loads the owning extension and only that one', async () => {
      const fresh = await browser.newPage();
      await fresh.goto(`${server.url}hello/invoices/INV-1003`);
      await fresh.locator('#main').getByRole('heading', { name: 'Invoice INV-1003' }).waitFor();
      assert.equal(await fresh.locator('[data-extension="rogue"] .ext-status').textContent(), 'registered');
      await fresh.goto(`${server.url}hello/invoices/NOPE`);
      await fresh.locator('#main').getByText('Nothing lives at /hello/invoices/NOPE.').waitFor();
      await fresh.goto(`${server.url}elsewhere`);
      await fresh.locator('#main').getByText('Nothing lives at /elsewhere.').waitFor();
      await fresh.close();
    });

    assert.deepEqual(errors, [], 'the portal page threw');
    await page.close();
    return steps.length;
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
