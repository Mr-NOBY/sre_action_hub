// Playwright E2E regression and accessibility suite (M4) against the real
// Express + SQLite server. Each test starts an isolated server on port 0
// backed by a temporary seeded SQLite file, then closes the server, the
// database and the temp directory in afterEach.
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase, initSchema } from '../../server/db/index.js';
import { seedDatabase } from '../../server/db/seed.js';
import { createApp } from '../../server/app.js';
import { createLogger } from '../../server/lib/logger.js';

const PASSWORD = 'demo';
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

let server = null;
let db = null;
let tempDir = null;
let base = '';
let browserProblems = [];
let expectedAuth401s = [];

async function startTestServer() {
  tempDir = await mkdtemp(join(tmpdir(), 'sre-e2e-'));
  db = openDatabase(join(tempDir, 'sre-alert-hub.db'));
  initSchema(db);
  await seedDatabase(db, { password: PASSWORD, bcryptRounds: 4 });
  const app = createApp({
    db,
    sessionSecret: 'e2e-test-session-secret',
    logger: createLogger({ level: 'silent' }),
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
}

async function stopTestServer() {
  if (server) {
    const closing = server;
    server = null;
    await new Promise((resolve) => {
      closing.close(() => resolve());
      closing.closeAllConnections?.();
    });
  }
  if (db?.open) db.close();
  db = null;
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
    tempDir = null;
  }
}

test.beforeEach(async ({ page }) => {
  browserProblems = [];
  expectedAuth401s = [];
  page.on('pageerror', (error) => {
    browserProblems.push(`pageerror: ${error.message}`);
  });
  page.on('console', (msg) => {
    const text = msg.text();
    const url = msg.location()?.url ?? '';
    if (/content security policy|violates the following/i.test(text)) {
      browserProblems.push(`CSP: ${text} (${url})`);
    } else if (msg.type() === 'error') {
      // Chrome logs expected 401s for the session probe (/api/auth/me on
      // unauthenticated redirects) and deliberate wrong-password logins
      // (/api/auth/login); only those explicit 401s are excluded.
      const isExpectedAuth401 =
        text.startsWith('Failed to load resource') &&
        text.includes('status of 401') &&
        (url.includes('/api/auth/me') || url.includes('/api/auth/login'));
      if (isExpectedAuth401) {
        expectedAuth401s.push(`${text} (${url})`);
      } else {
        browserProblems.push(`console: ${text} (${url})`);
      }
    }
  });
  // The app confirms withdrawals with window.confirm; accept it.
  page.on('dialog', async (dialog) => {
    await dialog.accept();
  });
  await startTestServer();
});

test.afterEach(async () => {
  await stopTestServer();
});

const ready = (page) => page.locator('body[data-ready="true"]').waitFor({ state: 'attached' });

async function signIn(page, username, password = PASSWORD) {
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/index\.html/);
  await ready(page);
}

async function signOut(page) {
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/login\.html/);
  await ready(page);
}

