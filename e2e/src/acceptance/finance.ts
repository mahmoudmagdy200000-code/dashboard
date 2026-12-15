import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import type { ApiClient } from '../api/client';
import { cashier, manager, ops, endPayload, findDayOp, findShfForCashierShift, pollFor } from '../api/shiftCycle';
import { expectedResults, SCENARIOS } from '../finance';
import { amount, get, id, need, passHttp, post, rows, type Runtime } from './runtime';

const custodyPath = 'branch-manager/ledger/branch-custody-balance';
const personalPath = 'branch-manager/ledger/personal-balance-only';
const figures = { ...SCENARIOS.zeroOpening, countedSar: '40.00' };
const shiftMoney = expectedResults(figures);

export async function branchBalance(rt: Runtime) {
  const { api } = await rt.mobile('managerA');
  return amount((await get(api, custodyPath, 'Branch custody')).data?.currentBalance);
}

async function salesBalance(rt: Runtime) {
  const { api } = await rt.mobile('managerA');
  return amount((await get(api, personalPath, 'Personal sales cash')).data?.personalCustodyBalance);
}

export async function startFixtureShift(c: ApiClient, bm: ApiClient, shiftId: string, reason: string) {
  const detail = async () => {
    const shift = passHttp(await cashier.detail(c, shiftId), 'Cashier shift eligibility').data;
    expect(shift?.id, 'Server returned the selected cashier assignment').toBe(shiftId);
    return shift;
  };
  const lateAllowedByManager = (shift: any) =>
    shift.status === 'not_started' && shift.window_phase === 'late' &&
    shift.requires_manager_authorization === true && shift.start_disabled_code === 'LATE_START_REQUIRES_MANAGER';
  const startByManager = async () => {
    passHttp(await manager.startLateCashierShift(bm, shiftId, reason), 'Manager authorizes late cashier start');
    return 'manager-late' as const;
  };
  const before = await detail();
  need(before.status === 'not_started', 'The selected cashier assignment has already been used.');
  let startedBy: 'cashier' | 'manager-late';
  if (lateAllowedByManager(before)) {
    startedBy = await startByManager();
  } else {
    const code = before.start_disabled_code;
    const reasonCode = typeof code === 'string' && /^[A-Z_]{1,64}$/.test(code) ? ` (${code})` : '';
    need(before.can_start === true, `The fixture is outside its eligible cashier start window${reasonCode}.`);
    const started = await cashier.start(c, shiftId);
    // If the shift crosses into the late window during the request, use the
    // current server eligibility before asking the branch manager to authorize.
    if (started.status === 400 && lateAllowedByManager(await detail())) {
      startedBy = await startByManager();
    } else {
      passHttp(started, 'Cashier starts shift');
      startedBy = 'cashier';
    }
  }
  expect((await detail()).status).toBe('in_progress');
  return startedBy;
}

