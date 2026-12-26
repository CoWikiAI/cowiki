import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/browser',
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  projects: [
    { name: 'chromium', use: { browserName: 'chromium', locale: 'en-US' } },
    { name: 'webkit', use: { browserName: 'webkit', locale: 'en-US' } },
  ],
});
