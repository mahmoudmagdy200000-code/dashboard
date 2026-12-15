import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { importConsumptionRevision, wasteReport, wasteSubmitted } from '../src/acceptance/inventory';
import { adminAs, branchManager, releaseActors } from '../src/actors';
import { expectLogin, loginMobile, logoutMobile } from '../src/api/auth';
import { ok } from '../src/api/shiftCycle';
import { env } from '../src/env';
import { isolatedOrigins } from './isolated-session';
import { correctDailyCount } from './inventory-correction';

const reader = fileURLToPath(new URL('./read-purchase-costs.py', import.meta.url));
const costPath = 'accountant/inventory/monthly-costs/';
const dayPath = () => `accountant/inventory/branches/${env.branchId}/daily-reconciliation`;

function fixture() {
  isolatedOrigins();
  return JSON.parse(readFileSync(process.env.ASSAB_E2E_FIXTURE_MANIFEST!, 'utf8'));
}

function stockSnapshot(itemId: string, date: string) {
  return JSON.parse(execFileSync('python3', [
    reader, env.companyId, env.branchId, itemId, date.slice(0, 7), '--stock',
  ], { encoding: 'utf8' }));
}

test.afterEach(releaseActors);

test('INV-MONTH-CLOSE — reconcile partial and complete consumption, correct the count and lock weighted cost', async ({}, info) => {
  const seed = fixture();
  const itemId = seed.inventoryCloseItems.count;
  // Use an earlier completed period so the independent R3 closing-count case keeps its own latest count.
  const date = '2026-10-30';
  const input = { branchId: env.branchId, itemId, yearMonth: date.slice(0, 7) };
  const cost = { ...input, openingQty: 10, openingValueHalalas: 20000, purchasesQty: 10, purchasesValueHalalas: 30000 };
  const manager = await branchManager();
  const accountant = await adminAs('accountant');
  const head = await adminAs('head-accountant');
  const provisional = ok(await accountant.api.post(costPath + 'recalculate', cost, true), 'weighted cost').body;
  expect(provisional).toMatchObject({ status: 'PROVISIONAL', unit_cost_halalas: 2500 });
  const early = await head.api.post(costPath + 'approve', input, true);
  expect(early).toMatchObject({ status: 409, code: 'APPROVED_INVENTORY_COUNT_REQUIRED' });
  const readDay = async () => ok(await accountant.api.get(dayPath(), { date }), 'read daily reconciliation').body;
  const counted = await correctDailyCount(manager, accountant, head, date, itemId, 'Isolated monthly closing recount');
  expect(counted.correction).toMatchObject({ itemId, oldQty: 4, newQty: 3 });
  expect(await readDay()).toMatchObject({ awaitingConsumption: true, totalVarianceValueHalalas: null });

  const label = 'MONTH-' + randomUUID().slice(0, 8);
  const partialLine = { id: itemId, unitCode: 'kg', consumed: 1 };
  const partial = await importConsumptionRevision(accountant.api, env.branchId, date, label, 'PARTIAL', 1, [partialLine]);
  expect(await readDay()).toMatchObject({ awaitingConsumption: true, totalVarianceValueHalalas: null });
  const completeRows = [
    { ...partialLine, consumed: 2 },
    { id: seed.inventoryCloseItems.waste, unitCode: 'kg', consumed: 0 },
    ...seed.transferItems.map((item: { id: string; unit: string }) => ({ id: item.id, unitCode: item.unit, consumed: 0 })),
  ];
  const complete = await importConsumptionRevision(accountant.api, env.branchId, date, label, 'COMPLETE', 2, completeRows);
  const reconciliation = await readDay();
  expect(reconciliation).toMatchObject({ awaitingConsumption: false, consumptionStatus: 'complete', consumptionSourceRef: complete.source });
  expect(Number(reconciliation.consumptionRevision)).toBe(2);
  const row = reconciliation.items.find((entry: { itemId: string }) => entry.itemId === itemId);
  expect(row).toMatchObject({ consumed: 2, actualQty: 3 });
  expect(row.expectedQty).toBeCloseTo(row.opening + row.received + row.transfers - row.consumed - row.waste, 3);
  expect(row.varianceQty).toBeCloseTo(row.expectedQty - 3, 3);

  const monthly = 'inventory/monthly';
  const monthCount = ok(await manager.api.post(monthly, { inventory_date: '2026-10-31' }, true), 'start monthly count', 201).body.data;
  const monthPath = monthly + '/' + monthCount.id;
  const products = ok(await manager.api.get(monthPath + '/products'), 'monthly count items').body.data;
  const quantities = new Map<string, number>([[itemId, 3], [seed.inventoryCloseItems.waste, 10],
    ...seed.transferItems.map((item: { id: string; opening: number }) => [item.id, item.opening] as const)]);
  expect(products.map((entry: { item_id: string }) => entry.item_id).sort()).toEqual([...quantities.keys()].sort());
  for (const entry of products) {
    ok(await manager.api.call('PUT', monthPath + '/products/' + entry.id, {
      data: { quantity_inventory: quantities.get(entry.item_id) },
    }), 'record measured monthly quantity');
  }
  ok(await manager.api.post(monthPath + '/submit', {}, true), 'submit monthly closing count');
  const monthlyOperations = ok(await accountant.api.get('operations', { moduleKey: 'inventory', pageSize: 100 }), 'monthly finance operations').body.data;
  const monthlyOp = monthlyOperations.find((entry: { sourceId: string }) => entry.sourceId === monthCount.id);
  expect(monthlyOp?.id).toBeTruthy();
  const operation = 'operations/' + monthlyOp.id;
  ok(await accountant.api.post(operation + '/approve', {}, true), 'accountant approves monthly closing count');
  const preFinal = await head.api.post(costPath + 'approve', input, true);
  expect(preFinal).toMatchObject({ status: 409, code: 'APPROVED_INVENTORY_COUNT_REQUIRED' });
  expect(ok(await head.api.post(operation + '/final-approve', {}, true), 'head finalizes monthly closing count').body.status)
    .toBe('final-approved');

  expect((await accountant.api.post(costPath + 'approve', input, true)).status).toBe(403);
  const approved = ok(await head.api.post(costPath + 'approve', input, true), 'head closes period').body;
  expect(approved).toMatchObject({ status: 'APPROVED', unit_cost_halalas: 2500 });
  const closed = stockSnapshot(itemId, date);
  expect(closed.monthly).toMatchObject({ id: approved.id, status: 'APPROVED', opening_value_halalas: 20000,
    purchases_value_halalas: 30000, unit_cost_halalas: 2500 });
  const reopen = await head.api.post(costPath + 'recalculate', { ...cost, purchasesValueHalalas: 40000 }, true);
  expect(reopen).toMatchObject({ status: 409, code: 'COST_PERIOD_CLOSED' });
  expect(stockSnapshot(itemId, date)).toEqual(closed);
  expect(await readDay()).toEqual(reconciliation);

  await info.attach('workflow-evidence', { contentType: 'application/json', body: JSON.stringify({
    scenarioId: 'INV-MONTH-CLOSE', date, actors: [manager.user.id, accountant.user.id, head.user.id],
    ...counted, monthCountId: monthCount.id, monthlyOperationId: monthlyOp.id, partial, complete, row, cost: closed.monthly, reopenStatus: reopen.status,
  }) });
});