export async function balancedShift(rt: Runtime) {
  const { api: bm, user: m } = await rt.mobile('managerA');
  const { api: c, user } = await rt.mobile('cashier');
  const { api: a } = await rt.admin('accountant');
  await rt.admin('head');
  const templates = rows(passHttp(await manager.templates(bm), 'Shift templates'));
  const active = templates.filter(t => t.is_active);
  const template = rt.cfg.shiftTemplateId ? active.find(t => String(t.id) === rt.cfg.shiftTemplateId) :
    active.find(t => String(t.name).startsWith('[HARNESS]')) ?? (active.length === 1 ? active[0] : undefined);
  need(template, 'No active fixture shift template found.');
  const aggs = rows(passHttp(await cashier.aggregators(c), 'Sales payment aggregators'));
  const agg = aggs.find(x => x.is_active !== false && (!rt.cfg.aggregatorId || String(x.id) === rt.cfg.aggregatorId));
  need(agg, 'An active fixture payment aggregator is required.');
  const currentShifts = async () => rows(passHttp(await cashier.myShifts(c), 'Cashier shifts'))
    .filter(x => String(x.shift_date).startsWith(rt.date));
  const today = await currentShifts();
  need(today.length <= 1 && today.every(x => x.status === 'not_started'), 'Use an unused cashier shift for the current business date.');
  if (today[0]?.shift_id) need(String(today[0].shift_id) === String(template.id), 'The assigned shift is not the approved template.');
  await rt.allowWrites();
  const day = passHttp(await manager.current(bm), 'Manager current workday').data?.shift;
  need(day?.status === 'not_started' || day?.status === 'in_progress', 'The synthetic workday is already closed.');
  const dayId = rt.record('managerDay', day.id);
  if (day.status === 'not_started') passHttp(await manager.start(bm), 'Open manager workday');
  if (today.length === 0) passHttp(await manager.assign(bm, id(user.id), id(template.id), rt.date), 'Assign cashier', [200, 201]);
  const eligible = await currentShifts();
  expect(eligible.length, 'Exactly one assigned fixture shift for the day').toBe(1);
  expect(eligible[0]?.status).toBe('not_started');
  const shiftId = rt.record('cashierShift', eligible[0]?.id);
  const startedBy = await startFixtureShift(c, bm, shiftId, `${rt.label} staging acceptance`);
  const sales = { ...figures, aggregatorId: id(agg.id) };
  const input = endPayload(sales, '40.00', []);
  const preview = passHttp(await cashier.preview(c, shiftId, input), 'Shift cash reconciliation').data;
  const totals = preview?.cash_reconciliation;
  expect(amount(totals?.confirmed_opening_cash)).toBe(0);
  expect(amount(totals?.pending_incoming_cash)).toBe(0);
  expect(amount(totals?.expected_cash)).toBe(shiftMoney.expectedCashH);
  expect(amount(totals?.counted_cash)).toBe(4000);
  expect(amount(totals?.cash_variance)).toBe(0);
  const shift = passHttp(await cashier.endWithHandoverToManager(c, shiftId, input, id(m.id), '40.00'),
    'Submit balanced sales and request cash handover', [200, 201]).data;
  if (shift?.summary) {
    expect(amount(shift.summary.total_sales)).toBe(11500);
    expect(amount(shift.summary.net_sales)).toBe(10000);
    expect(amount(shift.summary.vat_amount)).toBe(1500);
  }
  const entry = await pollFor('matching SHF operation', async () => {
    const found = await findShfForCashierShift(a, rt.cfg.branchAId, shiftId);
    return found.op ? found : undefined;
  });
  const evidence = entry.detail?.payload;
  expect(evidence?.salesHalalas).toBe(11500);
  expect(evidence?.cashExpectedHalalas).toBe(4000);
  expect(evidence?.cashActualHalalas).toBe(4000);
  expect(evidence?.cardTotalHalalas).toBe(5000);
  expect(evidence?.aggregatorTotalsHalalas).toBe(2500);
  expect(evidence?.varianceHalalas).toBe(0);
  rt.record('shiftOperation', entry.op?.id);
  return { dayId, shiftId, startedBy, grossHalalas: 11500, vatHalalas: 1500, netHalalas: 10000, cardsHalalas: 5000,
    aggregatorHalalas: 2500, countedHalalas: 4000, varianceHalalas: 0 };
}

export async function closeWorkday(rt: Runtime) {
  const managerDayId = rt.refs.managerDay;
  need(rt.refs.cashierShift && managerDayId && rt.refs.shiftOperation, 'The balanced shift has no verified handover reference.');
  const { api: bm } = await rt.mobile('managerA');
  const { api: c } = await rt.mobile('cashier');
  const { api: a } = await rt.admin('accountant');
  const matches = async () => {
    const d = passHttp(await manager.handoffs(bm), 'Manager cash handoffs').data;
    return d?.handoffs?.to_branch_manager?.find((x: any) => x.cashier_shift_id === rt.refs.cashierShift);
  };
  const pending = await pollFor('cashier handover', matches);
  expect(pending.status, 'Handover request awaits receipt').toBe('pending');
  const toReceive = rt.record('handover', pending.handover_id);
  const cashBefore = await salesBalance(rt);
  const custodyBefore = await branchBalance(rt);
  const presentation = passHttp(await cashier.present(c, toReceive, 4000, randomUUID()), 'Cashier presents cash').data;
  const attemptId = rt.record('handoverAttempt', presentation?.id);
  expect(await salesBalance(rt)).toBe(cashBefore);
  const receipt = passHttp(await manager.confirmReceipt(bm, attemptId, 4000), 'Manager confirms actual cash receipt');
  expect(amount(receipt.data?.confirmed_amount ?? receipt.confirmed_amount)).toBe(4000);
  await expect.poll(async () => (await matches())?.status).toBe('accepted');
  await expect.poll(() => salesBalance(rt)).toBe(cashBefore + 4000);
  expect(await branchBalance(rt)).toBe(custodyBefore);
  passHttp(await manager.end(bm, managerDayId), 'Manager closes the workday');
  const closed = passHttp(await manager.dailyClose(bm, managerDayId), 'Manager closed workday').data;
  expect(closed?.shift?.id).toBe(managerDayId);
  expect(closed?.shift?.status).toBe('completed');
  const revision = closed?.daily_close_status?.report_revision ?? closed?.shift?.daily_close?.report_revision;
  expect(Number.isInteger(revision) && revision > 0, 'Closed workday report revision').toBe(true);
  passHttp(await manager.submitDay(bm, managerDayId, revision), 'Submit daily sales report');
  const day = await pollFor('matching daily report', async () => {
    const found = await findDayOp(a, rt.cfg.branchAId, managerDayId);
    return found.op ? found : undefined;
  });
  const saleId = rt.record('salesOperation', day.op?.id);
  return { saleId, receiptHalalas: 4000, branchCustodyDeltaHalalas: 0 };
}

