import { chromium, expect, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { AccountantShiftReview, CompanyShell, enMoney, expectPanelLine, locateIncomingOrderOnNewRequests } from '../ui/dashboard';
import { branchCatalogue, linkedMobileItem } from './catalogue';
import { amount, get, id, need, rows, type Runtime, type UatConfig } from './runtime';

type Role = 'accountant' | 'head' | 'procurement';
type Portal = 'CompanyDashboard' | 'ASABPrototype';
type MutationAllowlist = (method: string, path: string) => boolean;

type DashboardRuntime = Pick<Runtime, "admin"> & { cfg: Pick<UatConfig, "apiOrigin" | "dashboardOrigin"> };

async function openDashboard<T>(rt: DashboardRuntime, role: Role, portal: Portal, run: (page: Page) => Promise<T>,
  mayWrite: MutationAllowlist = () => false, lang: 'en' | 'ar' = 'en') {
  const session = await rt.admin(role);
  const exe = process.env.ASSAB_UAT_CHROMIUM_EXECUTABLE;
  const browser = await chromium.launch(exe ? { executablePath: exe } : {});
  try {
    const context = await browser.newContext({ locale: lang === 'ar' ? 'ar-SA' : 'en-US', timezoneId: 'Asia/Riyadh', serviceWorkers: 'block' });
    const page = await context.newPage();
    const origins = new Set([rt.cfg.apiOrigin, rt.cfg.dashboardOrigin]);
    await context.route('**/*', async route => {
      const req = route.request();
      const uri = new URL(req.url());
      const method = req.method();
      if (!origins.has(uri.origin)) return route.abort();
      if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return route.continue();
      if (uri.origin === rt.cfg.apiOrigin && (uri.pathname === '/api/v1/auth/refresh' || mayWrite(method, uri.pathname))) {
        return route.continue();
      }
      return route.abort();
    });
    await page.addInitScript(({ dashboard, tokens, role, portal, lang }) => {
      if (location.origin !== dashboard) return;
      localStorage.setItem('asab.tokens', tokens);
      sessionStorage.setItem('asab.tokens', tokens);
      localStorage.setItem('asab_entry_selection', JSON.stringify({ slug: 'asab/' + portal, role }));
      localStorage.setItem('asab_lang', lang);
    }, {
      dashboard: rt.cfg.dashboardOrigin, portal, role, lang,
      tokens: JSON.stringify({ accessToken: session.accessToken, refreshToken: session.refreshToken }),
    });
    const sessionReady = page.waitForResponse(r => r.url() === `${rt.cfg.apiOrigin}/api/v1/auth/me` && r.ok(), { timeout: 40_000 });
    await Promise.all([sessionReady, page.goto(rt.cfg.dashboardOrigin + '/')]);
    return await run(page);
  } finally {
    await browser.close();
  }
}

export async function dashboardNavigation(rt: Runtime) {
  const labels: Array<[string, string, string]> = [
    ['Shift Management', 'إدارة الشفتات', 'Shifts Module'], ['Sales', 'المبيعات', 'Sales Module'],
    ['Expenses', 'المصروفات', 'Expenses Module'], ['Cash Custody Management', 'إدارة العهد النقدية', 'Petty Cash Management'],
    ['Employee Accounts', 'كشف حساب الموظفين', 'Employee Accounts & Cash Custody'],
    ['Inventory', 'المخزون', 'Inventory Module'], ['Waste & Spoilage', 'الهدر والتالف', 'Waste & Spoilage Module'],
    ['Purchases', 'المشتريات', 'Purchases Module'],
  ];
  await openDashboard(rt, 'accountant', 'CompanyDashboard', async page => {
    const shell = new CompanyShell(page);
    for (const [en, ar, heading] of labels) {
      await shell.go(en, ar);
      await expect(page.getByRole('heading', { name: heading, exact: true }), `${en} loads its module`).toBeVisible();
    }
  });
  await openDashboard(rt, 'accountant', 'CompanyDashboard', async page => {
    const shell = new CompanyShell(page);
    await expect(shell.nav('المخزون', 'المخزون')).toBeVisible();
    await expect(shell.nav('المصروفات', 'المصروفات')).toBeVisible();
  }, undefined, 'ar');
  return { signedInSurfaces: ['accountant EN', 'accountant AR'], modulesNavigated: labels.map(([en]) => en) };
}

export async function dashboardShift(rt: Runtime) {
  const shiftId = rt.refs.shiftOperation;
  need(shiftId, 'No new shift operation to verify in the review queue.');
  const { api } = await rt.admin('accountant');
  const { api: head } = await rt.admin('head');
  const list = rows(await get(api, 'operations', 'Accountant shift operations list', {
    moduleKey: 'shifts', branchId: rt.cfg.branchAId, pageSize: 100,
  }));
  const listRow = list.find((row: any) => row.id === shiftId);
  const op = await get(api, `operations/${shiftId}`, 'Shift operation reference');
  const publicId = id(op.publicId);
  const listReportReviewPhase = typeof listRow?.reportReview?.phase === 'string' ? listRow.reportReview.phase : null;
  const reportReviewPhase = typeof op.reportReview?.phase === 'string' ? op.reportReview.phase : null;
  expect(listReportReviewPhase, 'Submitted shift list row exposes accountant_review phase').toBe('accountant_review');
  expect(reportReviewPhase, 'Submitted shift detail exposes accountant_review phase').toBe('accountant_review');
  await rt.allowWrites();
  return openDashboard(rt, 'accountant', 'CompanyDashboard', async page => {
    const view = new AccountantShiftReview(page);
    await view.open();
    const panel = await view.expand(publicId);
    await expect(panel.getByText(/^Physically counted$/)).toBeVisible();
    await expectPanelLine(panel, 'Gross sales (including VAT)', enMoney(11500));
    await expectPanelLine(panel, 'Card total', enMoney(5000));
    await expectPanelLine(panel, 'Aggregators (before commission)', enMoney(2500));
    await expectPanelLine(panel, 'Expected cash', enMoney(4000));
    await expectPanelLine(panel, 'Counted cash', enMoney(4000));
    const approval = view.approveButton(publicId);
    const accountantApproveButtonEnabled = await approval.count() === 1 && await approval.isEnabled();
    expect(accountantApproveButtonEnabled, 'Accountant Approve button is enabled at accountant_review').toBe(true);
    const approvalResponse = page.waitForResponse(r => r.request().method() === 'POST' &&
      r.url() === `${rt.cfg.apiOrigin}/api/v1/operations/${shiftId}/approve`);
    const [response] = await Promise.all([approvalResponse, approval.click()]);
    expect(response.ok(), `Shift UI approval returned HTTP ${response.status()}`).toBe(true);
    const approvedBody = await response.json();
    expect(approvedBody?.status).toBe('approved');
    expect(approvedBody?.reportReview?.phase).toBe('head_review');
    await expect(view.approveButton(publicId)).toHaveCount(0, { timeout: 15_000 });
    const refreshed = await get(api, `operations/${shiftId}`, 'Read approved shift after UI transition');
    expect(refreshed.status).toBe('approved');
    expect(refreshed.reportReview?.phase).toBe('head_review');
    const headPending = rows(await get(head, 'head/operations/pending', 'Head Accountant pending shifts queue', {
      moduleKey: 'shifts', pageSize: 100,
    }));
    const headRow = headPending.find((row: any) => row.id === shiftId);
    expect(headRow?.status, 'Transitioned shift appears in Head pending queue').toBe('approved');
    expect(headRow?.reportReview?.phase, 'Transitioned shift carries head_review phase').toBe('head_review');
    return {
      publicId,
      figuresVerified: [11500, 5000, 2500, 4000, 4000],
      currency: 'halalas',
      listReportReviewPhase,
      reportReviewPhase,
      accountantApproveButtonEnabled,
      approvedViaUi: true,
      transitionedStatus: refreshed.status,
      transitionedPhase: refreshed.reportReview?.phase,
    };
  }, (method, path) => method === 'POST' && path === `/api/v1/operations/${shiftId}/approve`);
}

export function catalogMatchesRelease(
  earlierRelease: { backend?: { sha?: unknown }; dashboard?: { sha?: unknown } } | undefined,
  cfg: Pick<UatConfig, 'backendSha' | 'dashboardSha' | 'purchase'>,
): boolean {
  const backend = earlierRelease?.backend?.sha;
  const dashboard = earlierRelease?.dashboard?.sha;
  if (typeof backend !== 'string' || typeof dashboard !== 'string') return false;
  if (backend === cfg.backendSha && dashboard === cfg.dashboardSha) return true;
  const pinned = cfg.purchase?.catalogRelease;
  return Boolean(
    pinned
    && /^[0-9a-f]{40}$/.test(pinned.backendSha)
    && /^[0-9a-f]{40}$/.test(pinned.dashboardSha)
    && backend === pinned.backendSha
    && dashboard === pinned.dashboardSha,
  );
}

const procurementItems = '/api/v1/company/me/procurement/items';

export async function createPurchaseCatalog(rt: DashboardRuntime & Pick<Runtime, "allowWrites" | "label" | "record">) {
  const { api } = await rt.admin('procurement');
  const viewCatalog = async () => rows(await get(api, procurementItems.slice('/api/v1/'.length), 'Company procurement items'));
  const items = [
    { name: `UAT ${rt.label} Flour`, unit: 'kg', price: '45.00' },
    { name: `UAT ${rt.label} Cups`, unit: 'piece', price: '12.00' },
  ];
  const existing = await viewCatalog();
  need(items.every(item => !existing.some(e => e.name === item.name)), 'The fixture item names already exist.');
  await rt.allowWrites();
  return openDashboard(rt, 'procurement', 'CompanyDashboard', async page => {
    const shell = new CompanyShell(page);
    await shell.go('Items', 'الأصناف');
    const productIds = [];
    for (const [idx, item] of items.entries()) {
      await page.getByRole('button', { name: /^(New Item|صنف جديد)$/ }).click();
      const modal = page.getByRole('dialog', { name: /^(New Item|صنف جديد)$/ });
      await modal.locator('#item-name').fill(item.name);
      await modal.locator('#item-unit').fill(item.unit);
      await modal.locator('#item-price').fill(item.price);
      const savedResponse = page.waitForResponse(r => r.request().method() === 'POST' &&
        r.url() === rt.cfg.apiOrigin + procurementItems && r.ok());
      await Promise.all([savedResponse, modal.getByRole('button', { name: /^(Add|إضافة)$/ }).click()]);
      await expect(modal).toBeHidden();
      const list = await viewCatalog();
      const saved = list.find(e => e.name === item.name);
      const itemId = rt.record(`purchaseCatalogItem${idx + 1}`, saved?.id);
      expect(saved.unit).toBe(item.unit);
      expect(saved.lastPriceHalalas ?? saved.defaultPriceHalalas).toBe(amount(item.price));
      await expect(page.getByText(item.name, { exact: true })).toBeVisible();
      productIds.push(itemId);
    }
    return { productIds, names: items.map(x => x.name), pricesBeforeVatHalalas: [4500, 1200] };
  }, (method, path) => method === 'POST' && path === procurementItems);
}

export async function approvePurchaseOrder(rt: Runtime) {
  need(process.env.ASSAB_UAT_PURCHASE_RESUME === 'true', 'Run the purchase continuation after verifying catalogue links and submitting the fixture request in the APK.');
  const { pendingOrderId, catalogReport, setupEvidence } = rt.cfg.purchase ?? {};
  need(pendingOrderId && catalogReport && setupEvidence && existsSync(catalogReport) && existsSync(setupEvidence),
    'Attach the completed catalog report and SETUP-00 evidence, and record the synthetic APK order ID.');
  const earlier = JSON.parse(readFileSync(catalogReport, 'utf8'));
  const setup = JSON.parse(readFileSync(setupEvidence, 'utf8'));
  const seeded = earlier?.cases?.find((c: any) => c.id === 'PUR-00' && c.status === 'PASS')?.evidence;
  need(earlier.complete && earlier.syntheticBranchId === rt.cfg.branchAId &&
    catalogMatchesRelease(earlier.release, rt.cfg) &&
    typeof earlier.label === 'string' && /^UAT-\d{8}-[a-f0-9]{8}$/.test(earlier.label) &&
    Array.isArray(seeded?.productIds) && new Set(seeded.productIds).size === 2 && seeded.productIds.length === 2 &&
    Array.isArray(seeded.names) && seeded.names.length === 2 && new Set(seeded.names).size === 2 &&
    seeded.names.every((name: unknown) => typeof name === 'string' && name.startsWith(`UAT ${earlier.label} `)),
  'The catalog proof must identify two new items on this branch and release.');
  need(setup?.orderId === pendingOrderId && setup?.catalogLinksVerified === true &&
    setup?.apkPricePreviewVerified === true && rt.cfg.apkBuild !== undefined && setup.apkBuild === rt.cfg.apkBuild &&
    Array.isArray(setup.evidenceRefs) && setup.evidenceRefs.length > 0 &&
    setup.evidenceRefs.every((ref: unknown) => typeof ref === 'string' && ref.trim()) &&
    Array.isArray(setup.productIds) && setup.productIds.length === 2 &&
    seeded.productIds.every((item: string) => setup.productIds.includes(item)),
  'SETUP-00 evidence must show both items linked, the APK price preview, and the matching order ID.');
  need(rt.cfg.branchBId, 'Configure the second synthetic branch to verify SETUP-00 links.');
  await rt.checkBranch(rt.cfg.branchBId);
  const [{ api }, { api: bmA }, { api: bmB }] = await Promise.all([
    rt.admin('procurement'), rt.mobile('managerA'), rt.mobile('managerB'),
  ]);
  const productMap = new Map<string, string>();
  for (const [index, name] of (seeded.names as string[]).entries()) {
    const catalogId = id(seeded.productIds[index]);
    const matching = rows(await get(api, 'company/me/procurement/items', 'Read campaign catalog item', { search: name, pageSize: 100 }));
    const product = matching.find(row => row.id === catalogId && row.name === name);
    need(product && typeof product.unit === 'string' && product.unit.trim(), 'The original campaign item is missing in the Dashboard catalog.');
    const [branchAItems, branchBItems] = await Promise.all([branchCatalogue(bmA, name), branchCatalogue(bmB, name)]);
    const mobileId = linkedMobileItem(branchAItems, product);
    need(linkedMobileItem(branchBItems, product) === mobileId, 'The branches disagree on the campaign mobile item ID.');
    productMap.set(name, mobileId);
  }
  const orderId = id(pendingOrderId);
  const endpoint = `company/me/procurement/purchase-orders/${orderId}`;
  const request = await get(api, endpoint, 'Review fixture purchase order');
  need(request.id === orderId && request.branchId === rt.cfg.branchAId &&
    request.orderType === 'via_purchasing_officer' &&
    ['pending', 'emergency'].includes(request.status) &&
    request.items?.length === 2 &&
    new Set(request.items.map((x: any) => x.itemId)).size === 2 &&
    request.items.every((x: any) => productMap.get(x.name) === x.itemId),
  'The order must be an incoming procurement order with two current UAT items from branch A.');
  const orderNumber = id(request.orderNumber);
  await rt.allowWrites();
  rt.record('procurementOrder', orderId);
  return openDashboard(rt, 'procurement', 'CompanyDashboard', async page => {
    const shell = new CompanyShell(page);
    await shell.go('New Requests', 'الطلبات الجديدة');
    const toggle = await locateIncomingOrderOnNewRequests(page, orderNumber);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    for (const item of request.items) await expect(page.getByText(item.name, { exact: true })).toBeVisible();
    const approval = page.waitForResponse(r => r.request().method() === 'POST' &&
      r.url() === `${rt.cfg.apiOrigin}/api/v1/${endpoint}/approve`);
    const action = toggle.locator('..').getByRole('button', { name: /^(Approve|اعتماد)$/ });
    const [response] = await Promise.all([approval, action.click()]);
    expect(response.ok(), `Procurement approval returned HTTP ${response.status()}`).toBe(true);
    await expect(toggle).toBeHidden({ timeout: 15_000 });
    const updated = await get(api, endpoint, 'Read approved procurement order');
    expect(updated.status).toBe('confirmed');
    expect(updated.decidedAt).toBeTruthy();
    for (const line of updated.items) {
      expect(line.quantityConfirmed).toBe(request.items.find((i: any) => i.orderItemId === line.orderItemId)?.quantityOrdered);
      expect(line.status).toBe('confirmed');
    }
    return { orderId, orderNumber, status: updated.status, lines: updated.items.length,
      catalogProductIds: seeded.productIds, mobileProductIds: [...productMap.values()], apkBuild: setup.apkBuild };
  }, (method, path) => method === 'POST' && path === `/api/v1/${endpoint}/approve`);
}
