import { defineConfig } from '@playwright/test';

// Chrome at phone and desktop widths, plus Firefox at both widths for
// cross-engine compatibility (Blink and Gecko). CI installs Firefox with
// `npx playwright install --with-deps firefox`; Chrome is preinstalled there.
export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  timeout: 30_000,
  projects: [
    {
      name: 'desktop-1280',
      use: { channel: 'chrome', viewport: { width: 1280, height: 900 } },
    },
    {
      name: 'mobile-375',
      use: { channel: 'chrome', viewport: { width: 375, height: 812 } },
    },
    {
      name: 'firefox-1280',
      use: { browserName: 'firefox', viewport: { width: 1280, height: 900 } },
    },
    {
      name: 'firefox-375',
      use: { browserName: 'firefox', viewport: { width: 375, height: 812 } },
    },
  ],
});