export async function approveWorkday(rt: Runtime) {
  const shiftId = rt.refs.shiftOperation;
  const dayId = rt.refs.salesOperation;
  need(shiftId && dayId, 'The cashier shift and workday report must both be available.');
  const { api: a } = await rt.admin('accountant');
  const { api: h } = await rt.admin('head');
  const existingShift = (await ops.detail(a, shiftId)).body;
  if (!(existingShift?.status === 'approved' && existingShift?.reportReview?.phase === 'head_review')) {
    await post(a, `operations/${shiftId}/approve`, 'Accountant reviews report', {});
    await expect.poll(async () => (await ops.detail(a, shiftId)).body?.status).toBe('approved');
  }
  const review = (await get(a, `operations/${dayId}`, 'Submitted workday review')).workdayReview;
  const confirmation = review?.confirmation;
  expect(confirmation, 'Server-issued workday snapshot confirmation').toMatch(/^[0-9a-f]{64}$/);
  await post(a, `operations/${dayId}/approve`, 'Accountant reviews report', { workdayConfirmation: confirmation });
  await expect.poll(async () => (await ops.detail(a, dayId)).body?.status).toBe('approved');
  for (const op of [shiftId, dayId]) {
    passHttp(await ops.finalApprove(h, op), 'Head accountant final approval');
    await expect.poll(async () => (await ops.detail(h, op)).body?.status).toBe('final-approved');
  }
  return { shiftId, dayId, approvalOrder: 'accountant, head; cashier shift before workday' };
}

// A plain color tile serves as the synthetic transfer evidence.
export const pngProof = {
  name: 'uat-synthetic-proof.png',
  mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAYAAAAGCAIAAABvrngfAAAAFElEQVR4nGMsMXzGgAqYGDAANYUAr3wBl7DpdEkAAAAASUVORK5CYII=', 'base64'),
};

export async function custodyFunding(rt: Runtime) {
  const { api: bm } = await rt.mobile('managerA');
  const { api: bo } = await rt.mobile('owner');
  const { api: a } = await rt.admin('accountant');
  const start = await branchBalance(rt);
  const salesBefore = await salesBalance(rt);
  await rt.allowWrites();
  const raised = (await post(bm, 'custody/request-cashin', 'Manager requests synthetic funds', {
    requestedAmount: 100, purpose: rt.label, preferredReceiptMethod: 'bank_transfer',
  }, [201])).data;
  const requestId = rt.record('custodyRequest', raised?.requestId);
  const prefix = `custody/requests/${requestId}`;
  const approved = (await post(bo, `${prefix}/approve`, 'Brand owner approves request')).data;
  expect(approved?.status).toBe('approved');
  expect(await branchBalance(rt)).toBe(start);
  const execution = await a.call('POST', `${prefix}/execute`, { multipart: {
    transferReference: rt.label,
    proof: pngProof,
  } });
  const evidence = passHttp(execution, 'Accountant registers synthetic transfer evidence').data;
  expect(evidence?.financiallyPosted).toBe(false);
  expect(await branchBalance(rt)).toBe(start);
  const ready = (await get(bm, prefix, 'Branch manager receipt readiness')).data;
  expect(ready?.canConfirmReceipt).toBe(true);
  const received = (await post(bm, `${prefix}/confirm-receipt`, 'Branch manager confirms receipt')).data;
  expect(received?.status).toBe('completed');
  expect(await branchBalance(rt)).toBe(start + 10000);
  expect(await salesBalance(rt)).toBe(salesBefore);
  return { requestId, branchDeltaBeforeReceiptHalalas: 0, branchDeltaAfterReceiptHalalas: 10000, salesDeltaHalalas: 0 };
}

