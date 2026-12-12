import { test, expect } from '@playwright/test';
import type { ApiClient, ApiResult } from '../../src/api/client';
import { manager } from '../../src/api/shiftCycle';
import { branchCatalogue, linkedMobileItem, type BranchItem } from '../../src/acceptance/catalogue';
import { catalogMatchesRelease } from '../../src/acceptance/dashboard';
import { employeeSettlement, startFixtureShift } from '../../src/acceptance/finance';
import { consumptionCoverage, wasteReport, wasteSubmitted } from '../../src/acceptance/inventory';
import { Blocked, mobileProfileBranch, type Runtime, type StockFixture } from '../../src/acceptance/runtime';

const ok = (data: unknown, status = 200): ApiResult => ({ status, body: { success: true, data } });
type Request = { method: 'GET' | 'POST'; path: string; data: unknown };

function fakeApi(handle: (request: Request) => ApiResult) {
  const calls: Request[] = [];
  const invoke = (method: Request['method'], path: string, data: unknown) => {
    const request = { method, path, data };
    calls.push(request);
    return Promise.resolve(handle(request));
  };
  const api = {
    get: (path: string, params?: unknown) => invoke('GET', path, params),
    post: (path: string, data?: unknown) => invoke('POST', path, data),
  } as ApiClient;
  return { api, calls };
}

test('reads both profile envelopes and requires the branch evidence', () => {
  const profile = { branch: { id: 'branch-A' } };
  expect(mobileProfileBranch({ data: profile, message: 'success' })).toBe('branch-A');
  expect(mobileProfileBranch({ data: 'success', message: profile })).toBe('branch-A');
  expect(mobileProfileBranch({ data: { branch: { id: 'branch-B' } }, message: profile })).toBe('branch-B');
  expect(mobileProfileBranch({ message: 'success' })).toBeUndefined();
});

const shiftId = 'shift-1';
const late = {
  id: shiftId, status: 'not_started', can_start: false, window_phase: 'late',
  requires_manager_authorization: true, start_disabled_code: 'LATE_START_REQUIRES_MANAGER',
};
const open = { id: shiftId, status: 'not_started', can_start: true, window_phase: 'normal' };
const started = { id: shiftId, status: 'in_progress' };

test('starts an in-window assignment with the cashier', async () => {
  let isStarted = false;
  const c = fakeApi(({ method }) => {
    if (method === 'POST') isStarted = true;
    return ok(isStarted ? started : open);
  });
  const bm = fakeApi(() => { throw new Error('Unexpected manager action'); });
  await expect(startFixtureShift(c.api, bm.api, shiftId, 'UAT')).resolves.toBe('cashier');
  expect(c.calls.filter(x => x.method === 'POST').map(x => x.path)).toEqual(['cashier/shifts/shift-1/start']);
  expect(bm.calls).toHaveLength(0);
});

test('uses the manager late-start route for the same assignment with an audit reason', async () => {
  let isStarted = false;
  const c = fakeApi(() => ok(isStarted ? started : late));
  const bm = fakeApi(() => { isStarted = true; return ok(started); });
  await expect(startFixtureShift(c.api, bm.api, shiftId, 'UAT')).resolves.toBe('manager-late');
  expect(c.calls.every(x => x.method === 'GET')).toBe(true);
  expect(bm.calls).toEqual([{ method: 'POST', path: 'branch-manager/shifts/start-by-manager/shift-1', data: { late_start_reason: 'UAT' } }]);
});

test('rechecks a cashier request rejected as the shift enters the late window', async () => {
  let rejected = false;
  let isStarted = false;
  const c = fakeApi(({ method }) => {
    if (method === 'POST') {
      rejected = true;
      return { status: 400, body: { success: false, message: 'manager authorization is required' } };
    }
    return ok(isStarted ? started : rejected ? late : open);
  });
  const bm = fakeApi(() => { isStarted = true; return ok(started); });
  await expect(startFixtureShift(c.api, bm.api, shiftId, 'UAT')).resolves.toBe('manager-late');
  expect(bm.calls).toHaveLength(1);
});

test('blocks an expired assignment without calling either start endpoint', async () => {
  const c = fakeApi(() => ok({
    ...late, window_phase: 'expired', start_disabled_code: 'SHIFT_START_WINDOW_EXPIRED', requires_manager_authorization: false,
  }));
  const bm = fakeApi(() => { throw new Error('Unexpected manager action'); });
  await expect(startFixtureShift(c.api, bm.api, shiftId, 'UAT')).rejects.toBeInstanceOf(Blocked);
  expect(c.calls.filter(x => x.method === 'POST')).toHaveLength(0);
  expect(bm.calls).toHaveLength(0);
});

test('sends the same workday ID for closure and readback', async () => {
  const bm = fakeApi(() => ok({}));
  await manager.end(bm.api, 'day-1');
  await manager.dailyClose(bm.api, 'day-1');
  expect(bm.calls).toEqual([
    { method: 'POST', path: 'branch-manager/workday/end', data: { manager_workday_id: 'day-1', handover_timing: 'today' } },
    { method: 'GET', path: 'branch-manager/workday/daily-close', data: { manager_workday_id: 'day-1' } },
  ]);
});

