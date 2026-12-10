// Drives J1, J2 and J3 through the M2 client (mock backend) in Chrome, at
// 375px and 1280px, saving a screenshot of every UI state and failing on any
// console error or uncaught exception.
//
//   npm run serve:static   (in another terminal)
//   npm run capture:m2
//
// Output: evidence/ui/m2-<width>-<nn>-<state>.png
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const outDir = path.join(root, 'evidence/ui');
await mkdir(outDir, { recursive: true });

const browser = await chromium.launch({ channel: 'chrome' });
const problems = [];
const axeReport = {};

async function run(width) {
  const context = await browser.newContext({
    viewport: { width, height: width < 600 ? 812 : 900 },
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => problems.push(`[${width}] pageerror: ${error.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(`[${width}] console: ${msg.text()}`);
  });

  let step = 0;
  const shot = async (name) => {
    const file = path.join(outDir, `m2-${width}-${String(++step).padStart(2, '0')}-${name}.png`);
    await page.evaluate(() => globalThis.scrollTo(0, 0)); // sticky header would otherwise float mid-page
    await page.screenshot({ path: file, fullPage: true, animations: 'disabled' });
    // Accessibility scan of the same state (WCAG 2.2 AA).
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
      .analyze();
    axeReport[path.basename(file, '.png')] = violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.map((n) => n.target.join(' ')),
    }));
    console.log(`  ${path.relative(root, file)}  (axe: ${violations.length})`);
  };
  // Wait until main.js has attached the page's handlers (body[data-ready]).
  const ready = () => page.locator('body[data-ready="true"]').waitFor({ state: 'attached' });
  const signIn = async (username, password = 'demo') => {
    await page.getByLabel('Username').fill(username);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
  };

  try {
    // --- Sign in -----------------------------------------------------------
    await page.goto(`${BASE}/index.html?status=open`);
    await ready();
    await expect(page).toHaveURL(/login\.html\?next=/);
    await ready();
    await signIn('sara', 'wrong');
    await expect(page.getByRole('alert')).toContainText('incorrect');
    await shot('login-error');
    await signIn('sara');
    await expect(page).toHaveURL(/index\.html\?status=open$/);
    await ready();

    // --- J1: browse, search, filter, empty, back ---------------------------
    const count = page.locator('[data-region="result-count"]');
    await expect(count).toHaveText('Showing 4 incidents · 1 filter active');
    await page.goto(`${BASE}/index.html`);
    await ready();
    await expect(count).toHaveText('Showing 10 incidents');
    // Regression check for defect M2-1: the service select must list every service.
    await expect(page.locator('#filter-service optgroup')).toHaveCount(3);
    await expect(page.locator('#filter-service option')).toHaveCount(9);
    await shot('j1-list');

    await page.getByLabel('Search').fill('timeout');
    await page.getByLabel('Service', { exact: true }).selectOption('payments-api');
    await page.getByLabel('Status').selectOption('open');
    await expect(count).toHaveText('Showing 1 incident · 3 filters active');
    await expect(page).toHaveURL(/q=timeout&service=payments-api&status=open/);
    await shot('j1-filtered');

    await page.getByLabel('Search').fill('no-such-problem');
    await expect(page.getByText('No incidents match these filters')).toBeVisible();
    await shot('j1-empty');

    await page.goBack(); // URL before the service filter was added → state follows it
    await expect(page.getByLabel('Service', { exact: true })).toHaveValue('payments-api');
    await page.getByRole('link', { name: 'Clear', exact: true }).click();
    await expect(count).toHaveText('Showing 10 incidents');

    await page.getByRole('link', { name: 'Payments API timeouts on card authorisation' }).click();
    await ready();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'Payments API timeouts on card authorisation',
    );
    await shot('j1-detail-as-reporter');

    await page.getByRole('link', { name: 'Services' }).first().click();
    await ready();
    await expect(page.locator('[data-region="service-grid"] .service-card')).toHaveCount(8);
    await shot('services-before');

    // --- J2: report, client validation, duplicate hint, confirmation -------
    await page.getByRole('link', { name: 'Report', exact: true }).click();
    await ready();
    await expect(page.locator('#report-service option')).toHaveCount(9); // defect M2-1
    await page.getByRole('button', { name: 'Report incident' }).click();
    await expect(page.locator('[data-region="error-summary"]')).toBeFocused();
    await shot('j2-errors');

    await page.getByLabel('Service', { exact: true }).selectOption('payments-api');
    await expect(page.locator('[data-region="duplicate-hint"]')).toBeVisible();
    await page.getByLabel(/SEV1/).check();
    await page.getByLabel('Title').fill('Refunds fail with 500 errors');
    await page.getByLabel('Impact').fill('Refunds fail for all customers.');
    const started = new Date(Date.now() - 20 * 60_000);
    const pad = (n) => String(n).padStart(2, '0');
    await page
      .getByLabel('Start time')
      .fill(
        `${started.getFullYear()}-${pad(started.getMonth() + 1)}-${pad(started.getDate())}T${pad(started.getHours())}:${pad(started.getMinutes())}`,
      );
    await page.getByRole('button', { name: 'Report incident' }).click();
    await expect(page.locator('[data-region="error-summary"]')).toContainText(
      'SEV1 reports need at least 50',
    );
    await shot('j2-sev1-rule');

    await page
      .getByLabel('Impact')
      .fill(
        'Every refund request from the support console fails with HTTP 500; customers waiting on refunds are affected.',
      );
    await expect(page.locator('[data-region="error-summary"]')).toBeHidden();
    await page.getByRole('button', { name: 'Report incident' }).click();
    await expect(page.locator('[data-region="report-success"]')).toBeFocused();
    await expect(page.locator('[data-region="report-success"]')).toContainText('INC-0011 reported');
    await shot('j2-created');

    await page.getByRole('link', { name: 'Services' }).first().click();
    await ready();
    await expect(
      page.locator('.service-card', { hasText: 'Payments API' }).getByText('Major outage'),
    ).toBeVisible();
    await shot('services-after-report');

    // --- J3: respond as the owning team --------------------------------------
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/login\.html/);
    await ready();
    await signIn('omar');
    await expect(page).toHaveURL(/index\.html/);
    await page.goto(`${BASE}/incident.html?id=11`);
    await ready();
    await expect(page.getByRole('button', { name: 'Acknowledge incident' })).toBeVisible();
    await shot('j3-triggered');

    await page.getByRole('button', { name: 'Acknowledge incident' }).click();
    await expect(page.locator('.incident-header')).toContainText('Acknowledged');
    await page.getByLabel(/Resolved/).check();
    await page.getByRole('button', { name: 'Resolve incident' }).click();
    await expect(
      page.getByText('Enter a resolution summary to resolve the incident.'),
    ).toBeVisible();
    await shot('j3-resolve-needs-summary');

    await page.getByLabel(/Mitigated/).check();
    await page.getByLabel('Note').fill('Disabled the refund batch job; manual refunds working.');
    await page.getByRole('button', { name: 'Mark as mitigated' }).click();
    await expect(page.locator('.incident-header')).toContainText('Mitigated');

    await page
      .getByLabel('Resolution summary')
      .fill('Fixed the refund service database credentials.');
    await page.getByRole('button', { name: 'Resolve incident' }).click();
    await expect(page.locator('.incident-header')).toContainText('Resolved');
    await expect(page.locator('.timeline__item')).toHaveCount(4);
    await shot('j3-resolved');

    await page.goto(`${BASE}/incident.html?id=10`);

    await ready(); // Identity team's incident
    await expect(page.getByText('On-call responders on the Identity team')).toBeVisible();
    await shot('j3-other-team');

    await page.goto(`${BASE}/incident.html?id=999`);

    await ready();
    await expect(page.getByRole('heading', { name: 'Incident not found' })).toBeVisible();
    await shot('not-found');
  } catch (error) {
    await page.screenshot({
      path: path.join(root, `test-results/m2-${width}-failed.png`),
      fullPage: true,
    });
    throw error;
  }

  await context.close();
}

try {
  for (const width of [1280, 375]) {
    console.log(`width ${width}`);
    await run(width);
  }
} catch (error) {
  console.error(`\nJourney failed: ${error.message.split('\n')[0]}`);
  process.exitCode = 1;
} finally {
  await browser.close();
}

await mkdir(path.join(root, 'evidence/quality'), { recursive: true });
await writeFile(
  path.join(root, 'evidence/quality/m2-axe.json'),
  `${JSON.stringify(axeReport, null, 2)}\n`,
);
const axeTotal = Object.values(axeReport).reduce((sum, v) => sum + v.length, 0);
console.log(`\naxe: ${axeTotal} violation(s) across ${Object.keys(axeReport).length} states`);
if (axeTotal) process.exitCode = 1;

if (problems.length) {
  console.error(`\n${problems.length} browser problem(s):\n${problems.join('\n')}`);
  process.exitCode = 1;
} else {
  console.log('\nNo console errors or uncaught exceptions.');
}