export async function quickCashExpense(rt: Runtime) {
  const { api: bm } = await rt.mobile('managerA');
  const { api: bo } = await rt.mobile('owner');
  const start = await branchBalance(rt);
  const salesBefore = await salesBalance(rt);
  need(start >= 3000, 'At least 30 SAR synthetic branch custody must be available.');
  await rt.allowWrites();
  const draft = (await post(bm, 'branch-manager/expenses/quick-cash', 'Save quick cash draft', {
    expense_date: rt.date,
    expense_name: `${rt.label} Quick cash`,
    total_amount: 30,
    payment_method: 'custody',
    is_draft: true,
    items: [{ title: rt.label, amount: 30 }],
  }, [201])).data;
  const expenseId = rt.record('quickCashExpense', draft?.id);
  const managerPath = `branch-manager/expenses/${expenseId}`;
  const ownerPath = `brand-owner/expenses/${expenseId}`;
  expect(await branchBalance(rt)).toBe(start);
  await post(bm, `${managerPath}/submit`, 'Submit quick cash');
  expect(await branchBalance(rt)).toBe(start - 3000);
  const review = (await get(bo, ownerPath, 'Owner opens submitted expense')).data;
  expect(review?.review_revision).toBe(1);
  await post(bo, `${ownerPath}/reject`, 'Owner rejects expense', {
    reason: `${rt.label} revise receipt description`, review_revision: 1,
  });
  expect(await branchBalance(rt)).toBe(start);
  await post(bm, `${managerPath}/resubmit`, 'Manager resubmits expense');
  expect(await branchBalance(rt)).toBe(start - 3000);
  const revised = (await get(bo, ownerPath, 'Owner opens the revised expense')).data;
  expect(revised?.review_revision).toBe(2);
  await post(bo, `${ownerPath}/approve`, 'Owner approves revision 2', { review_revision: 2 });
  const final = (await get(bo, ownerPath, 'Read approved expense')).data;
  expect(final?.status?.value ?? final?.status).toBe('approved');
  expect(await branchBalance(rt)).toBe(start - 3000);
  expect(await salesBalance(rt)).toBe(salesBefore);
  return { expenseId, reviewRevision: 2, branchDeltaHalalas: -3000, salesDeltaHalalas: 0 };
}

export async function employeeSettlement(rt: Runtime) {
  const { api: a } = await rt.admin('accountant');
  const { api: h } = await rt.admin('head');
  const { employeeId, employeeName, branchAId } = rt.cfg;
  need(employeeId && employeeName?.startsWith('UAT '), 'Configure an employee explicitly named UAT … in branch A.');
  const employees = rows(await get(a, 'company/me/employees', 'Fixture branch employees', { branchId: branchAId, pageSize: 100 }));
  need(employees.some(e => String(e.id) === employeeId && e.name === employeeName), 'The synthetic employee is absent from branch A.');
  const path = `company/me/employees/${id(employeeId)}`;
  const statement = () => get(a, `${path}/movements`, 'Employee statement');
  need(Number((await statement()).balance) === 0, 'The synthetic employee should start without a standing balance.');
  await rt.allowWrites();
  const movement = await post(a, `accountant/employees/${id(employeeId)}/movements`, 'Post synthetic employee advance', {
    movementType: 'debit', amount: 5000, category: 'advance', description: rt.label, date: rt.date,
  }, [201]);
  rt.record('employeeAdvance', movement.id);
  expect((await statement()).balance).toBe(-5000);
  const settle = await post(a, `${path}/settle-balance`, 'Request employee settlement', {
    amountHalalas: 5000, reason: rt.label,
  }, [201]);
  const settlementId = rt.record('employeeSettlement', settle.id);
  expect(settle.status).toBe('pending');
  const waiting = await statement();
  expect(waiting.balance).toBe(-5000);
  expect(waiting.settlementStatus).toBe('under_review');
  const approved = await post(h, `company/me/employee-settlements/${settlementId}/approve`, 'Head approves employee settlement');
  expect(approved.status).toBe('approved');
  const final = await statement();
  expect(final.balance).toBe(0);
  expect(final.settlementStatus).toBe('approved');
  return { settlementId, beforeApprovalHalalas: -5000, afterApprovalHalalas: 0 };
}

