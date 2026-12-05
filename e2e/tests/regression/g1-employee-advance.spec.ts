import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { adminAs, releaseActors } from '../../src/actors';
import { env } from '../../src/env';
import { evaluateMutationGuard } from '../../src/guards';
import { CompanyShell, openAs } from '../../src/ui/dashboard';
import { blocked } from '../../src/trace';

test.use({ trace: 'off', screenshot: 'off', video: 'off', serviceWorkers: 'block' });
test.describe.configure({ retries: 0 });

test('EMP-01-UI accountant posts one advance and downloads the reconciled employee statement', async ({ page }) => {
  const optedIn = process.env.ASSAB_E2E_G1_EMPLOYEE === '1';
  const loopback = (origin: string) => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname);
  if (env.mode !== 'isolated' || !evaluateMutationGuard(env).allowed || !env.ui ||
      !env.frontendUrl || !loopback(env.frontendUrl) || !optedIn) {
    blocked('Disposable loopback API, local dashboard, UI mode and ASSAB_E2E_G1_EMPLOYEE=1 required.');
    return;
  }
  const apiOrigin = new URL(env.apiOrigin!).origin;
  const uiOrigin = new URL(env.frontendUrl).origin;
  await page.context().route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === uiOrigin && url.pathname.startsWith('/api/')) {
      // Proxy same-origin Vite API calls directly to the pinned local Laravel process.
      const response = await route.fetch({ url: apiOrigin + url.pathname + url.search, maxRedirects: 0, maxRetries: 0 });
      return route.fulfill({ response });
    }
    if (url.origin !== apiOrigin && url.origin !== uiOrigin) {
      return route.abort();
    }
    return route.continue();
  });
  test.info().annotations.push({ type: 'business-rule', description: 'STMT-02' },
    { type: 'coverage-layer', description: 'browser-ui' });
  try {
    const accountant = await adminAs('accountant');
    const roster = await accountant.api.get('company/me/employees', { q: '[HARNESS] Cashier' });
    expect(roster.status).toBe(200);
    const matches = roster.body.data.filter((employee: { name: string }) => employee.name === '[HARNESS] Cashier');
    expect(matches, 'Exactly one mirrored cashier in the synthetic accountant fixture').toHaveLength(1);
    const id = matches[0].id;
    const path = `company/me/employees/${id}/movements`;
    const postingPath = `/api/v1/accountant/employees/${id}/movements`;
    const before = await accountant.api.get(path);
    expect(before.status).toBe(200);
    expect(before.body.employee.id).toBe(id);
    expect(before.body.movementCount, 'Dedicated fresh employee required').toBe(0);
    expect(before.body.balance).toBe(0);
    const description = 'Synthetic advance ' + randomUUID();
    await openAs(page, env.frontendUrl, accountant, 'accountant');
    await new CompanyShell(page).go('Employee Accounts', 'كشف حساب الموظفين');
    await page.getByRole('button').filter({ has: page.getByText(before.body.employee.name, { exact: true }) }).click();
    await page.getByTestId('tab-emp-dues').click();
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    const modal = page.getByRole('heading', { name: /Add movement/ }).locator('../..');
    await modal.getByPlaceholder('0.00').fill('50.01');
    await modal.getByPlaceholder('Movement description...').fill(description);
    const [posted] = await Promise.all([
      page.waitForResponse(r => [apiOrigin, uiOrigin].includes(new URL(r.url()).origin) &&
        new URL(r.url()).pathname === postingPath && r.request().method() === 'POST'),
      modal.getByRole('button', { name: 'Add', exact: true }).click(),
    ]);
    expect(posted.status()).toBe(201);
    const movement = await posted.json();
    expect(movement.amountHalalas).toBe(5001);
    const row = page.getByRole('row').filter({ hasText: description });
    await expect(row).toContainText('50.01');
    const after = await accountant.api.get(path);
    expect(after.status).toBe(200);
    expect(after.body.movementCount).toBe(1);
    expect(after.body.balance).toBe(-5001);
    expect(after.body.movements[0]).toMatchObject({ ref: movement.ref, movementType: 'debit', runningBalanceHalalas: -5001 });
    const [download] = await Promise.all([
      page.waitForEvent('download'), page.getByRole('button', { name: 'Excel', exact: true }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.xlsx$/);
    const downloaded = await download.path();
    expect(downloaded).toBeTruthy();
    const reader = fileURLToPath(new URL('../../scripts/read-statement-xlsx.py', import.meta.url));
    const rows: string[][] = JSON.parse(execFileSync('python3', [reader, downloaded!], { encoding: 'utf8' }));
    expect(rows).toHaveLength(3);
    expect(rows[1]?.slice(1)).toEqual([movement.ref, 'سلفة', description, 'مدين', '50.01', '-50.01']);
    expect(rows[2]?.[3]).toBe('الرصيد الختامي');
    expect(rows[2]?.[6]).toBe('-50.01');
    await test.info().attach('workflow-evidence', {
      contentType: 'application/json',
      body: JSON.stringify({
        scenarioId: 'EMP-01-UI', layer: 'browser-real-api', role: 'accountant',
        actorId: accountant.user.id, employeeId: id, operationId: movement.ref,
        beforeHalalas: before.body.balance, afterHalalas: after.body.balance,
        movementCount: after.body.movementCount, workbookEndingSar: rows[2]?.[6],
        stockMovement: 'not applicable to employee ledger',
      }),
    });
  } finally {
    await releaseActors();
  }
});
