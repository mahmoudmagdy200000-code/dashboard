import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';
import { AccountantShiftReview, CompanyShell, HeadModule, locateIncomingOrderOnNewRequests } from '../../src/ui/dashboard';

const LOCAL_URL = process.env.LOCAL_DASHBOARD_URL;
const COMPANY_ID = '82e5430b-24c2-5e40-9b9c-ca1134834cad';
const BRAND_ID = '01a20d12-dc21-703a-a444-cfeab6b01fe8';
const BRANCH_ID = 'e0f487e6-c377-54eb-9eed-7e149b0970f1';

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
  'access-control-allow-headers': 'Authorization,Content-Type,Accept,Accept-Language,Idempotency-Key',
};

async function fulfillJson(route: Route, body: unknown, status = 200) {
  await route.fulfill({
    status,
    headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function roleGrants(role: 'procurement' | 'accountant' | 'head') {
  if (role === 'accountant') {
    return [{
      key: 'accountant',
      scope: 'brand',
      brandIds: [BRAND_ID],
      restaurantIds: [],
      branchIds: [],
      moduleKeys: [],
    }];
  }
  return [{
    key: role,
    scope: 'all',
    brandIds: [],
    restaurantIds: [],
    branchIds: [],
    moduleKeys: [],
  }];
}

async function openLocalDashboard(page: Page, localOrigin: string, role: 'procurement' | 'accountant' | 'head') {
  await page.addInitScript(({ origin, roleName }) => {
    if (location.origin !== origin) return;
    const tokens = JSON.stringify({ accessToken: 'local-uat-token', refreshToken: 'local-uat-refresh' });
    localStorage.setItem('asab.tokens', tokens);
    sessionStorage.setItem('asab.tokens', tokens);
    localStorage.setItem('asab_entry_selection', JSON.stringify({ slug: 'asab/CompanyDashboard', role: roleName }));
    localStorage.setItem('asab_lang', 'en');
  }, { origin: localOrigin, roleName: role });

  const meLoaded = page.waitForResponse(
    res => res.url().endsWith('/api/v1/auth/me') && res.ok(),
    { timeout: 30_000 },
  );
  await Promise.all([meLoaded, page.goto(`${localOrigin}/`, { waitUntil: 'domcontentloaded' })]);
}

type ShiftReviewMeta = {
  phase: string | null;
  day_id: string;
  return_reason?: string;
  return_cycle?: string;
};

function makeShiftOperation(opts: {
  id: string;
  publicId: string;
  status: 'pending' | 'approved' | 'rejected' | 'final-approved';
  phase: string | null;
}) {
  const review: ShiftReviewMeta | null = opts.phase === null ? null : { phase: opts.phase, day_id: 'day-20261130' };
  const payloadReview: ShiftReviewMeta | undefined = review ?? undefined;
  return {
    id: opts.id,
    publicId: opts.publicId,
    branchId: BRANCH_ID,
    branchName: 'Mohamed Demo Branch 1120',
    brandId: BRAND_ID,
    brandName: 'Mohamed Demo Brand 1120',
    date: '2026-11-30',
    moduleKey: 'shifts',
    workflowKind: 'unknown',
    sourceModule: 'shift',
    sourceId: `src-${opts.id}`,
    amount: 11500,
    amountHalalas: 11500,
    match: 'exact',
    diffNote: null,
    origin: 'mobile',
    attachmentCount: 0,
    reportReview: review,
    status: opts.status,
    submittedAt: '2026-11-30T18:00:00Z',
    operationDate: '2026-11-30T18:00:00Z',
    createdAt: '2026-11-30T18:00:00Z',
    payload: {
      shiftId: `admin-shift-${opts.id}`,
      legacyShiftId: `legacy-shift-${opts.id}`,
      salesHalalas: 11500,
      cardTotalHalalas: 5000,
      aggregatorTotalsHalalas: 2500,
      cashExpectedHalalas: 4000,
      cashActualHalalas: 4000,
      varianceHalalas: 0,
      cashCountState: 'counted',
      ...(payloadReview ? { pkg6Review: payloadReview } : {}),
    } as {
      shiftId: string;
      legacyShiftId: string;
      salesHalalas: number;
      cardTotalHalalas: number;
      aggregatorTotalsHalalas: number;
      cashExpectedHalalas: number;
      cashActualHalalas: number;
      varianceHalalas: number;
      cashCountState: string;
      pkg6Review?: ShiftReviewMeta;
    },
    auditTrail: [],
  };
}

test.describe('Local Dashboard fixes (PUR-01 & Shift reportReview.phase)', () => {
  test.skip(!LOCAL_URL, 'Set LOCAL_DASHBOARD_URL to run local dashboard UI regression against built mockup-sandbox preview.');

  const BRANCH_2_ID = 'e0f487e6-c377-54eb-9eed-7e149b0970f2';
  const BRANCH_3_ID = 'e0f487e6-c377-54eb-9eed-7e149b0970f3';
  const SUPPLIER_ID = '01a21a2b-7414-7327-bb1d-f5a9263ec7b8';

  type SyntheticPo = ReturnType<typeof makeSyntheticPo>;

  function makeSyntheticPo(opts: {
    id: string;
    orderNumber: string;
    branchId?: string;
    branchName?: string;
    priority?: 'high' | 'normal';
    totalAmount?: number;
    submittedAt?: string;
    items?: Array<{
      orderItemId: string;
      itemId: string;
      name: string;
      unit: string;
      quantityOrdered: number;
      unitPrice: number;
    }>;
  }) {
    const items = (opts.items ?? [{
      orderItemId: `line-${opts.id}`,
      itemId: `mob-${opts.id}`,
      name: `Synthetic Item ${opts.orderNumber}`,
      unit: 'kg',
      quantityOrdered: 1,
      unitPrice: opts.totalAmount ?? 55,
    }]).map(it => ({
      ...it,
      quantityConfirmed: null as number | null,
      totalPrice: it.quantityOrdered * it.unitPrice,
      status: 'pending',
      dailyConsumption: 1,
      remainingBalance: 5,
    }));
    return {
      id: opts.id,
      orderNumber: opts.orderNumber,
      branchId: opts.branchId ?? BRANCH_ID,
      branchName: opts.branchName ?? 'Mohamed Demo Branch 1120',
      orderType: 'via_purchasing_officer',
      status: 'pending',
      statusLabel: 'Pending',
      priority: opts.priority ?? 'normal',
      supplierId: SUPPLIER_ID,
      supplierName: 'Mohamed Supplier 1',
      totalAmount: opts.totalAmount ?? items.reduce((sum, it) => sum + it.totalPrice, 0),
      totalItems: items.length,
      rejectionReason: null,
      submittedAt: opts.submittedAt ?? '2026-11-30T19:00:00Z',
      decidedAt: null as string | null,
      items,
    };
  }

  async function setupProcurementMock(
    context: BrowserContext,
    localOrigin: string,
    opts: {
      poStore: SyntheticPo[];
      branches: Array<{ id: string; name: string; brandId?: string; restaurantId?: string }>;
      delayPage1OnceMs?: number;
    },
  ) {
    const requestedPoQueries: Array<{ page: number; branchId: string | null; priority: string | null }> = [];
    const approveCalls: string[] = [];
    const legacyCreateCalls: string[] = [];
    let delayedPage1Once = false;
    const legacyOrders = [{
      id: 'legacy-ord-1',
      publicId: 'PUR-0001',
      supplierId: SUPPLIER_ID,
      supplierName: 'Mohamed Supplier 1',
      brandName: 'Mohamed Demo Brand 1120',
      status: 'draft',
      totalHalalas: 10000,
      itemsCount: 1,
      createdAt: '2026-11-30',
    }];

    await context.route('**/*', async route => {
      const req = route.request();
      const uri = new URL(req.url());
      if (uri.origin === localOrigin && !uri.pathname.startsWith('/api/')) {
        return route.continue();
      }
      if (!uri.pathname.startsWith('/api/v1/')) {
        return route.abort();
      }
      if (req.method() === 'OPTIONS') {
        return route.fulfill({ status: 204, headers: CORS_HEADERS });
      }

      const apiPath = uri.pathname.slice('/api/v1/'.length);
      if (apiPath === 'auth/me') {
        return fulfillJson(route, {
          id: 'proc-user-1',
          name: 'Mohamed Procurement',
          email: 'mohamed.procurement@mohameddemo20261120.test',
          companyId: COMPANY_ID,
          roles: roleGrants('procurement'),
        });
      }
      if (apiPath === 'company/me/subscription' || apiPath === 'subscription') {
        return fulfillJson(route, {
          id: 'sub-1',
          companyId: COMPANY_ID,
          planId: 'plan-pro',
          planCode: 'professional',
          planName: 'Professional',
          status: 'active',
        });
      }
      if (apiPath === 'company/me/lookups/branches' && req.method() === 'GET') {
        return fulfillJson(route, { data: opts.branches });
      }
      if (apiPath === 'company/me/procurement/overview') {
        return fulfillJson(route, {
          pendingCount: opts.poStore.filter(o => ['pending', 'emergency', 'variance'].includes(o.status)).length,
          groupedCount: 0,
          sentCount: 0,
        });
      }
      if (apiPath === 'company/me/procurement/purchase-orders' && req.method() === 'GET') {
        const status = uri.searchParams.get('status') ?? 'incoming';
        const branchId = uri.searchParams.get('branchId');
        const priority = uri.searchParams.get('priority');
        const pageSize = 20;
        const pageNum = Math.max(1, Number(uri.searchParams.get('page') ?? '1') || 1);
        requestedPoQueries.push({ page: pageNum, branchId, priority });

        if (opts.delayPage1OnceMs && pageNum === 1 && !branchId && !priority && !delayedPage1Once) {
          delayedPage1Once = true;
          await new Promise(resolve => setTimeout(resolve, opts.delayPage1OnceMs));
        }

        const visible = opts.poStore.filter(o => {
          if (status === 'incoming') {
            if (!['pending', 'emergency', 'variance'].includes(o.status)) return false;
          } else if (o.status !== status) {
            return false;
          }
          if (branchId && o.branchId !== branchId) return false;
          if (priority && o.priority !== priority) return false;
          return true;
        });
        const total = visible.length;
        const totalPages = Math.max(1, Math.ceil(total / pageSize));
        const slice = visible.slice((pageNum - 1) * pageSize, pageNum * pageSize);
        return fulfillJson(route, {
          data: slice,
          meta: { page: pageNum, pageSize, total, totalPages },
        });
      }
      const poDetailMatch = apiPath.match(/^company\/me\/procurement\/purchase-orders\/([^/]+)$/);
      if (poDetailMatch && req.method() === 'GET') {
        const found = opts.poStore.find(o => o.id === poDetailMatch[1] || o.orderNumber === poDetailMatch[1]);
        return found ? fulfillJson(route, found) : fulfillJson(route, { error: { code: 'NOT_FOUND' } }, 404);
      }
      const poApproveMatch = apiPath.match(/^company\/me\/procurement\/purchase-orders\/([^/]+)\/approve$/);
      if (poApproveMatch && req.method() === 'POST') {
        approveCalls.push(apiPath);
        const idx = opts.poStore.findIndex(o => o.id === poApproveMatch[1]);
        if (idx === -1) return fulfillJson(route, { error: { code: 'NOT_FOUND' } }, 404);
        opts.poStore[idx] = {
          ...opts.poStore[idx]!,
          status: 'confirmed',
          statusLabel: 'Confirmed',
          decidedAt: '2026-11-30T21:15:00Z',
          items: opts.poStore[idx]!.items.map(it => ({ ...it, quantityConfirmed: it.quantityOrdered, status: 'confirmed' })),
        };
        return fulfillJson(route, opts.poStore[idx]);
      }
      if (apiPath === 'company/me/procurement/orders' && req.method() === 'GET') {
        return fulfillJson(route, {
          data: legacyOrders,
          meta: { page: 1, pageSize: 20, total: legacyOrders.length, totalPages: 1 },
        });
      }
      if (apiPath === 'company/me/procurement/orders' && req.method() === 'POST') {
        legacyCreateCalls.push(apiPath);
        const body = req.postDataJSON() as { items?: Array<{ totalHalalas?: number }> };
        const totalHalalas = body?.items?.reduce((s, it) => s + Number(it.totalHalalas ?? 0), 0) ?? 9000;
        const created = {
          id: 'legacy-ord-2',
          publicId: 'PUR-0002',
          supplierId: SUPPLIER_ID,
          supplierName: 'Mohamed Supplier 1',
          brandName: 'Mohamed Demo Brand 1120',
          status: 'draft',
          totalHalalas,
          itemsCount: body?.items?.length ?? 1,
          createdAt: '2026-12-01',
        };
        legacyOrders.push(created);
        return fulfillJson(route, created, 201);
      }
      if (apiPath === 'company/me/procurement/items') {
        return fulfillJson(route, {
          data: [{ id: 'cat-item-1', name: 'Synthetic Oat Milk', unit: 'carton', lastPriceHalalas: 4500 }],
          meta: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
        });
      }
      if (apiPath === 'company/me/suppliers' || apiPath === 'company/me/procurement/suppliers') {
        return fulfillJson(route, {
          data: [{ id: SUPPLIER_ID, name: 'Mohamed Supplier 1', isActive: true }],
          meta: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
        });
      }
      return fulfillJson(route, { data: [], meta: { page: 1, pageSize: 20, total: 0, totalPages: 1 } });
    });

    return { requestedPoQueries, approveCalls, legacyCreateCalls };
  }

  test('PUR-01: CompanyDashboard New Requests populates role-scoped branches, filters server-side with page-1 reset, approves delayed page-2 order with page clamp, and preserves /orders flow', async ({ browser }) => {
    const localOrigin = new URL(LOCAL_URL!).origin;
    const context = await browser.newContext({ locale: 'en-US', timezoneId: 'Asia/Riyadh', serviceWorkers: 'block' });
    const page = await context.newPage();

    const poId = '01a22e37-f003-7344-aba8-1abd6cce285c';
    const poNumber = 'PO-20261130-DM94';
    const page1FirstNumber = 'PO-20261130-P101';
    const jeddahHighNumber = 'PO-20261130-JDH1';
    const itemFlour = 'UAT UAT-20261130-90bb6bec Flour';
    const itemCups = 'UAT UAT-20261130-90bb6bec Cups';

    const page1Orders = Array.from({ length: 20 }, (_, i) => {
      const code = String(101 + i);
      const isJeddah = i === 19;
      return makeSyntheticPo({
        id: `po-page1-${code}`,
        orderNumber: isJeddah ? jeddahHighNumber : `PO-20261130-P${code}`,
        branchId: isJeddah ? BRANCH_2_ID : BRANCH_ID,
        branchName: isJeddah ? 'Jeddah Branch' : 'Mohamed Demo Branch 1120',
        priority: isJeddah ? 'high' : 'normal',
        totalAmount: 50 + i,
      });
    });

    const targetOrder = makeSyntheticPo({
      id: poId,
      orderNumber: poNumber,
      branchId: BRANCH_ID,
      branchName: 'Mohamed Demo Branch 1120',
      priority: 'normal',
      submittedAt: '2026-11-30T18:30:00Z',
      items: [
        { orderItemId: 'line-flour-1', itemId: 'mob-flour-1', name: itemFlour, unit: 'kg', quantityOrdered: 2, unitPrice: 45 },
        { orderItemId: 'line-cups-2', itemId: 'mob-cups-2', name: itemCups, unit: 'piece', quantityOrdered: 2, unitPrice: 12 },
      ],
    });

    const poStore = [...page1Orders, targetOrder];
    const branches = [
      { id: BRANCH_ID, name: 'Mohamed Demo Branch 1120', brandId: BRAND_ID },
      { id: BRANCH_2_ID, name: 'Jeddah Branch', brandId: BRAND_ID },
      { id: BRANCH_3_ID, name: 'Dammam Empty Branch', brandId: BRAND_ID },
    ];
    const { requestedPoQueries, approveCalls, legacyCreateCalls } = await setupProcurementMock(context, localOrigin, {
      poStore,
      branches,
      delayPage1OnceMs: 350,
    });

    try {
      await openLocalDashboard(page, localOrigin, 'procurement');
      const shell = new CompanyShell(page);
      await shell.go('New Requests', 'الطلبات الجديدة');

      const list = page.locator('[data-testid="proc-new-orders-list"]');
      const pager = page.getByRole('navigation', { name: 'New requests pagination' });
      const page1Toggle = page.getByRole('button', { name: `Toggle details for order ${page1FirstNumber}`, exact: true });

      // Shared helper waits through the delayed initial page-1 load before inspecting Next and finding DM94 on page 2.
      const toggle = await locateIncomingOrderOnNewRequests(page, poNumber);
      await expect(list).toHaveAttribute('data-current-page', '2');
      await expect(pager).toContainText('Page 2 of 2 (21 orders)');

      // Role-scoped branch dropdown includes all authorized branches (even an empty branch not in page 2).
      const branchSelect = page.locator('#proc-new-branch-filter');
      const prioritySelect = page.locator('#proc-new-priority-filter');
      const branchOptionLabels = await branchSelect.locator('option').allTextContents();
      expect(branchOptionLabels).toEqual(['All', 'Mohamed Demo Branch 1120', 'Jeddah Branch', 'Dammam Empty Branch']);

      // Changing branch filter on page 2 resets to page 1 and uses filtered server totals cleanly (single-page result hides pager).
      await branchSelect.selectOption(BRANCH_2_ID);
      await expect(list).toHaveAttribute('data-current-page', '1');
      await expect(list).toHaveAttribute('data-total-orders', '1');
      await expect(pager).toHaveCount(0);
      await expect(page.getByRole('button', { name: `Toggle details for order ${jeddahHighNumber}`, exact: true })).toBeVisible();
      expect(requestedPoQueries.some(q => q.page === 1 && q.branchId === BRANCH_2_ID && q.priority === null)).toBe(true);

      // Selecting priority filter passes priority=high and keeps filtered total.
      await prioritySelect.selectOption('high');
      await expect(list).toHaveAttribute('data-current-page', '1');
      await expect(list).toHaveAttribute('data-total-orders', '1');
      expect(requestedPoQueries.some(q => q.page === 1 && q.branchId === BRANCH_2_ID && q.priority === 'high')).toBe(true);

      // Selecting an empty branch renders empty state cleanly with no pager and throws clearly if searched.
      await prioritySelect.selectOption('');
      await branchSelect.selectOption(BRANCH_3_ID);
      await expect(list).toHaveAttribute('data-current-page', '1');
      await expect(list).toHaveAttribute('data-total-orders', '0');
      await expect(page.getByText('No new branch orders', { exact: true })).toBeVisible();
      await expect(pager).toHaveCount(0);
      await expect(locateIncomingOrderOnNewRequests(page, poNumber)).rejects.toThrow(/empty \(0 orders\)/);

      // Clear filters resets back to unfiltered page 1 with 21 total incoming orders.
      await page.getByRole('button', { name: /Clear filters/ }).click();
      await expect(list).toHaveAttribute('data-current-page', '1');
      await expect(list).toHaveAttribute('data-total-orders', '21');
      await expect(pager).toContainText('Page 1 of 2 (21 orders)');

      // Navigate again via shared helper to DM94 on page 2 and approve it; last page-2 item removal clamps back to page 1.
      const dm94Toggle = await locateIncomingOrderOnNewRequests(page, poNumber);
      await dm94Toggle.click();
      await expect(dm94Toggle).toHaveAttribute('aria-expanded', 'true');
      await expect(page.getByText(itemFlour, { exact: true })).toBeVisible();
      await expect(page.getByText(itemCups, { exact: true })).toBeVisible();

      const approveReq = page.waitForResponse(
        res => res.request().method() === 'POST' && res.url().endsWith(`/api/v1/company/me/procurement/purchase-orders/${poId}/approve`),
      );
      const rowApprove = dm94Toggle.locator('..').getByRole('button', { name: /^(Approve|اعتماد)$/ });
      await expect(rowApprove).toBeEnabled();
      const [approveRes] = await Promise.all([approveReq, rowApprove.click()]);
      expect(approveRes.ok()).toBe(true);

      await expect(dm94Toggle).toBeHidden();
      await expect(list).toHaveAttribute('data-current-page', '1');
      await expect(list).toHaveAttribute('data-total-pages', '1');
      await expect(list).toHaveAttribute('data-total-orders', '20');
      await expect(pager).toHaveCount(0);
      await expect(page1Toggle).toBeVisible();
      expect(approveCalls).toEqual([`company/me/procurement/purchase-orders/${poId}/approve`]);
      expect(poStore.find(o => o.id === poId)?.status).toBe('confirmed');

      // Absent order error message is explicit after checking single page.
      await expect(locateIncomingOrderOnNewRequests(page, 'PO-NOT-PRESENT')).rejects.toThrow(/not found after checking all 1 page\(s\) \(20 incoming orders\)/);

      // Existing /orders creation and list flow continues working unchanged.
      await page.getByRole('button', { name: 'New Order' }).click();
      const dialog = page.getByRole('dialog', { name: 'New Purchase Order' });
      await expect(dialog).toBeVisible();
      await dialog.locator('#po-supp').selectOption(SUPPLIER_ID);
      await dialog.locator('#po-item').selectOption('cat-item-1');
      await dialog.locator('#po-qty').fill('2');
      await dialog.locator('#po-price').fill('45');
      const createOrderRes = page.waitForResponse(
        res => res.request().method() === 'POST' && res.url().endsWith('/api/v1/company/me/procurement/orders'),
      );
      await Promise.all([createOrderRes, dialog.getByRole('button', { name: 'Create' }).click()]);
      await expect(dialog).toBeHidden();
      await expect(page.getByText('PUR-0001', { exact: true })).toBeVisible();
      await expect(page.getByText('PUR-0002', { exact: true })).toBeVisible();
      expect(legacyCreateCalls).toEqual(['company/me/procurement/orders']);
    } finally {
      await context.close();
    }
  });

  test('PUR-01: locateIncomingOrderOnNewRequests waits through a delay between page-2 HTTP response and DOM render to reach page 3 and fails clearly when absent after last page', async ({ browser }) => {
    const localOrigin = new URL(LOCAL_URL!).origin;
    const context = await browser.newContext({ locale: 'en-US', timezoneId: 'Asia/Riyadh', serviceWorkers: 'block' });
    const page = await context.newPage();

    // Inject an explicit 450ms delay between XHR receiving page-2 HTTP response and Axios/React rendering page 2.
    await page.addInitScript(() => {
      const origOpen = XMLHttpRequest.prototype.open;
      const origSend = XMLHttpRequest.prototype.send;
      (window as any).__p2HttpAt = 0;
      (window as any).__p2RenderedAt = 0;

      XMLHttpRequest.prototype.open = function (method: string, url: string | URL, ...rest: any[]) {
        (this as any).__reqUrl = String(url);
        return origOpen.apply(this, [method, url, ...rest] as any);
      };
      XMLHttpRequest.prototype.send = function (...args: any[]) {
        const reqUrl = String((this as any).__reqUrl ?? '');
        if (reqUrl.includes('/procurement/purchase-orders') && /[?&]page=2(&|$)/.test(reqUrl)) {
          const origLoadEnd = this.onloadend;
          if (origLoadEnd) {
            this.onloadend = function (ev: ProgressEvent<EventTarget>) {
              const xhr = this;
              if (!(window as any).__p2HttpAt) {
                (window as any).__p2HttpAt = Date.now();
              }
              setTimeout(() => {
                origLoadEnd.call(xhr, ev);
              }, 450);
            };
          }
        }
        return origSend.apply(this, args as any);
      };

      const observer = new MutationObserver(() => {
        const el = document.querySelector('[data-testid="proc-new-orders-list"][data-list-ready="true"][data-current-page="2"]');
        if (el && (window as any).__p2HttpAt > 0 && !(window as any).__p2RenderedAt) {
          (window as any).__p2RenderedAt = Date.now();
        }
      });
      observer.observe(document, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['data-list-ready', 'data-current-page'],
      });
    });

    const page3TargetNumber = 'PO-20261201-PG3';
    const poStore: SyntheticPo[] = Array.from({ length: 42 }, (_, idx) => {
      const n = idx + 1;
      const num = n === 42 ? page3TargetNumber : `PO-20261201-${String(n).padStart(3, '0')}`;
      return makeSyntheticPo({
        id: `po-pg-${n}`,
        orderNumber: num,
        branchId: BRANCH_ID,
        branchName: 'Mohamed Demo Branch 1120',
      });
    });

    const { requestedPoQueries } = await setupProcurementMock(context, localOrigin, {
      poStore,
      branches: [{ id: BRANCH_ID, name: 'Mohamed Demo Branch 1120', brandId: BRAND_ID }],
    });

    try {
      await openLocalDashboard(page, localOrigin, 'procurement');
      const shell = new CompanyShell(page);
      await shell.go('New Requests', 'الطلبات الجديدة');

      const toggle = await locateIncomingOrderOnNewRequests(page, page3TargetNumber);
      await expect(toggle).toBeVisible();
      const list = page.locator('[data-testid="proc-new-orders-list"]');
      await expect(list).toHaveAttribute('data-current-page', '3');
      await expect(list).toHaveAttribute('data-total-pages', '3');
      await expect(page.getByRole('navigation', { name: 'New requests pagination' })).toContainText('Page 3 of 3 (42 orders)');

      expect(requestedPoQueries.slice(0, 3).map(q => q.page)).toEqual([1, 2, 3]);

      const timing = await page.evaluate(() => ({
        httpAt: (window as any).__p2HttpAt as number,
        renderedAt: (window as any).__p2RenderedAt as number,
      }));
      expect(timing.httpAt).toBeGreaterThan(0);
      expect(timing.renderedAt).toBeGreaterThan(0);
      expect(timing.renderedAt - timing.httpAt).toBeGreaterThanOrEqual(400);

      // Reload to remount New Requests at page 1 and confirm absent order error reports after last page.
      await openLocalDashboard(page, localOrigin, 'procurement');
      await shell.go('New Requests', 'الطلبات الجديدة');
      await expect(locateIncomingOrderOnNewRequests(page, 'PO-20261201-ABSENT')).rejects.toThrow(
        /not found after checking all 3 page\(s\) \(42 incoming orders\)/,
      );
    } finally {
      await context.close();
    }
  });

  test('WEB-02: Shift approval UI disables approval on recount-required, null, and unknown phases while preserving return and final approval flows', async ({ browser }) => {
    const localOrigin = new URL(LOCAL_URL!).origin;

    const opsStore = [
      makeShiftOperation({ id: 'shf-eligible-1', publicId: 'SHF-ELIGIBLE', status: 'pending', phase: 'accountant_review' }),
      makeShiftOperation({ id: 'shf-recount-2', publicId: 'SHF-RECOUNT', status: 'pending', phase: null }),
      makeShiftOperation({ id: 'shf-returned-3', publicId: 'SHF-RETURNED', status: 'pending', phase: 'head_returned' }),
      makeShiftOperation({ id: 'shf-null-4', publicId: 'SHF-NULL', status: 'pending', phase: null }),
      makeShiftOperation({ id: 'shf-unknown-5', publicId: 'SHF-UNKNOWN', status: 'pending', phase: 'mystery_phase' }),
      makeShiftOperation({ id: 'shf-head-unknown-6', publicId: 'SHF-HEAD-UNKNOWN', status: 'approved', phase: 'mystery_phase' }),
    ];
    // Simulate stored phase cleared to { phase: null, day_id } by WEB-02 read projection when recount is required.
    opsStore[1]!.reportReview = { phase: null, day_id: 'day-20261130' };
    opsStore[1]!.payload.pkg6Review = { phase: null, day_id: 'day-20261130' };
    opsStore[2]!.reportReview = { phase: 'head_returned', day_id: 'day-20261130', return_reason: 'Recheck cash slip' };
    opsStore[2]!.payload.pkg6Review = { phase: 'head_returned', day_id: 'day-20261130', return_reason: 'Recheck cash slip' };

    const accountantApproveCalls: string[] = [];
    const accountantReturnCalls: string[] = [];
    const headFinalApproveCalls: string[] = [];

    const attachRoutes = async (context: Awaited<ReturnType<typeof browser.newContext>>, role: 'accountant' | 'head') => {
      await context.route('**/*', async route => {
        const req = route.request();
        const uri = new URL(req.url());
        if (uri.origin === localOrigin && !uri.pathname.startsWith('/api/')) {
          return route.continue();
        }
        if (!uri.pathname.startsWith('/api/v1/')) {
          return route.abort();
        }
        if (req.method() === 'OPTIONS') {
          return route.fulfill({ status: 204, headers: CORS_HEADERS });
        }

        const apiPath = uri.pathname.slice('/api/v1/'.length);
        if (apiPath === 'auth/me') {
          return fulfillJson(route, {
            id: `${role}-user-1`,
            name: role === 'head' ? 'Mohamed Head' : 'Mohamed Accountant',
            email: role === 'head' ? 'mohamed.head@test' : 'mohamed.accountant@test',
            companyId: COMPANY_ID,
            roles: roleGrants(role),
          });
        }
        if (apiPath === 'company/me/subscription' || apiPath === 'subscription') {
          return fulfillJson(route, {
            id: 'sub-1',
            companyId: COMPANY_ID,
            planId: 'plan-pro',
            planCode: 'professional',
            planName: 'Professional',
            status: 'active',
          });
        }
        if (apiPath === 'lookups/rejection-reasons' && req.method() === 'GET') {
          return fulfillJson(route, {
            data: [{ key: 'cash_variance', labelAr: 'فرق نقدية يحتاج مراجعة', labelEn: 'Cash variance requires review' }],
          });
        }
        if (apiPath === 'operations' && req.method() === 'GET') {
          const mod = uri.searchParams.get('moduleKey');
          const rows = mod ? opsStore.filter(o => o.moduleKey === mod) : opsStore;
          return fulfillJson(route, {
            data: rows,
            meta: { page: 1, pageSize: 100, total: rows.length, totalPages: 1 },
          });
        }
        const detailMatch = apiPath.match(/^operations\/([^/]+)$/);
        if (detailMatch && req.method() === 'GET') {
          const found = opsStore.find(o => o.id === detailMatch[1] || o.publicId === detailMatch[1]);
          return found ? fulfillJson(route, found) : fulfillJson(route, { error: { code: 'NOT_FOUND' } }, 404);
        }
        const approveMatch = apiPath.match(/^operations\/([^/]+)\/approve$/);
        if (approveMatch && req.method() === 'POST') {
          accountantApproveCalls.push(approveMatch[1]!);
          const idx = opsStore.findIndex(o => o.id === approveMatch[1]);
          if (idx === -1) return fulfillJson(route, { error: { code: 'NOT_FOUND' } }, 404);
          opsStore[idx] = {
            ...opsStore[idx]!,
            status: 'approved',
            reportReview: { phase: 'head_review', day_id: 'day-20261130' },
            payload: {
              ...opsStore[idx]!.payload,
              pkg6Review: { phase: 'head_review', day_id: 'day-20261130' },
            },
          };
          return fulfillJson(route, opsStore[idx]);
        }
        const rejectMatch = apiPath.match(/^company\/me\/operations\/([^/]+)\/reject$/);
        if (rejectMatch && req.method() === 'POST') {
          accountantReturnCalls.push(rejectMatch[1]!);
          const idx = opsStore.findIndex(o => o.id === rejectMatch[1]);
          if (idx === -1) return fulfillJson(route, { error: { code: 'NOT_FOUND' } }, 404);
          opsStore[idx] = {
            ...opsStore[idx]!,
            status: 'rejected',
            reportReview: { phase: 'manager_returned', day_id: 'day-20261130', return_cycle: 'cycle-1' },
            payload: {
              ...opsStore[idx]!.payload,
              pkg6Review: { phase: 'manager_returned', day_id: 'day-20261130', return_cycle: 'cycle-1' },
            },
          };
          return fulfillJson(route, opsStore[idx]);
        }
        const finalMatch = apiPath.match(/^operations\/([^/]+)\/final-approve$/);
        if (finalMatch && req.method() === 'POST') {
          headFinalApproveCalls.push(finalMatch[1]!);
          const idx = opsStore.findIndex(o => o.id === finalMatch[1]);
          if (idx === -1) return fulfillJson(route, { error: { code: 'NOT_FOUND' } }, 404);
          opsStore[idx] = {
            ...opsStore[idx]!,
            status: 'final-approved',
            reportReview: { phase: 'head_review', day_id: 'day-20261130' },
            payload: {
              ...opsStore[idx]!.payload,
              pkg6Review: { phase: 'head_review', day_id: 'day-20261130' },
            },
          };
          return fulfillJson(route, opsStore[idx]);
        }
        if (apiPath === 'shifts/live') {
          return fulfillJson(route, { active: [], overdue: [], kpis: { openNow: 0, closedToday: 0, todaySalesHalalas: 0, cashGapsPendingReview: 0 } });
        }
        if (apiPath === 'shifts/history' || apiPath === 'head/operations/pending') {
          const pendingForHead = apiPath === 'head/operations/pending' ? opsStore.filter(o => o.status === 'approved') : [];
          return fulfillJson(route, { data: pendingForHead, meta: { page: 1, pageSize: 20, total: pendingForHead.length, totalPages: 1 } });
        }
        return fulfillJson(route, { data: [], meta: { page: 1, pageSize: 20, total: 0, totalPages: 1 } });
      });
    };

    // 1. Accountant reviews Shifts -> recount-required/null/unknown stay disabled in BOTH list and detail; return and approve work.
    const accCtx = await browser.newContext({ locale: 'en-US', timezoneId: 'Asia/Riyadh', serviceWorkers: 'block' });
    await attachRoutes(accCtx, 'accountant');
    try {
      const accPage = await accCtx.newPage();
      await openLocalDashboard(accPage, localOrigin, 'accountant');
      const review = new AccountantShiftReview(accPage);
      await review.open();

      await expect(review.opRow('SHF-RECOUNT')).toBeVisible();
      await expect(review.opRow('SHF-RECOUNT').getByRole('button', { name: /^(Approve|موافقة)$/ })).toBeDisabled();
      await expect(review.approveButton('SHF-RECOUNT')).toHaveCount(0);
      const recountDetail = await review.expand('SHF-RECOUNT');
      await expect(recountDetail.getByText('Review phase: —', { exact: true })).toBeVisible();
      const actionBar = accPage.getByTestId('shift-review-action-bar');
      await expect(actionBar.getByRole('button', { name: /Approve & send to head/ })).toBeDisabled();
      await expect(actionBar.getByRole('button', { name: /Return to branch manager/ })).toBeDisabled();
      await review.opRow('SHF-RECOUNT').getByRole('button', { name: 'Collapse details' }).click();

      await expect(review.opRow('SHF-NULL').getByRole('button', { name: /^(Approve|موافقة)$/ })).toBeDisabled();
      await expect(review.approveButton('SHF-NULL')).toHaveCount(0);

      await expect(review.opRow('SHF-UNKNOWN').getByRole('button', { name: /^(Approve|موافقة)$/ })).toBeDisabled();
      await expect(review.approveButton('SHF-UNKNOWN')).toHaveCount(0);

      // Return flow preserved for head_returned: approve disabled, return enabled and submits to manager_returned.
      await expect(review.opRow('SHF-RETURNED').getByRole('button', { name: /^(Approve|موافقة)$/ })).toBeDisabled();
      const returnBtn = review.opRow('SHF-RETURNED').getByRole('button', { name: 'Return to branch manager' });
      await expect(returnBtn).toBeEnabled();
      await returnBtn.click();
      const rejectDialog = accPage.getByRole('dialog');
      await expect(rejectDialog).toBeVisible();
      await rejectDialog.locator('#reject-reason-select').selectOption('cash_variance');
      await expect(rejectDialog.getByRole('button', { name: 'Confirm return' })).toBeEnabled();
      const returnRes = accPage.waitForResponse(
        res => res.request().method() === 'POST' && res.url().endsWith('/api/v1/company/me/operations/shf-returned-3/reject'),
      );
      await Promise.all([returnRes, rejectDialog.getByRole('button', { name: 'Confirm return' }).click()]);
      await expect(rejectDialog).toBeHidden();
      expect(accountantReturnCalls).toEqual(['shf-returned-3']);
      expect(opsStore[2]?.status).toBe('rejected');

      // Eligible accountant_review shift approves and moves to head_review.
      await review.expand('SHF-ELIGIBLE');
      const approveBtn = review.approveButton('SHF-ELIGIBLE');
      await expect(approveBtn).toBeEnabled();

      const approveRes = accPage.waitForResponse(
        res => res.request().method() === 'POST' && res.url().endsWith('/api/v1/operations/shf-eligible-1/approve'),
      );
      const [res] = await Promise.all([approveRes, approveBtn.click()]);
      expect(res.ok()).toBe(true);

      await expect(review.opRow('SHF-ELIGIBLE')).toBeVisible();
      await expect(review.approveButton('SHF-ELIGIBLE')).toHaveCount(0);
      await expect(accPage.getByRole('heading', { name: /With head — not final approved/ })).toBeVisible();
      await expect(review.opRow('SHF-ELIGIBLE').getByText('Report is awaiting Head Accountant review — accountant actions locked.', { exact: true }).first()).toBeVisible();
      expect(accountantApproveCalls).toEqual(['shf-eligible-1']);
      expect(opsStore[0]?.status).toBe('approved');
      expect((opsStore[0]?.reportReview as any)?.phase).toBe('head_review');
    } finally {
      await accCtx.close();
    }

    // 2. Head reviews Shifts -> unknown head phase stays blocked; transitioned SHF-ELIGIBLE final-approves cleanly.
    const headCtx = await browser.newContext({ locale: 'en-US', timezoneId: 'Asia/Riyadh', serviceWorkers: 'block' });
    await attachRoutes(headCtx, 'head');
    try {
      const headPage = await headCtx.newPage();
      await openLocalDashboard(headPage, localOrigin, 'head');
      const head = new HeadModule(headPage);
      await head.openShifts();

      await expect(head.opRow('SHF-RECOUNT')).toHaveCount(0);
      await expect(head.opRow('SHF-HEAD-UNKNOWN')).toBeVisible();
      await expect(head.finalApproveButton('SHF-HEAD-UNKNOWN')).toHaveCount(0);

      await expect(head.opRow('SHF-ELIGIBLE')).toBeVisible();
      const finalBtn = head.finalApproveButton('SHF-ELIGIBLE');
      await expect(finalBtn).toBeEnabled();
      const finalRes = headPage.waitForResponse(
        res => res.request().method() === 'POST' && res.url().endsWith('/api/v1/operations/shf-eligible-1/final-approve'),
      );
      const [res] = await Promise.all([finalRes, finalBtn.click()]);
      expect(res.ok()).toBe(true);
      expect(headFinalApproveCalls).toEqual(['shf-eligible-1']);
      expect(opsStore[0]?.status).toBe('final-approved');
    } finally {
      await headCtx.close();
    }
  });
});
