// Captures full-page screenshots of every page at a narrow and a wide width,
// and runs an axe-core accessibility scan on each page.
//
//   npm run capture:ui -- m1           (the argument is the milestone prefix)
//
// Output:
//   evidence/ui/<milestone>-<page>-<width>[-dark].png
//   evidence/quality/<milestone>-axe.json  (violations per page)
//
// Uses the locally installed Google Chrome (channel "chrome"), so no browser
// download is needed. Pages are opened from disk while the UI is static (M1);
// pass BASE_URL=http://localhost:3000 once the server exists.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const milestone = process.argv[2] ?? 'snapshot';
const baseUrl = process.env.BASE_URL ?? pathToFileURL(path.join(root, 'public')).href;

const PAGES = [
  { name: 'incidents', path: 'index.html' },
  { name: 'incident', path: 'incident.html?id=42' },
  { name: 'report', path: 'report.html' },
  { name: 'services', path: 'services.html' },
  { name: 'login', path: 'login.html' },
];
const WIDTHS = [
  { width: 375, height: 812 },
  { width: 1280, height: 800 },
];

const uiDir = path.join(root, 'evidence/ui');
const qualityDir = path.join(root, 'evidence/quality');
await mkdir(uiDir, { recursive: true });
await mkdir(qualityDir, { recursive: true });

const browser = await chromium.launch({ channel: 'chrome' });
const axeReport = {};

try {
  for (const colorScheme of ['light', 'dark']) {
    for (const viewport of WIDTHS) {
      const context = await browser.newContext({ viewport, colorScheme });
      const page = await context.newPage();

      for (const { name, path: pagePath } of PAGES) {
        await page.goto(`${baseUrl}/${pagePath}`, { waitUntil: 'load' });
        const suffix = colorScheme === 'dark' ? '-dark' : '';
        const file = path.join(uiDir, `${milestone}-${name}-${viewport.width}${suffix}.png`);
        await page.screenshot({ path: file, fullPage: true });
        console.log(`screenshot  ${path.relative(root, file)}`);

        // One accessibility scan per page and theme is enough: run it at the narrow width.
        if (viewport.width === WIDTHS[0].width) {
          const results = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
            .analyze();
          axeReport[`${name} (${colorScheme})`] = results.violations.map((v) => ({
            id: v.id,
            impact: v.impact,
            help: v.help,
            nodes: v.nodes.map((n) => n.target.join(' ')),
          }));
          console.log(
            `axe         ${name} (${colorScheme}): ${results.violations.length} violation(s)`,
          );
        }
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
}

const axeFile = path.join(qualityDir, `${milestone}-axe.json`);
await writeFile(axeFile, `${JSON.stringify(axeReport, null, 2)}\n`);
const total = Object.values(axeReport).reduce((sum, v) => sum + v.length, 0);
console.log(`\n${total} axe violation(s) in total; report: ${path.relative(root, axeFile)}`);
process.exitCode = total ? 1 : 0;
