import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/acceptance',
  outputDir: `${process.env.ASSAB_UAT_OUTPUT ?? './uat-reports/dry-run'}/playwright`,
  workers: 1,
  forbidOnly: true,
  retries: 0,
  timeout: 25 * 60 * 1000,
  reporter: [
    ['list'],
    ['html', { outputFolder: `${process.env.ASSAB_UAT_OUTPUT ?? './uat-reports/dry-run'}/html`, open: 'never' }],
    ['junit', { outputFile: `${process.env.ASSAB_UAT_OUTPUT ?? './uat-reports/dry-run'}/junit.xml` }],
  ],
  use: {
    trace: 'off',
    video: 'off',
    screenshot: 'off',
    actionTimeout: 20_000,
    navigationTimeout: 40_000,
  },
});
