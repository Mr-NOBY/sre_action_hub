import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  timeout: 30_000,
  use: {
    channel: 'chrome',
  },
  projects: [
    {
      name: 'desktop-1280',
      use: {
        viewport: { width: 1280, height: 900 },
      },
    },
    {
      name: 'mobile-375',
      use: {
        viewport: { width: 375, height: 812 },
      },
    },
  ],
});
