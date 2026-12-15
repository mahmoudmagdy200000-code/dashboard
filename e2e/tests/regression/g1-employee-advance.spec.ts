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

test('EMP-01-UI accountant posts an advance, settles through head review and reconciles Excel', async ({ page }) => {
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

    const head = await adminAs('head-accountant');
    const requests = [];
    for (const [balanceBefore, amountHalalas, balanceAfter] of [[-5001, 2002, -2999], [-2999, 2999, 0]] as const) {
      const requested = await accountant.api.post(`company/me/employees/${id}/settle-balance`, {
        amountHalalas, reason: 'Verified isolated employee settlement',
      }, true);
      expect(requested.status, requested.code).toBe(201);
      expect(requested.body.status).toBe('pending');
      const pending = await accountant.api.get(path);
      expect(pending.status).toBe(200);
      expect(pending.body.balance).toBe(balanceBefore);
      const review = 'company/me/employee-settlements/' + requested.body.id + '/approve';
      const denied = await accountant.api.post(review, {}, true);
      expect(denied.status).toBe(403);
      const approved = await head.api.post(review, {}, true);
      expect(approved.status, approved.code).toBe(200);
      expect(approved.body.balanceHalalas).toBe(balanceAfter);
      requests.push({ id: requested.body.id, amountHalalas, balanceBefore, balanceAfter });
    }

    const settled = await accountant.api.get(path);
    expect(settled.status).toBe(200);
    expect(settled.body.balance).toBe(0);
    expect(settled.body.movementCount).toBe(3);
    const [reconciled] = await Promise.all([
      page.waitForEvent('download'), page.getByRole('button', { name: 'Excel', exact: true }).click(),
    ]);
    const finalWorkbook = await reconciled.path();
    expect(finalWorkbook).toBeTruthy();
    const finalRows: string[][] = JSON.parse(execFileSync('python3', [reader, finalWorkbook!], { encoding: 'utf8' }));
    expect(finalRows).toHaveLength(5);
    expect(finalRows.slice(1, -1).map(row => Number(row[5])).sort((a, b) => a - b)).toEqual([20.02, 29.99, 50.01]);
    expect(finalRows.at(-1)?.[3]).toBe('الرصيد الختامي');
    expect(Number(finalRows.at(-1)?.[6])).toBe(0);
    await test.info().attach('workflow-evidence', {
      contentType: 'application/json',
      body: JSON.stringify({
        scenarioId: 'EMP-SETTLEMENT-FULL', employeeId: id, accountantId: accountant.user.id,
        headId: head.user.id, requests, closingWorkbookSar: 0, postedMovements: 3,
      }),
    });
  } finally {
    await releaseActors();
  }
});
