import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  retries: 0,
  workers: 1,
  timeout: 90_000,
  use: {
    launchOptions: { executablePath: process.env.ASSAB_CHROMIUM_EXECUTABLE || undefined },
    trace: 'off', video: 'off', screenshot: 'off',
  },
  reporter: [['list'], ['junit', { outputFile: '../reports/g3/browser.xml' }], ['json', { outputFile: '../reports/g3/browser.json' }], ['html', { outputFolder: '../reports/g3/html', open: 'never' }]],
});
