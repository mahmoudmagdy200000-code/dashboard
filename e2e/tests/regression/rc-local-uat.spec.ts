import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return v;
}

const API_BASE = process.env.UAT_API_BASE ?? 'http://127.0.0.1:8025/api/v1';
const WEB_BASE = process.env.UAT_WEB_BASE ?? 'http://127.0.0.1:4190';
const UAT_PASSWORD = requireEnv('UAT_PASSWORD');
const UAT_NEW_PASSWORD = requireEnv('UAT_NEW_PASSWORD');
const SYSADMIN_EMAIL = process.env.UAT_SYSADMIN_EMAIL ?? 'rc-sysadmin@assab.test';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const HELPER_PHP = path.join(__dirname, '..', '..', 'scripts', 'rc_uat_helpers.php');
const EVIDENCE_DIR = path.join(REPO_ROOT, 'release_candidate_bundle', 'uat_gate');
const SHOT_DIR = path.join(EVIDENCE_DIR, 'screenshots');
const PHP_BIN = process.env.PHP_BIN ?? 'php';

function runHelper(args: string[]): any {
  const out = execFileSync(PHP_BIN, [HELPER_PHP, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  return JSON.parse(out.trim());
}

async function uiLogin(
  page: Page,
  email: string,
  password: string,
  entry: 'main' | 'company' = 'company',
  rolePattern: RegExp = /أدمن الشركة|مدير الشركة|مدير المنشأة|Company Admin/i,
) {
  await page.goto(WEB_BASE, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await page.goto(WEB_BASE, { waitUntil: 'networkidle' });

  const entryBtn =
    entry === 'main'
      ? page.getByRole('button', { name: /الداشبورد الرئيسي|Main Dashboard/i }).first()
      : page.getByRole('button', { name: /بوابة الشركات|Company Portal/i }).first();
  if (await entryBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
    await entryBtn.click();
  }

  const roleBtn = page.getByRole('button', { name: rolePattern }).first();
  if (await roleBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
    await roleBtn.click();
  }

  const emailInput = page.locator('input[type="email"]').first();
  await emailInput.waitFor({ state: 'visible', timeout: 20_000 });
  await emailInput.fill(email);

  const passInput = page.locator('input[type="password"]').first();
  await passInput.fill(password);

  await page.locator('button[type="submit"]').first().click();
}

async function waitForDashboardSettled(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('text=/جاري التحميل|Loading\\.\\.\\./i')).toHaveCount(0, {
    timeout: 25_000,
  });
  await expect(page.locator('header, nav, main').first()).toBeVisible({ timeout: 20_000 });
}

test.describe('ASSAB V1.3 RC — Targeted Local UAT Closure Gate', () => {
  test('Company Admin subscription, Supplier portal UI, and genuine E2E shift/financial journey', async ({
    page,
    request,
  }) => {
    fs.mkdirSync(SHOT_DIR, { recursive: true });

    // 1. Bootstrap base companies + active enterprise subscription + org hierarchy (NO Operation::create!)
    const boot = runHelper(['bootstrap-companies']);
    expect(boot.coAId).toBeTruthy();
    expect(boot.coBId).toBeTruthy();
    expect(boot.approvedBranchId).toBeTruthy();
    expect(boot.custodyId).toBeTruthy();

    const supEmail = `sup-gate-${Date.now()}@uat.test`;
    const bmEmail = `bm-gate-${Date.now()}@uat.test`;

    // 2. System Admin creates Supplier from Dashboard UI -> Supplier changes password -> Re-logins to real Supplier Portal
    await uiLogin(page, SYSADMIN_EMAIL, UAT_PASSWORD, 'main', /أدمن النظام|System Admin/i);
    await waitForDashboardSettled(page);

    await page.getByRole('button', { name: /المستخدمون|Users/i }).first().click();
    await waitForDashboardSettled(page);

    await page.getByRole('button', { name: /مستخدم جديد|New User/i }).first().click();
    const modal = page.locator('div.fixed').filter({ hasText: /إضافة مستخدم جديد|Add New User/i }).first();
    await modal.waitFor({ state: 'visible' });

    await modal.locator('input[placeholder*="أحمد"], input[placeholder*="Ahmed"]').fill('UAT Gate Supplier');
    await modal.locator('input[placeholder="ahmed@asab.sa"]').fill(supEmail);
    await modal.locator('input[placeholder="05XXXXXXXX"]').fill('0509988776');
    await modal.locator('button').filter({ has: page.locator('p', { hasText: /^(مورد|Supplier)$/ }) }).first().click();
    await modal.getByRole('button', { name: /التالي|Next/i }).click();
    await modal.getByRole('button', { name: /التالي|Next/i }).click();
    await modal.locator('input[name="create-credential-mode"]').first().check();
    await modal.locator('input[type="password"]').nth(0).fill(UAT_PASSWORD);
    await modal.locator('input[type="password"]').nth(1).fill(UAT_PASSWORD);

    const createSupRespPromise = page.waitForResponse(
      (r) => r.url().includes('/api/v1/admin/users') && r.request().method() === 'POST',
    );
    await modal.getByRole('button', { name: /إنشاء|Create|حفظ|Save|إضافة/i }).last().click();
    const createSupResp = await createSupRespPromise;
    expect(createSupResp.status()).toBeLessThan(300);

    // Supplier first-login password change
    await uiLogin(page, supEmail, UAT_PASSWORD, 'main', /المورد|Supplier/i);
    const changePwHeading = page.locator('text=/تغيير كلمة المرور|Change Password/i').first();
    await changePwHeading.waitFor({ state: 'visible', timeout: 15_000 });
    const pwInputs = page.locator('input');
    const count = await pwInputs.count();
    if (count >= 3) {
      await pwInputs.nth(0).fill(UAT_PASSWORD);
      await pwInputs.nth(1).fill(UAT_NEW_PASSWORD);
      await pwInputs.nth(2).fill(UAT_NEW_PASSWORD);
    } else if (count === 2) {
      await pwInputs.nth(0).fill(UAT_NEW_PASSWORD);
      await pwInputs.nth(1).fill(UAT_NEW_PASSWORD);
    }
    const chgRespPromise = page.waitForResponse(
      (r) => r.url().includes('/auth/change-password') && r.request().method() === 'POST',
    );
    await page.getByRole('button', { name: /حفظ|تغيير|Save|Update/i }).first().click();
    const chgResp = await chgRespPromise;
    expect(chgResp.status()).toBeLessThan(300);

    // Re-login as Supplier with updated password and assert REAL Supplier Portal UI (not EntryFlow!)
    await uiLogin(page, supEmail, UAT_NEW_PASSWORD, 'main', /المورد|Supplier/i);
    await waitForDashboardSettled(page);
    await expect(page.locator('body')).not.toContainText(/اختر الداشبورد للبدء|Choose a dashboard/i);
    await expect(page.locator('nav').first()).toContainText(/الطلبات الجديدة|الكتالوج|Catalog|Supply Orders/i, {
      timeout: 20_000,
    });
    await expect(page.locator('body')).not.toContainText('جاري التحميل', { timeout: 20_000 });
    await expect(page.locator('main')).toContainText(/الطلبات|الواردة|الإجمالي|الأصناف|Orders/i, { timeout: 20_000 });
    await page.screenshot({ path: path.join(SHOT_DIR, '05_supplier_dashboard.png'), fullPage: true });

    // 3. Company Admin login -> Prove active subscription recognized in Dashboard UI + Invite Branch Manager
    const subRespPromise = page.waitForResponse(
      (r) => r.url().includes('/company/me/subscription') && r.request().method() === 'GET',
    );
    await uiLogin(page, boot.caAEmail, UAT_PASSWORD, 'company', /أدمن الشركة|مدير الشركة|مدير المنشأة|Company Admin/i);
    const subResp = await subRespPromise;
    expect(subResp.status()).toBe(200);
    const subJson = await subResp.json();
    expect(subJson.subscription?.status).toBe('active');
    expect(subJson.plan?.code).toBe('enterprise');
    fs.writeFileSync(path.join(EVIDENCE_DIR, 'api_company_subscription.json'), JSON.stringify(subJson, null, 2));

    await waitForDashboardSettled(page);
    await expect(page.locator('body')).toContainText(/Alpha Food Co|شركة ألفا/);
    await expect(page.locator('body')).not.toContainText(/لا يوجد اشتراك نشط للمنشأة|No Active Subscription/i, {
      timeout: 15_000,
    });
    await expect(page.locator('body')).toContainText(/إنتربرايز|Enterprise/i);
    await page.screenshot({ path: path.join(SHOT_DIR, '01_uat_company_admin_dashboard.png'), fullPage: true });

    // Invite Branch Manager via CAUsers UI
    await page.getByRole('button', { name: /إدارة المستخدمين|User Management/i }).first().click();
    await waitForDashboardSettled(page);
    await page.getByRole('button', { name: /إضافة مستخدم|Add User/i }).first().click();

    const inviteModal = page.locator('[role="dialog"][aria-modal="true"]').first();
    await inviteModal.waitFor({ state: 'visible' });
    await inviteModal.locator('input').nth(0).fill('UAT Gate Branch Manager');
    await inviteModal.locator('input').nth(1).fill(bmEmail);
    await inviteModal.locator('select').nth(0).selectOption('branch');
    await inviteModal.locator('select').nth(1).selectOption(boot.approvedBranchId);

    const inviteRespPromise = page.waitForResponse(
      (r) => r.url().includes('/company/invitations') && r.request().method() === 'POST',
    );
    await inviteModal.getByRole('button', { name: /إرسال دعوة|Send Invite/i }).click();
    const inviteResp = await inviteRespPromise;
    expect(inviteResp.status()).toBeLessThan(300);

    const inv = runHelper(['get-invite-token', bmEmail]);
    expect(inv.token).toBeTruthy();

    await page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
    await page.goto(`${WEB_BASE}/accept-invitation?token=${encodeURIComponent(inv.token)}`, {
      waitUntil: 'networkidle',
    });
    const acceptInputs = page.locator('form input');
    await acceptInputs.nth(0).fill('UAT Gate Branch Manager');
    await acceptInputs.nth(1).fill('0508877665');
    await acceptInputs.nth(2).fill(UAT_PASSWORD);
    const acceptRespPromise = page.waitForResponse(
      (r) => r.url().includes('/company/invitations/accept') && r.request().method() === 'POST',
    );
    await page.locator('form button[type="submit"]').click();
    const acceptResp = await acceptRespPromise;
    expect(acceptResp.status()).toBeLessThan(300);

    // 4. Genuine End-to-End Financial Journey (Workday -> Shift -> Sales/Count -> Handover -> Confirm -> Daily Report -> Operation -> Approve -> Final Approve -> Immutability -> Settlement)
    let bmActivePw = UAT_PASSWORD;
    let bmMobileLogin = await request.post(`${API_BASE}/branch-manager/auth/login`, {
      data: { identifier: bmEmail, password: bmActivePw },
    });
    if (!bmMobileLogin.ok()) {
      const firstLogin = await request.post(`${API_BASE}/branch-manager/auth/first-login`, {
        data: { identifier: bmEmail, password: bmActivePw },
      });
      expect(firstLogin.ok()).toBeTruthy();
      const flJson = await firstLogin.json();
      const flToken = flJson.data?.token;
      expect(flToken).toBeTruthy();
      if (flJson.data?.requires_password_reset) {
        const resetResp = await request.post(`${API_BASE}/branch-manager/auth/reset-password-first-login`, {
          headers: { Authorization: `Bearer ${flToken}` },
          data: { password: UAT_NEW_PASSWORD, password_confirmation: UAT_NEW_PASSWORD },
        });
        expect(resetResp.ok()).toBeTruthy();
        bmActivePw = UAT_NEW_PASSWORD;
      }
      bmMobileLogin = await request.post(`${API_BASE}/branch-manager/auth/login`, {
        data: { identifier: bmEmail, password: bmActivePw },
      });
    }
    expect(bmMobileLogin.ok()).toBeTruthy();
    const bmLoginJson = await bmMobileLogin.json();
    const bmToken = bmLoginJson.data?.token ?? bmLoginJson.access_token ?? bmLoginJson.accessToken;
    const bmMobileId = bmLoginJson.data?.user?.id;
    expect(bmToken).toBeTruthy();
    expect(bmMobileId).toBeTruthy();

    // 4a. Start Branch Manager Workday
    const workdayCurrent = await request.get(`${API_BASE}/branch-manager/workday/current`, {
      headers: { Authorization: `Bearer ${bmToken}` },
    });
    if (!workdayCurrent.ok()) {
      throw new Error(`workday/current ${workdayCurrent.status()}: ${await workdayCurrent.text()}`);
    }
    const wdJson = await workdayCurrent.json();
    const dayId = wdJson.data?.shift?.id ?? wdJson.data?.id;
    expect(dayId).toBeTruthy();

    const workdayStart = await request.post(`${API_BASE}/branch-manager/workday/start`, {
      headers: { Authorization: `Bearer ${bmToken}` },
    });
    if (!workdayStart.ok()) {
      throw new Error(`workday/start ${workdayStart.status()}: ${await workdayStart.text()}`);
    }

    // 4b. Create Cashier -> Assign Shift -> Start Shift
    const cashierEmail = `cashier-gate-${Date.now()}@uat.test`;
    const cashierCreated = runHelper(['create-cashier', bmEmail, cashierEmail]);
    const cashierId = cashierCreated.cashierId;
    expect(cashierId).toBeTruthy();

    const assignResp = await request.post(`${API_BASE}/branch-manager/cashiers/assign-shifts`, {
      headers: { Authorization: `Bearer ${bmToken}` },
      data: {
        cashier_id: cashierId,
        shift_ids: [boot.shiftTemplateId],
        shift_date: new Date().toISOString().slice(0, 10),
        for_full_week: false,
      },
    });
    if (!assignResp.ok()) {
      throw new Error(`assignShifts ${assignResp.status()}: ${await assignResp.text()}`);
    }
    const assignJson = await assignResp.json();
    const shiftId = assignJson?.data?.shifts?.[0]?.id ?? assignJson?.data?.shift?.id ?? assignJson?.data?.id;
    expect(shiftId).toBeTruthy();

    const startResp = await request.post(`${API_BASE}/branch-manager/shifts/start-by-manager/${shiftId}`, {
      headers: { Authorization: `Bearer ${bmToken}` },
      data: { opening_cash: 200 },
    });
    if (!startResp.ok()) {
      throw new Error(`startShift ${startResp.status()}: ${await startResp.text()}`);
    }

    // 4c. End Cashier Shift WITH Handover to Branch Manager (sales 1200, cash 700, card 500, counted 900, handover 900)
    const endHandoverResp = await request.post(`${API_BASE}/branch-manager/shifts/${shiftId}/end-with-handover`, {
      headers: { Authorization: `Bearer ${bmToken}`, 'Idempotency-Key': `uat-end-ho-${Date.now()}` },
      data: {
        total_sales: 1200,
        cash_collected: 700,
        card_payments: 500,
        counted_cash: 900,
        pending_incoming_cash: 0,
        handover_to_type: 'branch_manager',
        branch_manager_id: bmMobileId,
        handover_amount: 900,
        handover_notes: 'UAT Gate Shift Handover',
      },
    });
    if (!endHandoverResp.ok()) {
      throw new Error(`endWithHandover ${endHandoverResp.status()}: ${await endHandoverResp.text()}`);
    }
    const endHoJson = await endHandoverResp.json();
    let handoverId =
      endHoJson?.data?.handover?.id ??
      endHoJson?.data?.handover_id ??
      endHoJson?.data?.shift?.handover_status?.id ??
      endHoJson?.data?.shift?.handover?.id;
    if (!handoverId) {
      const wdCur2 = await request.get(`${API_BASE}/branch-manager/workday/current`, {
        headers: { Authorization: `Bearer ${bmToken}` },
      });
      const wdCur2Json = await wdCur2.json();
      const toBm = wdCur2Json?.data?.handovers_details?.to_branch_manager;
      if (Array.isArray(toBm) && toBm.length > 0) {
        handoverId = toBm[0].id ?? toBm[0].handover_id;
      }
    }
    if (!handoverId) {
      const hoList = await request.get(`${API_BASE}/branch-manager/workday/handoffs`, {
        headers: { Authorization: `Bearer ${bmToken}` },
      });
      const hoListJson = await hoList.json();
      throw new Error(`Could not resolve handoverId; endHo=${JSON.stringify(endHoJson)} hoList=${JSON.stringify(hoListJson)}`);
    }

    // 4d. Confirm Receipt (Handover Approve)
    const approveHoResp = await request.post(`${API_BASE}/branch-manager/workday/handoffs/approve`, {
      headers: { Authorization: `Bearer ${bmToken}`, 'Idempotency-Key': `uat-app-ho-${Date.now()}` },
      data: { handover_id: handoverId, confirmed_amount: 900 },
    });
    if (!approveHoResp.ok()) {
      throw new Error(`approveHandoff ${approveHoResp.status()}: ${await approveHoResp.text()}`);
    }

    // 4e. End Branch Manager Workday & Submit Daily Report -> creates REAL Operation in asab_operations
    const endWdResp = await request.post(`${API_BASE}/branch-manager/workday/end`, {
      headers: { Authorization: `Bearer ${bmToken}`, 'Idempotency-Key': `uat-end-wd-${Date.now()}` },
      data: {
        manager_workday_id: dayId,
        handover_timing: 'today',
        total_sales: 1200,
        cash_collected: 700,
        card_payments: 500,
      },
    });
    if (!endWdResp.ok()) {
      throw new Error(`workday/end ${endWdResp.status()}: ${await endWdResp.text()}`);
    }

    const dailyCloseGet = await request.get(`${API_BASE}/branch-manager/workday/daily-close`, {
      headers: { Authorization: `Bearer ${bmToken}` },
    });
    if (!dailyCloseGet.ok()) {
      throw new Error(`daily-close GET ${dailyCloseGet.status()}: ${await dailyCloseGet.text()}`);
    }
    const dcJson = await dailyCloseGet.json();
    const expectedRevision = dcJson?.data?.revision?.revision_number ?? dcJson?.data?.expected_revision ?? 1;

    const submitDcResp = await request.post(`${API_BASE}/branch-manager/workday/daily-close/submit`, {
      headers: { Authorization: `Bearer ${bmToken}`, 'Idempotency-Key': crypto.randomUUID() },
      data: {
        branch_manager_shift_id: dayId,
        expected_revision: expectedRevision,
        final_notes: 'UAT Gate Daily Report Submit',
      },
    });
    if (!submitDcResp.ok()) {
      throw new Error(`daily-close/submit ${submitDcResp.status()}: ${await submitDcResp.text()}`);
    }

    // 4f. Discover the REAL Operation produced by daily-close/submit via Accountant API
    const accLogin = await request.post(`${API_BASE}/auth/login`, {
      data: { email: boot.accAEmail, password: UAT_PASSWORD },
    });
    expect(accLogin.ok()).toBeTruthy();
    const accToken = (await accLogin.json()).accessToken;

    const opsResp = await request.get(`${API_BASE}/company/me/operations?pageSize=20`, {
      headers: { Authorization: `Bearer ${accToken}` },
    });
    expect(opsResp.ok()).toBeTruthy();
    const opsJson = await opsResp.json();
    const opsList: any[] = opsJson.data ?? [];
    expect(opsList.length).toBeGreaterThan(0);
    const realOp =
      opsList.find(
        (op) =>
          op?.payload?.managerShiftId === dayId ||
          op?.payload?.legacyShiftId === shiftId ||
          op?.payload?.pkg6Review?.day_id === dayId ||
          (Array.isArray(op?.payload?.pkg6Review?.member_shift_ids) &&
            op.payload.pkg6Review.member_shift_ids.includes(shiftId)),
      ) ??
      (() => {
        throw new Error(`No matching shift operation found for dayId=${dayId}, shiftId=${shiftId}`);
      })();
    const operationId = realOp.id;
    expect(operationId).toBeTruthy();

    // Company B Isolation against real operation
    const caBLogin = await request.post(`${API_BASE}/auth/login`, {
      data: { email: boot.caBEmail, password: UAT_PASSWORD },
    });
    expect(caBLogin.ok()).toBeTruthy();
    const caBToken = (await caBLogin.json()).accessToken;
    const crossResp = await request.get(`${API_BASE}/company/me/operations/${operationId}`, {
      headers: { Authorization: `Bearer ${caBToken}` },
    });
    expect([403, 404]).toContain(crossResp.status());

    // 4g. Accountant Approve real Operation
    const accApprove = await request.post(`${API_BASE}/company/me/operations/${operationId}/approve`, {
      headers: { Authorization: `Bearer ${accToken}` },
      data: { notes: 'UAT Gate Accountant Approved' },
    });
    if (!accApprove.ok()) {
      throw new Error(`accApprove ${accApprove.status()}: ${await accApprove.text()}`);
    }

    // 4h. Head Accountant Final Approve real Operation (Idempotent)
    const headLogin = await request.post(`${API_BASE}/auth/login`, {
      data: { email: boot.headAEmail, password: UAT_PASSWORD },
    });
    expect(headLogin.ok()).toBeTruthy();
    const headToken = (await headLogin.json()).accessToken;

    const finalKey = `uat-final-${Date.now()}`;
    const final1 = await request.post(`${API_BASE}/company/me/operations/${operationId}/final-approve`, {
      headers: { Authorization: `Bearer ${headToken}`, 'Idempotency-Key': finalKey },
      data: { notes: 'UAT Gate Head Final Approved' },
    });
    if (!final1.ok()) {
      throw new Error(`final1 ${final1.status()}: ${await final1.text()}`);
    }
    const final2 = await request.post(`${API_BASE}/company/me/operations/${operationId}/final-approve`, {
      headers: { Authorization: `Bearer ${headToken}`, 'Idempotency-Key': finalKey },
      data: { notes: 'UAT Gate Head Final Approved' },
    });
    if (!final2.ok()) {
      throw new Error(`final2 ${final2.status()}: ${await final2.text()}`);
    }

    // 4i. Prove Immutability after Final Close (both re-approve and re-submit/edit must fail)
    const immutableOpEdit = await request.post(`${API_BASE}/company/me/operations/${operationId}/approve`, {
      headers: { Authorization: `Bearer ${accToken}` },
      data: { notes: 'Should be blocked after final-approved' },
    });
    expect([409, 422]).toContain(immutableOpEdit.status());

    const immutableReportEdit = await request.post(`${API_BASE}/branch-manager/workday/daily-close/submit`, {
      headers: { Authorization: `Bearer ${bmToken}`, 'Idempotency-Key': crypto.randomUUID() },
      data: { branch_manager_shift_id: dayId, expected_revision: expectedRevision },
    });
    expect([409, 422]).toContain(immutableReportEdit.status());

    const immutablePutDailyClose = await request.put(`${API_BASE}/branch-manager/workday/daily-close`, {
      headers: { Authorization: `Bearer ${bmToken}`, 'Idempotency-Key': crypto.randomUUID() },
      data: { manager_workday_id: dayId, total_sales: 9999, cash_collected: 9999, final_notes: 'Tamper after final' },
    });
    expect([409, 422]).toContain(immutablePutDailyClose.status());

    // 4j. Balances Before & After + Custody Settlement Path (Accountant blocked 403, Brand Owner idempotent)
    const custodyBefore = await request.get(`${API_BASE}/company/me/cash-custody`, {
      headers: { Authorization: `Bearer ${accToken}` },
    });
    expect(custodyBefore.ok()).toBeTruthy();

    const settleBlocked = await request.post(`${API_BASE}/company/me/cash-custody/${boot.custodyId}/settlement-request`, {
      headers: { Authorization: `Bearer ${accToken}`, 'Idempotency-Key': `uat-settle-acc-${Date.now()}` },
      data: { amount: 150, notes: 'UAT Settlement Blocked Check' },
    });
    expect(settleBlocked.status()).toBe(403);

    const boLogin = await request.post(`${API_BASE}/auth/login`, {
      data: { email: boot.boAEmail, password: UAT_PASSWORD },
    });
    expect(boLogin.ok()).toBeTruthy();
    const boToken = (await boLogin.json()).accessToken;

    const settleKey = `uat-settle-bo-${Date.now()}`;
    const settle1 = await request.post(`${API_BASE}/company/me/cash-custody/${boot.custodyId}/settlement-request`, {
      headers: { Authorization: `Bearer ${boToken}`, 'Idempotency-Key': settleKey },
      data: { amount: 150, notes: 'UAT Gate Settlement' },
    });
    if (!settle1.ok()) {
      throw new Error(`settle1 ${settle1.status()}: ${await settle1.text()}`);
    }
    const settle2 = await request.post(`${API_BASE}/company/me/cash-custody/${boot.custodyId}/settlement-request`, {
      headers: { Authorization: `Bearer ${boToken}`, 'Idempotency-Key': settleKey },
      data: { amount: 150, notes: 'UAT Gate Settlement' },
    });
    if (!settle2.ok()) {
      throw new Error(`settle2 ${settle2.status()}: ${await settle2.text()}`);
    }

    const settleExecBlocked = await request.post(`${API_BASE}/company/me/cash-custody/${boot.custodyId}/settle`, {
      headers: { Authorization: `Bearer ${boToken}`, 'Idempotency-Key': crypto.randomUUID() },
      data: { newDepositHalalas: 5000 },
    });
    expect(settleExecBlocked.status()).toBe(422);

    const settleExecKey = crypto.randomUUID();
    const settleExec1 = await request.post(`${API_BASE}/company/me/cash-custody/${boot.custodyId}/settle`, {
      headers: { Authorization: `Bearer ${boToken}`, 'Idempotency-Key': settleExecKey },
      data: { newDepositHalalas: 0 },
    });
    expect(settleExec1.ok()).toBeTruthy();
    const settleExec2 = await request.post(`${API_BASE}/company/me/cash-custody/${boot.custodyId}/settle`, {
      headers: { Authorization: `Bearer ${boToken}`, 'Idempotency-Key': settleExecKey },
      data: { newDepositHalalas: 0 },
    });
    expect(settleExec2.ok()).toBeTruthy();

    const dbState = runHelper([
      'verify-state',
      boot.custodyId,
      operationId,
      bmEmail,
      supEmail,
      String(shiftId),
    ]);
    expect(dbState.settlementCount).toBe(1);
    expect(dbState.opStatus).toBe('final-approved');
    expect(['completed', 'closed']).toContain(dbState.shiftStatus);

    fs.writeFileSync(
      path.join(EVIDENCE_DIR, 'uat_gate_trace.json'),
      JSON.stringify(
        {
          supEmail,
          bmEmail,
          cashierEmail,
          dayId,
          shiftId,
          handoverId,
          operationId,
          immutabilityChecks: {
            postFinalApproveStatus: immutableOpEdit.status(),
            postFinalReportResubmitStatus: immutableReportEdit.status(),
            postFinalPutDailyCloseStatus: immutablePutDailyClose.status(),
          },
          accountantCustodyWriteStatus: settleBlocked.status(),
          dbState,
        },
        null,
        2,
      ),
    );
  });
});