test('WASTE-DAMAGE-HTTP — owner and finance approve real damage, preserving the stock and liability cost snapshot', async ({}, info) => {
  const seed = fixture();
  const itemId = seed.inventoryCloseItems.waste;
  const date = env.businessDate;
  const manager = await branchManager();
  const accountant = await adminAs('accountant');
  const head = await adminAs('head-accountant');
  const { api, password } = isolatedOrigins();
  const owner = expectLogin('fixture brand owner', await loginMobile(api, 'brand-owner',
    env.namespace + '.purchasing-owner@fixture.invalid', password));
  try {
    const cost = { branchId: env.branchId, itemId, yearMonth: date.slice(0, 7), openingQty: 10, openingValueHalalas: 25000 };
    ok(await accountant.api.post(costPath + 'recalculate', cost, true), 'initial weighted cost');
    const before = stockSnapshot(itemId, date);
    expect(before.stock).toBe(10);
    const ledgerPath = `company/me/employees/${seed.liabilityEmployeeId}/movements`;
    const employee = async () => ok(await accountant.api.get(ledgerPath), 'employee ledger').body;
    const startingLedger = await employee();
    const reports = 'inventory/waste-damage/reports';
    const report = wasteReport(ok(await manager.api.post(reports, {
      assigned_to_type: 'personal',
      items: [{ item_id: itemId, quantity: 2, problem_type: 'damage', cause_of_damage: 'me_and_or_other_employees',
        responsible_employees: [{ cashier_id: seed.damageCashierId, quantity_accountable: 2 }],
        reason: 'production_error', price_per_unit: 10, justification_text: 'Synthetic damage awaiting responsibility review' }],
    }, true), 'create damage report', 201).body.data);
    const reportId = String(report.id);
    if (!wasteSubmitted(report)) {
      ok(await manager.api.post(`${reports}/${reportId}/submit`, {}, true), 'submit damage report');
    }
    const operations = ok(await accountant.api.get('operations', { moduleKey: 'waste', pageSize: 100 }), 'finance waste list');
    const entry = operations.body.data.find((row: { sourceId: string }) => row.sourceId === reportId);
    expect(entry?.id).toBeTruthy();
    const operation = 'operations/' + entry.id;
    const decision = 'company/me/waste/' + entry.id;
    const product = ok(await accountant.api.get(operation), 'read bridged responsibility').body.payload.products[0];
    expect(product).toMatchObject({ itemId, value: 2000, responsibility: 'موظف',
      empAllocs: [expect.objectContaining({ employeeId: seed.liabilityEmployeeId, amountHalalas: 2000 })] });
    expect((await accountant.api.post(decision + '/approve', {}, true)).status).toBe(409);
    const ownerApproval = `brand-owner/inventory/waste-damage-requests/${reportId}/approve`;
    ok(await owner.api.post(ownerApproval, {}, true), 'owner approves current report revision');
    ok(await accountant.api.post(decision + '/approve', {}, true), 'accountant approves reviewed damage');
    expect(stockSnapshot(itemId, date)).toEqual(before);
    expect(await employee()).toEqual(startingLedger);

    ok(await head.api.post(operation + '/final-approve', {}, true), 'head posts damage');
    expect((await head.api.post(operation + '/final-approve', {}, true)).status).toBe(409);
    const posted = stockSnapshot(itemId, date);
    expect(posted.stock).toBe(8);
    expect(posted.movements).toHaveLength(before.movements.length + 1);
    expect(posted.movements).toEqual(expect.arrayContaining([...before.movements, expect.objectContaining({
      movement_type: 'waste_out', qty_delta: -2, unit_cost_halalas: 2500, total_cost_halalas: 5000,
    })]));
    const frozen = async () => ok(await accountant.api.get(operation), 'read final damage').body.payload.products[0];
    const snapshot = await frozen();
    expect(snapshot).toMatchObject({ postedUnitCostHalalas: 2500, postedTotalCostHalalas: 5000 });
    expect(snapshot.costFrozenAt).toBeTruthy();
    const charged = await employee();
    expect(charged.balance).toBe(startingLedger.balance - 5000);
    expect(charged.movementCount).toBe(startingLedger.movementCount + 1);
    ok(await accountant.api.post(costPath + 'recalculate', { ...cost, openingValueHalalas: 40000 }, true), 'change later provisional cost');
    expect(await frozen()).toEqual(snapshot);
    expect(await employee()).toEqual(charged);
    expect(stockSnapshot(itemId, date).movements).toEqual(posted.movements);

    await info.attach('workflow-evidence', { contentType: 'application/json', body: JSON.stringify({
      scenarioId: 'WASTE-DAMAGE-HTTP', reportId, operationId: entry.id, itemId,
      actors: [manager.user.id, owner.user.id, accountant.user.id, head.user.id], employeeId: seed.liabilityEmployeeId,
      beforeQty: before.stock, afterQty: posted.stock, stockMovement: posted.movements.find((movement: { movement_type: string }) => movement.movement_type === 'waste_out'),
      employeeDeltaHalalas: charged.balance - startingLedger.balance, frozenAt: snapshot.costFrozenAt,
    }) });
  } finally {
    await logoutMobile(owner, 'brand-owner');
  }
});
