import { defineConfig, devices } from '@playwright/test';

/**
 * ASSAB shift-cycle E2E. Projects:
 *  - unit:       offline checks of the reference arithmetic, guards, redaction, traceability.
 *  - preflight:  Mode A — READ-ONLY against any target (logins, role probes, fixture state).
 *  - lifecycle:  the main shift lifecycle (serial, one worker). Mutates; guarded by src/guards.ts.
 *  - regression: secondary negative/edge cases. Mutates; guarded by src/guards.ts.
 *
 * Reports: HTML (reports/html), JUnit (reports/junit.xml), JSON, list.
 *
 * Failure screenshots only. Authenticated network traces can contain live credentials.
 */
/** Per-run report root (the isolated runner sets one per project). */
const REPORTS = process.env.ASSAB_E2E_REPORT_DIR ?? './reports';

export default defineConfig({
  testDir: './tests',
  outputDir: `${REPORTS}/artifacts`,
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: 0, // a retry could duplicate a financial effect; failures must be investigated, not retried
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [
    ['list'],
    ['html', { outputFolder: `${REPORTS}/html`, open: 'never' }],
    ['junit', { outputFile: `${REPORTS}/junit.xml` }],
    ['json', { outputFile: `${REPORTS}/results.json` }],
  ],
  use: {
    ...devices['Desktop Chrome'],
    trace: 'off',
    launchOptions: process.env.ASSAB_E2E_CHROMIUM ? { executablePath: process.env.ASSAB_E2E_CHROMIUM } : {},
    screenshot: 'only-on-failure',
    video: 'off',
    locale: 'en-US',
    timezoneId: 'Asia/Riyadh',
    actionTimeout: 15_000,
    navigationTimeout: 45_000,
  },
  projects: [
    { name: 'unit', testMatch: /unit\/.*\.spec\.ts$/ },
    { name: 'preflight', testMatch: /preflight\/.*\.spec\.ts$/ },
    { name: 'lifecycle', testMatch: /lifecycle\/.*\.spec\.ts$/ },
    { name: 'legacy-local-uat', testMatch: /(?:rc-local-uat|p21-user-management-real|p25-sessions-ca47-real)\.spec\.ts$/ },
    { name: 'browser-mocked', testMatch: /(?:local-dashboard-fixes|p25-sessions-ca47)\.spec\.ts$/ },
    { name: 'cash-return-review', testMatch: /cash-cycle-regression\.spec\.ts$/, grep: /R05 / },
    { name: 'cash-shortage-repayment', testMatch: /cash-cycle-regression\.spec\.ts$/, grep: /R06 / },
    { name: 'regression', grepInvert: /R0[56] /, testIgnore: /(?:rc-local-uat|p21-user-management-real|p25-sessions-ca47-real|p25-sessions-ca47|local-dashboard-fixes)\.spec\.ts$/, testMatch: /regression\/.*\.spec\.ts$/ },
  ],
});

