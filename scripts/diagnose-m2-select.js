// Reproduces defect M2-1 (docs/diagnosis/m2-defect.md): inspects both service
// <select> elements after the client has rendered them from the API.
//
//   npm run serve:static   (in another terminal)
//   node scripts/diagnose-m2-select.js before|after
//
// Writes evidence/diagnosis/m2-defect-<label>-dom.txt and a screenshot of each select.
import { writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const label = process.argv[2] ?? 'check';
const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const lines = [];

await page.goto(`${BASE}/login.html`);
await page.getByLabel('Username').fill('sara');
await page.getByLabel('Password').fill('demo');
await page.getByRole('button', { name: 'Sign in' }).click();
await page.waitForURL(/index\.html/);

for (const [name, url, selector] of [
  ['filter', `${BASE}/index.html`, '#filter-service'],
  ['report', `${BASE}/report.html`, '#report-service'],
]) {
  await page.goto(url);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1000); // the mock API answers after ~300 ms
  const info = await page.locator(selector).evaluate((el) => ({
    options: el.options.length,
    optgroups: el.querySelectorAll('optgroup').length,
    strayText: [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent),
    html: el.outerHTML,
  }));
  lines.push(
    `== ${name} page (${selector}) ==`,
    `options: ${info.options} (expected 9: placeholder + 8 services)`,
    `optgroups: ${info.optgroups} (expected 3)`,
    `stray text nodes: ${JSON.stringify(info.strayText)}`,
    `outerHTML: ${info.html}`,
    '',
  );
  await page.locator(selector).screenshot({
    path: `evidence/diagnosis/m2-defect-${label}-${name}-select.png`,
  });
}
await browser.close();

const output = lines.join('\n');
console.log(output);
await writeFile(`evidence/diagnosis/m2-defect-${label}-dom.txt`, `${output}\n`);