test('records an employee advance on the accountant API and reads the company statement', async () => {
  const employeeId = 'employee-1';
  const employeeName = 'UAT Employee';
  const statementPath = `company/me/employees/${employeeId}/movements`;
  const statements = [
    { balance: 0 }, { balance: -5000 }, { balance: -5000, settlementStatus: 'under_review' },
    { balance: 0, settlementStatus: 'approved' },
  ];
  const a = fakeApi(({ path, method }) => {
    if (path === 'company/me/employees') return ok([{ id: employeeId, name: employeeName }]);
    if (path === statementPath && method === 'GET') return { status: 200, body: statements.shift() };
    if (path === `accountant/employees/${employeeId}/movements` && method === 'POST') return { status: 201, body: { id: 'movement-1' } };
    if (path === `company/me/employees/${employeeId}/settle-balance`) return { status: 201, body: { id: 'settle-1', status: 'pending' } };
    throw new Error('Unexpected employee endpoint');
  });
  const head = fakeApi(() => ({ status: 200, body: { status: 'approved' } }));
  const rt = {
    cfg: { employeeId, employeeName, branchAId: 'branch-A' },
    label: 'UAT', date: '2026-11-30',
    admin: (role: string) => Promise.resolve(role === 'head' ? head : a),
    allowWrites: async () => {},
    record: (_: string, value: string) => value,
  } as unknown as Runtime;
  await expect(employeeSettlement(rt)).resolves.toEqual({
    settlementId: 'settle-1', beforeApprovalHalalas: -5000, afterApprovalHalalas: 0,
  });
  expect(head.calls[0]?.path).toBe('company/me/employee-settlements/settle-1/approve');
});

test('reads the single waste report and distinguishes submitted from a draft', () => {
  const report = { id: 'waste-1', status: 'pending', submitted_at: '2026-11-30 19:40:34' };
  expect(wasteReport([report]).id).toBe('waste-1');
  expect(wasteSubmitted(wasteReport([report]))).toBe(true);
  expect(wasteSubmitted(wasteReport({ ...report, submitted_at: null }))).toBe(false);
  expect(() => wasteSubmitted(wasteReport({ id: 'waste-1', status: 'pending' }))).toThrow();
  expect(() => wasteReport([report, report])).toThrow();
});

const stock: StockFixture = { id: 'mobile-1', name: 'UAT Semolina', unitCode: 'KG', count: 5, consumed: 1 };
const items: BranchItem[] = [
  { id: 'mobile-1', name: 'UAT Semolina', unit: 'kg', supplierCount: 1 },
  { id: 'mobile-2', name: 'Flour', unit: 'kg', supplierCount: 1 },
];

test('COMPLETE import includes every branch item and uses supplied quantities', () => {
  const extra = { id: 'mobile-2', consumed: 0 };
  expect(consumptionCoverage(items, [stock], [extra])).toEqual({
    partial: [stock],
    complete: [
      { id: stock.id, unitCode: 'kg', consumed: 1 },
      { id: extra.id, unitCode: 'kg', consumed: 0 },
    ],
  });
  expect(() => consumptionCoverage(items, [stock], [])).toThrow(/explicit test quantities for 1/);
  expect(() => consumptionCoverage(items, [stock], [extra, extra])).toThrow(/more than once/);
  expect(() => consumptionCoverage(items, [stock], [{ id: 'outside', consumed: 0 }])).toThrow(/absent/);
});

test('reads the complete branch catalogue and maps by the canonical mobile item ID', async () => {
  let page = 0;
  const app = fakeApi(() => {
    const item = items[page++]!;
    return {
      status: 200,
      body: {
        success: true,
        data: [{ id: `branch-pivot-${page}`, item_id: item.id, item_name: item.name, item_unit: item.unit, suppliers_count: item.supplierCount }],
        meta: { current_page: page, last_page: 2, total: 2 },
      },
    };
  });
  const catalogue = await branchCatalogue(app.api);
  expect(catalogue).toEqual(items);
  expect(app.calls.map(x => x.data)).toEqual([{ per_page: 100, page: 1 }, { per_page: 100, page: 2 }]);
  expect(linkedMobileItem(catalogue, { name: 'UAT Semolina', unit: 'KG' })).toBe('mobile-1');
  expect(() => linkedMobileItem([{ ...items[0]!, supplierCount: 0 }], stockAsProduct())).toThrow(/no supplier/);
  expect(() => linkedMobileItem([items[0]!, items[0]!], stockAsProduct())).toThrow(/unique/);
});

function stockAsProduct() {
  return { name: stock.name, unit: stock.unitCode };
}

test('matches catalog release against active deployment or explicitly pinned catalog baseline', () => {
  const prevBe = '6b15b892271b6decc4f2cbcd8051f93a3ae8bcd8';
  const prevFe = '5750fe80611c9a41766f7edd2ab8f708d109a9ee';
  const nextBe = '1'.repeat(40);
  const nextFe = '2'.repeat(40);
  const cfg = { backendSha: nextBe, dashboardSha: nextFe };

  expect(catalogMatchesRelease({ backend: { sha: nextBe }, dashboard: { sha: nextFe } }, cfg)).toBe(true);
  expect(catalogMatchesRelease({ backend: { sha: prevBe }, dashboard: { sha: prevFe } }, cfg)).toBe(false);
  expect(catalogMatchesRelease(
    { backend: { sha: prevBe }, dashboard: { sha: prevFe } },
    { ...cfg, purchase: { catalogRelease: { backendSha: prevBe, dashboardSha: prevFe } } },
  )).toBe(true);
  expect(catalogMatchesRelease(
    { backend: { sha: '3'.repeat(40) }, dashboard: { sha: prevFe } },
    { ...cfg, purchase: { catalogRelease: { backendSha: prevBe, dashboardSha: prevFe } } },
  )).toBe(false);
});
