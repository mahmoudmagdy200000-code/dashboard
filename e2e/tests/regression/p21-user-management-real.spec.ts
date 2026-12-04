import { test, expect } from '@playwright/test';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

function evidenceDir(): string | null {
  const dir = process.env.P21_EVIDENCE_DIR;
  if (!dir) return null;
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

test.describe('P21 — Real User Management & Invitations (CA-41) against Real Backend', () => {
  const baseUrl = process.env.ASSAB_E2E_FRONTEND_URL || 'http://127.0.0.1:4186';
  const password = process.env.ASSAB_E2E_PASSWORD || 'SecurePass123!';

  test('Company Admin: 25+ users, server search/filters/pagination/totals, archived vs inactive, CA-41 real lookups & invitations', async ({
    page,
    request,
  }) => {
    const loginRes = await request.post(`${baseUrl}/api/v1/auth/login`, {
      data: { email: 'e2e-ca@alpha.test', password },
    });
    expect(loginRes.status()).toBe(200);
    const tokens = await loginRes.json();
    expect(tokens.accessToken).toBeTruthy();

    await page.addInitScript((tok) => {
      window.localStorage.setItem('asab_lang', 'en');
      window.sessionStorage.setItem(
        'asab.tokens',
        JSON.stringify({ accessToken: tok.accessToken, refreshToken: tok.refreshToken }),
      );
    }, tokens);

    await page.goto(`${baseUrl}/#/preview/asab/CompanyDashboard`);
    await page.getByRole('button', { name: /User Management/i }).click();
    await expect(page.getByRole('heading', { name: /User Management/i, level: 2 })).toBeVisible();

    // 1. Totals & Page 1 (20 of 27 users)
    await expect(page.getByTestId('ca-users-totals')).toContainText('16 active · 27 users');
    await expect(page.getByTestId('ca-user-row')).toHaveCount(20);

    const outDir = evidenceDir();
    if (outDir) {
      await page.screenshot({ path: join(outDir, 'p21_ca_users_page1.png'), fullPage: false });
    }

    // 2. Pagination to Page 2 (7 remaining users)
    const pagination = page.getByTestId('ca-users-pagination');
    await expect(pagination).toContainText('Page 1 of 2 (27 users)');
    await pagination.getByRole('button', { name: 'Next' }).click();
    await expect(pagination).toContainText('Page 2 of 2 (27 users)');
    await expect(page.getByTestId('ca-user-row')).toHaveCount(7);

    // 3. Server search by email -> 1 exact branch manager with real branch name
    const searchInput = page.getByLabel(/Search company users by name or email/i);
    await searchInput.fill('synth-17@alpha.test');
    await expect(page.getByTestId('ca-user-row')).toHaveCount(1);
    await expect(page.getByTestId('ca-user-row').first()).toContainText('Synthetic User 17');
    await expect(page.getByTestId('ca-user-row').first()).toContainText('E2E Riyadh Branch');
    await expect(page.getByTestId('ca-user-row').first()).toContainText('Inactive');

    // Foreign tenant search returns 0 rows
    await searchInput.fill('foreign-beta');
    await expect(page.getByTestId('ca-user-row')).toHaveCount(0);
    await searchInput.fill('');
    await expect(page.getByTestId('ca-users-totals')).toContainText('27 users');

    // 4. Distinguish archived vs inactive
    const statusSelect = page.getByLabel(/Filter by status/i);
    await statusSelect.selectOption('archived');
    await expect(page.getByTestId('ca-user-row')).toHaveCount(3);
    await expect(page.getByTestId('ca-user-row').first()).toContainText('Archived');
    await expect(page.getByTestId('ca-user-row').first().getByRole('button', { name: /Enable|Disable/i })).toHaveCount(0);

    await statusSelect.selectOption('inactive');
    await expect(page.getByTestId('ca-user-row')).toHaveCount(6);
    await expect(page.getByTestId('ca-user-row').first()).toContainText('Inactive');
    await expect(page.getByTestId('ca-user-row').first().getByRole('button', { name: /Enable/i })).toBeVisible();
    await statusSelect.selectOption('');

    // 5. Role filter -> 15 accountants with real brand name
    const roleSelect = page.getByLabel(/Filter by role/i);
    await roleSelect.selectOption('accountant');
    await expect(page.getByTestId('ca-user-row')).toHaveCount(15);
    await expect(page.getByTestId('ca-user-row').first()).toContainText('E2E Alpha Burger');
    await roleSelect.selectOption('');

    // 6. CA-41: Real brands & branches lookups + accountant & branch-manager invitations
    const uniqueSuffix = Date.now();
    await page.getByRole('button', { name: /Add User/i }).click();
    const dialog = page.getByRole('dialog', { name: /Add User/i });
    await expect(dialog).toBeVisible();

    await dialog.locator('input').nth(0).fill('Real Accountant Invitee');
    await dialog.locator('input').nth(1).fill(`real-acc-${uniqueSuffix}@alpha.test`);
    await dialog.locator('select').nth(0).selectOption('accountant');
    const brandSelect = dialog.locator('select').nth(1);
    await expect(brandSelect).toContainText('E2E Alpha Burger');
    await brandSelect.selectOption({ label: 'E2E Alpha Burger' });

    const accInvitePromise = page.waitForResponse(
      (res) => res.url().includes('/api/v1/company/invitations') && res.request().method() === 'POST',
    );
    await dialog.getByRole('button', { name: /Send Invite/i }).click();
    expect((await accInvitePromise).status()).toBe(201);
    await expect(page.getByText(`real-acc-${uniqueSuffix}@alpha.test`)).toBeVisible();

    // Branch manager invitation
    await page.getByRole('button', { name: /Add User/i }).click();
    await expect(dialog).toBeVisible();
    await dialog.locator('input').nth(0).fill('Real Branch Mgr Invitee');
    await dialog.locator('input').nth(1).fill(`real-branch-${uniqueSuffix}@alpha.test`);
    await dialog.locator('select').nth(0).selectOption('branch');
    const branchSelect = dialog.locator('select').nth(1);
    await expect(branchSelect).toContainText('E2E Riyadh Branch');
    await branchSelect.selectOption({ label: 'E2E Riyadh Branch' });

    if (outDir) {
      await page.screenshot({ path: join(outDir, 'p21_ca41_branch_invite_modal.png'), fullPage: false });
    }

    const branchInvitePromise = page.waitForResponse(
      (res) => res.url().includes('/api/v1/company/invitations') && res.request().method() === 'POST',
    );
    await dialog.getByRole('button', { name: /Send Invite/i }).click();
    expect((await branchInvitePromise).status()).toBe(201);
    await expect(page.getByText(`real-branch-${uniqueSuffix}@alpha.test`)).toBeVisible();
  });

  test('Platform Admin: 25+ users pagination, totals, and archived vs inactive', async ({ page, request }) => {
    const loginRes = await request.post(`${baseUrl}/api/v1/auth/login`, {
      data: { email: 'e2e-sysadmin@asab.test', password },
    });
    expect(loginRes.status()).toBe(200);
    const tokens = await loginRes.json();

    await page.addInitScript((tok) => {
      window.localStorage.setItem('asab_lang', 'en');
      window.sessionStorage.setItem(
        'asab.tokens',
        JSON.stringify({ accessToken: tok.accessToken, refreshToken: tok.refreshToken }),
      );
    }, tokens);

    const adminUsersRes = await request.get(`${baseUrl}/api/v1/admin/users?page=1&pageSize=20`, {
      headers: { Authorization: `Bearer ${tokens.accessToken}` },
    });
    expect(adminUsersRes.status()).toBe(200);
    const adminUsersJson = await adminUsersRes.json();
    const expectedTotal = Number(adminUsersJson?.meta?.total ?? 0);
    const expectedTotalPages = Number(adminUsersJson?.meta?.totalPages ?? 1);
    expect(expectedTotal).toBeGreaterThanOrEqual(25);
    expect(expectedTotalPages).toBeGreaterThanOrEqual(2);

    await page.goto(`${baseUrl}/#/preview/asab/ASABPrototype`);
    const mainDashBtn = page.getByRole('button', { name: /Main Dashboard/i });
    if (await mainDashBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
      await mainDashBtn.click();
    }
    await page.getByRole('button', { name: /^Users\b/i }).click();
    await expect(page.getByRole('heading', { name: /User Management/i, level: 2 })).toBeVisible();

    await expect(page.getByTestId('admin-users-totals')).toContainText(`${expectedTotal} users`);
    const pagination = page.getByTestId('admin-users-pagination');
    await expect(pagination).toContainText(`Page 1 of ${expectedTotalPages} (${expectedTotal} users)`);
    await pagination.getByRole('button', { name: 'Next' }).click();
    await expect(pagination).toContainText(`Page 2 of ${expectedTotalPages} (${expectedTotal} users)`);

    const statusFilter = page.getByLabel(/Status filter/i);
    await statusFilter.selectOption('archived');
    await expect(page.getByText('Admin Archived 01')).toBeVisible();
    await expect(page.getByText('Admin Archived 02')).toBeVisible();

    const outDir = evidenceDir();
    if (outDir) {
      await page.screenshot({ path: join(outDir, 'p21_admin_users_archived.png'), fullPage: false });
    }
  });
});