function localStartTime(minutesAgo) {
  const started = new Date(Date.now() - minutesAgo * 60_000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${started.getFullYear()}-${pad(started.getMonth() + 1)}-${pad(started.getDate())}T${pad(started.getHours())}:${pad(started.getMinutes())}`;
}

test('J1: browse and keyboard-only filter walkthrough (M2-1 regression)', async ({ page }) => {
  await page.goto(`${base}/index.html`);
  await ready(page);
  await expect(page).toHaveURL(/login\.html\?next=index\.html$/);
  await ready(page);

  // Sign in using only the keyboard: type, Tab, type, Enter.
  await page.getByLabel('Username').click();
  await page.keyboard.type('sara');
  await page.keyboard.press('Tab');
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/index\.html$/);
  await ready(page);

  // M2-1 regression: the client-rendered service filter must list every
  // service, grouped by team (see docs/diagnosis/m2-defect.md).
  await expect(page.locator('#filter-service optgroup')).toHaveCount(3);
  await expect(page.locator('#filter-service option')).toHaveCount(9);

  const resultCount = page.locator('[data-region="result-count"]');
  await expect(resultCount).toHaveText('Showing 10 incidents');

  await page.getByLabel('Search').fill('timeout');
  await page.getByLabel('Service', { exact: true }).selectOption('payments-api');
  await page.getByLabel('Status').selectOption('open');
  await expect(resultCount).toHaveText('Showing 1 incident · 3 filters active');
  await expect(page).toHaveURL(/index\.html\?q=timeout&service=payments-api&status=open$/);

  // Empty state, then Clear filters.
  await page.getByLabel('Search').fill('no-such-problem');
  await expect(page.getByText('No incidents match these filters')).toBeVisible();
  await page.getByRole('link', { name: 'Clear filters' }).click();
  await expect(resultCount).toHaveText('Showing 10 incidents');
  await expect(page).toHaveURL(/index\.html$/);
  await expect(page.getByLabel('Search')).toHaveValue('');

  // Browser Back restores the URL-driven filter state (state-plan section 7).
  await page.goBack();
  await expect(page.getByLabel('Search')).toHaveValue('no-such-problem');
  await expect(page.getByText('No incidents match these filters')).toBeVisible();
  await page.goBack();
  await expect(page.getByLabel('Service', { exact: true })).toHaveValue('payments-api');
  await expect(resultCount).toHaveText('Showing 2 incidents · 2 filters active');

  // Open the incident detail: heading (the focus target) and timeline.
  await page.getByRole('link', { name: 'Payments API timeouts on card authorisation' }).click();
  await ready(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Payments API timeouts on card authorisation',
  );
  await expect(page.getByRole('heading', { level: 1 })).toHaveAttribute('tabindex', '-1');
  // M4-1: once the incident has loaded, focus is on its heading.
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  await expect(page.getByRole('heading', { name: 'Timeline' })).toBeVisible();
  await expect(page.locator('.timeline__item')).toHaveCount(2);

  // Services page: 8 cards and the response-time table.
  await page.getByRole('link', { name: 'Services' }).first().click();
  await ready(page);
  await expect(page.locator('[data-region="service-grid"] .service-card')).toHaveCount(8);
  await expect(page.getByRole('heading', { name: 'Response times' })).toBeVisible();
  await expect(page.locator('[data-region="response-table"] tr')).toHaveCount(6);
});

test('J2: report validation, XSS safety, edit and withdraw', async ({ page }) => {
  await page.goto(`${base}/login.html`);
  await ready(page);
  await signIn(page, 'sara');

  await page.goto(`${base}/report.html`);
  await ready(page);
  // M2-1 regression on the report form's service select.
  await expect(page.locator('#report-service option')).toHaveCount(9);
  await expect(page.locator('#report-service optgroup')).toHaveCount(3);

  // Empty submit: the error summary is focused, fields are aria-invalid, and
  // following a summary link moves focus to the field it names.
  await page.getByRole('button', { name: 'Report incident' }).click();
  await expect(page.locator('[data-region="error-summary"]')).toBeFocused();
  await expect(page.locator('#report-service')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#report-title')).toHaveAttribute('aria-invalid', 'true');
  await page.locator('[data-region="error-summary-list"] a').first().click();
  await expect(page.locator('#report-service')).toBeFocused();

  // SEV1 needs an impact of at least 50 characters.
  await page.getByLabel('Service', { exact: true }).selectOption('checkout-web');
  await page.getByLabel(/SEV1/).check();
  await page.getByLabel('Title').fill('Checkout payments are failing today');
  await page.getByLabel('Impact').fill('Refunds fail for all customers.');
  await page.getByLabel('Start time').fill(localStartTime(20));
  await page.getByRole('button', { name: 'Report incident' }).click();
  await expect(page.locator('[data-region="error-summary"]')).toContainText(
    'SEV1 reports need at least 50',
  );

  // A valid report whose title and impact carry XSS payloads. globalThis is
  // used (not window) so the node-globals ESLint config passes cleanly.
  const xssTitle = 'Checkout <img src=x onerror="globalThis.__xss=1"> fails';
  const xssImpact =
    'Customers see <script>globalThis.__xss=2</script> when paying at checkout today.';
  await page.getByLabel('Title').fill(xssTitle);
  await page.getByLabel('Impact').fill(xssImpact);
  await page.getByRole('button', { name: 'Report incident' }).click();
  await expect(page.locator('[data-region="report-success"]')).toBeFocused();
  await expect(page.locator('[data-region="report-success"]')).toContainText('INC-0011 reported');

  // The detail page renders the payloads literally as text; nothing runs.
  await page.getByRole('link', { name: 'View incident' }).click();
  await ready(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(xssTitle);
  await expect(page.locator('[data-region="incident"] .prose').first()).toHaveText(xssImpact);
  await expect(page.locator('[data-region="incident"] img')).toHaveCount(0);
  expect(await page.evaluate(() => globalThis.__xss)).toBeUndefined();

  // The list page renders the title literally too.
  await page.goto(`${base}/index.html`);
  await ready(page);
  await page.getByLabel('Search').fill('Checkout');
  await expect(page.locator('.incident-card__title a').first()).toHaveText(xssTitle);
  expect(await page.evaluate(() => globalThis.__xss)).toBeUndefined();

  // The reporter can edit the report while it is still Triggered.
  await page.goto(`${base}/incident.html?id=11`);
  await ready(page);
  await page.getByRole('link', { name: 'Edit report' }).click();
  await ready(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Edit INC-0011');
  await page.getByLabel('Title').fill('Checkout payments fail at checkout');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page).toHaveURL(/incident\.html\?id=11$/);
  await ready(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Checkout payments fail at checkout',
  );
  await expect(page.locator('[data-region="toasts"]')).toContainText('INC-0011 was updated.');

  // Withdraw: the confirm dialog is accepted by the beforeEach handler, the
  // app redirects to the list with a flash toast, and the incident is gone.
  await page.getByRole('button', { name: 'Withdraw report' }).click();
  await expect(page).toHaveURL(/index\.html$/);
  await ready(page);
  await expect(page.locator('[data-region="toasts"]')).toContainText('INC-0011 was withdrawn.');
  const gone = await page.request.get(`${base}/api/incidents/11`);
  expect(gone.status()).toBe(404);
});

test('J3: responder workflow, concurrent conflict and service recovery', async ({
  page,
  request,
}) => {
  await page.goto(`${base}/login.html`);
  await ready(page);
  await signIn(page, 'sara');

  // The reporter sees no status update form on incident 10.
  await page.goto(`${base}/incident.html?id=10`);
  await ready(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Login page returns 502 for all users',
  );
  await expect(page.locator('[data-form="status"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Acknowledge incident' })).toHaveCount(0);
  await expect(page.getByText('On-call responders on the Identity team')).toBeVisible();

  // A responder on the wrong team (omar, Payments) gets the same hint.
  await signOut(page);
  await signIn(page, 'omar');
  await page.goto(`${base}/incident.html?id=10`);
  await ready(page);
  await expect(page.locator('[data-form="status"]')).toHaveCount(0);
  await expect(page.getByText('On-call responders on the Identity team')).toBeVisible();

  // The owning-team responder (nour, Identity) loads the Triggered form...
  await signOut(page);
  await signIn(page, 'nour');
  await page.goto(`${base}/incident.html?id=10`);
  await ready(page);
  await expect(page.getByRole('button', { name: 'Acknowledge incident' })).toBeVisible();

  // ...while a concurrent API call acknowledges the same incident.
  const bgLogin = await request.post(`${base}/api/auth/login`, {
    data: { username: 'nour', password: PASSWORD },
  });
  expect(bgLogin.status()).toBe(200);
  const cookiePair = (bgLogin.headers()['set-cookie'] ?? '').split(';')[0];
  const bgAck = await request.patch(`${base}/api/incidents/10/status`, {
    headers: { cookie: cookiePair },
    data: {
      status: 'Acknowledged',
      expectedStatus: 'Triggered',
      note: 'Acked from a second session.',
    },
  });
  expect(bgAck.status()).toBe(200);

  // Nour's stale submit surfaces the 409 conflict and reloads the incident.
  await page.getByRole('button', { name: 'Acknowledge incident' }).click();
  await expect(page.locator('[data-region="toasts"]')).toContainText(
    'already changed this incident to Acknowledged',
  );
  await expect(page.locator('.incident-header')).toContainText('Acknowledged');
  await expect(page.locator('.timeline__item')).toHaveCount(2);

  // Resolving without a summary is rejected by client validation.
  await page.getByLabel(/Resolved/).check();
  await page.getByRole('button', { name: 'Resolve incident' }).click();
  await expect(page.getByText('Enter a resolution summary to resolve the incident.')).toBeVisible();

  // Mitigate with a note, then resolve with a summary.
  await page.getByLabel(/Mitigated/).check();
  await page.getByLabel('Note').fill('Restarted the gateway pods; sign-ins recovering.');
  await page.getByRole('button', { name: 'Mark as mitigated' }).click();
  await expect(page.locator('.incident-header')).toContainText('Mitigated');

  await page
    .getByLabel('Resolution summary')
    .fill('Restarted the gateway pods and verified sign-ins.');
  await page.getByRole('button', { name: 'Resolve incident' }).click();
  await expect(page.locator('.incident-header')).toContainText('Resolved');
  await expect(page.locator('.timeline__item')).toHaveCount(4);

  // Login Service has no open incidents left, so it recovers to Operational.
  await page.getByRole('link', { name: 'Services' }).first().click();
  await ready(page);
  await expect(
    page.locator('.service-card', { hasText: 'Login Service' }).getByText('Operational'),
  ).toBeVisible();
});

test('accessibility: axe WCAG 2.2 AA and zero browser errors on all pages', async ({ page }) => {
  const scan = async (label) => {
    const { violations } = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
    expect(
      violations,
      `${label}: ${violations.map((violation) => violation.id).join(', ')}`,
    ).toEqual([]);
  };

  await page.goto(`${base}/login.html`);
  await ready(page);
  await scan('login page');

  await signIn(page, 'sara');
  await expect(page.locator('[data-region="result-count"]')).toHaveText('Showing 10 incidents');
  await scan('incidents page');

  await page.goto(`${base}/incident.html?id=10`);
  await ready(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Login page returns 502 for all users',
  );
  await scan('incident detail page');

  await page.goto(`${base}/report.html`);
  await ready(page);
  await expect(page.locator('#report-service option')).toHaveCount(9);
  await scan('report page');

  await page.goto(`${base}/services.html`);
  await ready(page);
  await expect(page.locator('[data-region="service-grid"] .service-card')).toHaveCount(8);
  await scan('services page');

  expect(browserProblems).toEqual([]);
});