export async function expensePreApproval(rt: Runtime) {
  const { api: bm } = await rt.mobile('managerA');
  const { api: owner } = await rt.mobile('owner');
  const before = await branchBalance(rt);
  const sales = await salesBalance(rt);
  await rt.allowWrites();
  const r = await post(bm, 'branch-manager/expenses/pre-approval', 'Submit spending pre-approval', {
    purpose: `${rt.label} equipment service quote`,
    estimated_amount: 600, payment_method: 'custody', priority: 'high', is_draft: false,
  }, [200, 201]);
  const expenseId = rt.record('expensePreApproval', r.data?.id);
  expect(await branchBalance(rt)).toBe(before);
  await post(owner, `brand-owner/expenses/${expenseId}/approve`, 'Owner approves the estimate', { review_revision: 1 });
  expect(await branchBalance(rt)).toBe(before);
  expect(await salesBalance(rt)).toBe(sales);
  return { expenseId, afterApprovalDeltaHalalas: 0 };
}

export async function expenseInvoices(rt: Runtime) {
  const cfg = rt.cfg.expenseInvoice;
  const { api: bm } = await rt.mobile('managerA');
  const categories = rows(await get(bm, 'branch-manager/expenses/categories', 'Applicable invoice categories'));
  const allowed = categories.filter(category => category.type === 'purchase' && category.is_active === true);
  need(allowed.length > 0, 'No active purchase invoice category is available to this demo branch. Configure one for EXP-03.');
  need(cfg?.supplierId && cfg.expenseCategoryId, 'Configure a demo supplier and an authorized purchase invoice category ID.');
  const categoryId = id(cfg.expenseCategoryId);
  need(allowed.some(category => category.id === categoryId), 'The configured invoice category is not active and visible to the demo branch.');
  const supplierId = id(cfg.supplierId);
  const supplier = await get(bm, `branch-manager/expenses/suppliers/${supplierId}`, 'Fixture expense supplier');
  need(/^UAT |^Mohamed Supplier [12]$/.test(supplier.data?.name ?? ''), 'Invoice supplier must be a synthetic fixture.');
  const initial = await branchBalance(rt);
  const cashBefore = await salesBalance(rt);
  need(initial >= 2875, 'Need 28.75 SAR of synthetic custody for single and grouped invoice cases.');
  const invoice = (code: string, net: number) => ({
    supplier_id: supplierId, invoice_number: `${rt.label}-${code}`, issue_date: rt.date,
    is_tax_invoice: false, items: [{ category_id: categoryId, name: rt.label, quantity: 1, unit_price: net }],
  });
  const common = { payment_type: 'full', payment_method: 'custody', is_draft: false };
  await rt.allowWrites();
  const single = await post(bm, 'branch-manager/expenses/single-invoice', 'Submit single invoice', {
    ...common, ...invoice('S', 10), total_amount: 11.50,
  }, [201]);
  const singleId = rt.record('singleInvoiceExpense', single.data?.id);
  expect(await branchBalance(rt)).toBe(initial - 1150);
  const grouped = await post(bm, 'branch-manager/expenses/grouped-invoice', 'Submit two grouped invoices', {
    ...common, invoices: [invoice('G1', 10), invoice('G2', 5)],
  }, [200, 201]);
  const groupedId = rt.record('groupedInvoiceExpense', grouped.data?.id);
  expect(await branchBalance(rt)).toBe(initial - 2875);
  expect(await salesBalance(rt)).toBe(cashBefore);
  return { singleId, groupedId, singleHalalas: 1150, groupedHalalas: 1725 };
}
