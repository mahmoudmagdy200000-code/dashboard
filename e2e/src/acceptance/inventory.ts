import { expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { ops, pollFor } from '../api/shiftCycle';
import type { ApiClient } from '../api/client';
import { branchCatalogue, type BranchItem } from './catalogue';
import { get, id, need, passHttp, post, rows, type ConsumptionFixture, type Runtime, type StockFixture } from './runtime';

function stockFixture(rt: Runtime) {
  const inv = rt.cfg.inventory;
  need(inv?.items.length, 'Configure the synthetic inventory items.');
  for (const item of inv.items) {
    id(item.id);
    need(item.name.startsWith('UAT ') && typeof item.unitCode === 'string' && item.unitCode.trim() &&
      [item.count, item.consumed].every(x => Number.isFinite(x) && x >= 0),
    'Each inventory fixture needs a UAT item name, unit and test quantities.');
  }
  need(new Set(inv.items.map(x => x.id)).size === inv.items.length, 'Inventory fixture IDs must be unique.');
  return inv;
}

async function operationFor(a: ApiClient, rt: Runtime, moduleKey: 'inventory' | 'waste', sourceId: string) {
  return pollFor(`${moduleKey} operation linked to the new record`, async () => {
    const entries = rows(await get(a, 'operations', 'Accountant operations', {
      moduleKey, branchId: rt.cfg.branchAId, pageSize: 100,
    }));
    return entries.find(x => x.moduleKey === moduleKey && x.branchId === rt.cfg.branchAId && x.sourceId === sourceId);
  });
}

async function inScopeInventory(rt: Runtime) {
  const inv = stockFixture(rt);
  const { api: bm } = await rt.mobile('managerA');
  const body = await get(bm, 'inventory/daily-quick/branch-items', 'Branch inventory catalogue', { per_page: 100 });
  const list = rows(body);
  for (const item of inv.items) {
    need(list.some(row => String(row.item_id ?? row.id) === item.id && (row.item_name ?? row.name) === item.name),
      'A configured UAT item is absent from the branch inventory catalogue.');
  }
  return { inv, bm };
}

async function snapshot(a: ApiClient, rt: Runtime) {
  return get(a, `accountant/inventory/branches/${id(rt.cfg.branchAId)}/daily-reconciliation`,
    'Accountant daily reconciliation', { date: rt.date });
}

function countLine(data: any, item: StockFixture) {
  const line = (data.items ?? []).find((i: any) => i.itemId === item.id);
  expect(line?.itemId, 'Daily variance belongs to the newly counted item').toBe(item.id);
  return line;
}

async function finalize(a: ApiClient, h: ApiClient, key: string) {
  passHttp(await ops.approve(a, key), 'Accountant approves count');
  const body = passHttp(await ops.finalApprove(h, key), 'Head accountant finalizes count');
  expect(body.status).toBe('final-approved');
}

export async function approveDailyCount(rt: Runtime) {
  const { inv, bm } = await inScopeInventory(rt);
  const { api: a } = await rt.admin('accountant');
  const { api: h } = await rt.admin('head');
  const previous = await snapshot(a, rt);
  need(previous.items?.length === 0 && !previous.consumptionSourceRef,
    'The fixture branch must use a date with no count or imported coverage.');
  await rt.allowWrites();
  const now = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).format(new Date());
  const body = (await post(bm, 'inventory/daily-quick/sessions', 'Branch manager submits daily count', {
    assigned_to_type: 'personal',
    inventory_date: rt.date,
    start_time: now,
    notes: rt.label,
    items: inv.items.map(item => ({ item_id: item.id, quantity: item.count, notes: rt.label })),
  }, [200, 201])).data;
  const sessionId = rt.record('dailyCount', body?.id);
  const op = await operationFor(a, rt, 'inventory', sessionId);
  const key = rt.record('inventoryOperation', op.id);
  await finalize(a, h, key);
  const waiting = await snapshot(a, rt);
  expect(waiting.consumptionStatus).toBe('awaiting_consumption');
  expect(waiting.awaitingConsumption).toBe(true);
  expect(waiting.totalVarianceValueHalalas).toBeNull();
  for (const item of inv.items) {
    const line = countLine(waiting, item);
    expect(line.actualQty).toBe(item.count);
    expect(line.varianceQty).toBeNull();
  }
  return { sessionId, operationId: key, status: 'final-approved', consumptionStatus: 'awaiting_consumption' };
}

async function peerStock(api: ApiClient, branchId: string, item: StockFixture) {
  const data = await get(api, 'purchase/orders/transfer-items', 'Synthetic stock across fixture branches', {
    branch_id: branchId, item_id: item.id,
  });
  const row = rows(data).find(x => String(x.item_id) === item.id && x.item_name === item.name);
  need(row, 'The UAT item is absent from the peer branch stock response.');
  const stock = row.available_in_transferring_branch?.quantity;
  expect(typeof stock, 'Numeric branch stock').toBe('number');
  return stock as number;
}

async function monthlyCost(a: ApiClient, rt: Runtime, branchId: string, item: StockFixture, openingUnit: number, purchaseUnit?: number) {
  const data = await post(a, 'accountant/inventory/monthly-costs/recalculate', 'Recalculate synthetic weighted cost', {
    branchId, itemId: item.id, yearMonth: rt.date.slice(0, 7),
    openingQty: 10,
    openingValueHalalas: openingUnit * 10,
    purchasesQty: purchaseUnit === undefined ? 0 : 10,
    purchasesValueHalalas: (purchaseUnit ?? 0) * 10,
    status: 'PROVISIONAL',
  });
  const expected = purchaseUnit === undefined ? openingUnit : Math.round((openingUnit + purchaseUnit) / 2);
  expect(data.unit_cost_halalas).toBe(expected);
  return expected;
}

export async function wasteFinalApproval(rt: Runtime) {
  const { inv, bm } = await inScopeInventory(rt);
  need(rt.cfg.branchBId, 'A peer fixture branch is required for the stock readback.');
  need(Number.isSafeInteger(inv.wasteUnitCostHalalas) && inv.wasteUnitCostHalalas > 0, 'Configure the staged waste unit cost.');
  const item = inv.items[0]!;
  const { api: b } = await rt.mobile('managerB');
  const { api: a } = await rt.admin('accountant');
  const { api: h } = await rt.admin('head');
  const readStock = () => peerStock(b, rt.cfg.branchAId, item);
  const initial = await readStock();
  need(initial >= 2, 'At least two units of the synthetic item are required for waste approval.');
  await rt.allowWrites();
  const target = inv.wasteUnitCostHalalas;
  const opening = Math.max(1, target - 500);
  await monthlyCost(a, rt, rt.cfg.branchAId, item, opening, 2 * target - opening);
  const payload = (await post(bm, 'inventory/waste-damage/reports', 'Create independent branch waste report', {
    assigned_to_type: 'personal',
    items: [{
      item_id: item.id, quantity: 2, problem_type: 'waste', reason: 'production_error',
      justification_text: rt.label, price_per_unit: 1,
    }],
  }, [200, 201])).data;
  const report = wasteReport(payload);
  const reportId = rt.record('wasteReport', report?.id);
  if (!wasteSubmitted(report)) {
    const receipt = (await post(bm, `inventory/waste-damage/reports/${reportId}/submit`, 'Submit waste report')).data;
    expect(wasteSubmitted(wasteReport(receipt)), 'The draft was submitted exactly once').toBe(true);
  }
  expect(await readStock()).toBe(initial);
  const op = await operationFor(a, rt, 'waste', reportId);
  const opId = rt.record('wasteOperation', op.id);
  await post(a, `company/me/waste/${opId}/approve`, 'Accountant approves waste review');
  expect(await readStock()).toBe(initial);
  passHttp(await ops.finalApprove(h, opId), 'Head accountant finalizes waste');
  expect(await readStock()).toBeCloseTo(initial - 2, 3);
  rt.record('wasteFinalized', opId);
  const frozen = async () => {
    const final = await get(a, `operations/${opId}`, 'Final waste operation');
    expect(final.status).toBe('final-approved');
    const product = final.payload?.products?.find((x: any) => x.itemId === item.id);
    expect(product?.costFrozenAt).toBeTruthy();
    expect(product?.postedUnitCostHalalas).toBe(target);
    expect(product?.postedTotalCostHalalas).toBe(2 * target);
    return product.costFrozenAt;
  };
  const frozenAt = await frozen();
  await monthlyCost(a, rt, rt.cfg.branchAId, item, opening, 2 * (target + 1500) - opening);
  expect(await frozen()).toBe(frozenAt);
  return { reportId, operationId: opId, stockDeltaBeforeFinal: 0, stockDeltaAfterFinal: -2, frozenCostHalalas: 2 * target };
}

type WasteReport = { id?: unknown; status?: unknown; submitted_at?: unknown };

export function wasteReport(data: unknown): WasteReport {
  expect(!Array.isArray(data) || data.length === 1, 'One synthetic waste report was created').toBe(true);
  const row = Array.isArray(data) ? data[0] : data;
  expect(row !== null && typeof row === 'object' && !Array.isArray(row), 'The waste response contains a report').toBe(true);
  return row as WasteReport;
}

export function wasteSubmitted(report: WasteReport): boolean {
  if (typeof report.submitted_at === 'string' && report.submitted_at.trim()) {
    expect(report.status, 'The submitted report awaits approval').toBe('pending');
    return true;
  }
  expect(report.submitted_at, 'The API explicitly identifies an unsubmitted report').toBeNull();
  expect(['draft', 'pending'].includes(String(report.status)), 'Only a draft or pending unsubmitted report may be submitted').toBe(true);
  return false;
}

type ConsumptionLine = ConsumptionFixture & { unitCode: string };

export function consumptionCoverage(catalogue: BranchItem[], counted: StockFixture[], additional: ConsumptionFixture[]) {
  const quantities = new Map<string, ConsumptionFixture>();
  need(Array.isArray(additional), 'inventory.additionalConsumption must be a list of explicit fixture quantities.');
  for (const row of [...counted, ...additional]) {
    need(row && typeof row.id === 'string' && Number.isFinite(row.consumed) && row.consumed >= 0,
      'Each consumption fixture needs a mobile item ID and an explicit non-negative synthetic quantity.');
    need(!quantities.has(row.id), 'A mobile item appears more than once in the consumption fixtures.');
    quantities.set(row.id, row);
  }
  const byId = new Map(catalogue.map(row => [row.id, row]));
  need([...quantities.keys()].every(itemId => byId.has(itemId)),
    'A configured consumption item is absent from the signed-in branch catalogue.');
  for (const row of counted) {
    const catalogued = byId.get(row.id);
    need(catalogued?.name === row.name && catalogued.unit.trim().toUpperCase() === row.unitCode.trim().toUpperCase(),
      'A counted item does not match the name and unit from the branch catalogue.');
  }
  const missing = catalogue.filter(item => !quantities.has(item.id));
  need(missing.length === 0, `COMPLETE consumption needs explicit test quantities for ${missing.length} more branch item(s) in inventory.additionalConsumption.`);
  const complete: ConsumptionLine[] = catalogue.map(item => ({
    id: item.id,
    unitCode: item.unit.trim(),
    consumed: quantities.get(item.id)!.consumed,
  }));
  return { complete, partial: counted };
}

const csvCell = (value: string | number) => {
  const cell = String(value);
  return /[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
};

export async function importConsumptionRevision(
  a: ApiClient, branch: string, date: string, label: string, status: 'PARTIAL' | 'COMPLETE',
  revision: number, input: ConsumptionLine[],
) {
  const source = `${label}-${status}`;
  const headers = 'branch_code,business_date,item_code,unit_code,consumed_qty,included_waste_qty,revision,day_status,includes_waste,source_ref';
  const lines = input.map(item => [
    branch, date, item.id, item.unitCode, item.consumed, 0, revision, status, 'FALSE', source,
  ].map(csvCell).join(','));
  const response = await a.call('POST', 'accountant/consumption-imports/preview', {
    multipart: {
      file: { name: `${source}.csv`, mimeType: 'text/csv', buffer: Buffer.from([headers, ...lines, ''].join('\n')) },
      sourceSystem: 'external_pos',
    },
  });
  const batch = passHttp(response, `Preview ${status} consumption`);
  const batchId = id(batch?.id);
  if (batch.preview_summary?.valid !== true) {
    const fields = Array.isArray(batch.validation_errors) ? [...new Set(batch.validation_errors
      .map((row: { field?: unknown }) => row.field)
      .filter((field: unknown) => typeof field === 'string' && /^[a-z_,]{1,50}$/.test(field)))].join(', ') : '';
    throw new Error(`Consumption ${status} preview rejected${fields ? ` on fields ${fields}` : ''}.`);
  }
  await post(a, `accountant/consumption-imports/${batchId}/confirm`, `Confirm ${status} consumption`);
  return { source, batchId };
}

export async function importConsumption(rt: Runtime) {
  need(rt.refs.inventoryOperation, 'A finalized synthetic count is required.');
  const inv = stockFixture(rt);
  const { api: a } = await rt.admin('accountant');
  const { api: bm } = await rt.mobile('managerA');
  const catalogue = await branchCatalogue(bm);
  const coverage = consumptionCoverage(catalogue, inv.items, inv.additionalConsumption ?? []);
  expect((await get(a, `operations/${rt.refs.inventoryOperation}`, 'Read finalized count before import')).status).toBe('final-approved');
  const now = await snapshot(a, rt);
  expect(now.awaitingConsumption).toBe(true);
  await rt.allowWrites();
  const previewImport = async (status: 'PARTIAL' | 'COMPLETE', revision: number, input: ConsumptionLine[]) => {
    const imported = await importConsumptionRevision(a, rt.cfg.branchAId, rt.date, rt.label, status, revision, input);
    rt.record(`consumption${status}`, imported.batchId);
    return imported.source;
  };
  await previewImport('PARTIAL', 1, coverage.partial);
  const partial = await snapshot(a, rt);
  expect(partial.totalVarianceValueHalalas).toBeNull();
  expect(partial.awaitingConsumption).toBe(true);
  const completed = await previewImport('COMPLETE', 2, coverage.complete);
  const result = await snapshot(a, rt);
  expect(result.consumptionStatus).toBe('complete');
  expect(result.awaitingConsumption).toBe(false);
  expect(result.consumptionSourceRef).toBe(completed);
  expect(Number(result.consumptionRevision)).toBe(2);
  expect(Number.isSafeInteger(result.totalVarianceValueHalalas)).toBe(true);
  for (const item of inv.items) {
    const line = countLine(result, item);
    expect(line.consumed).toBe(item.consumed);
    expect(line.actualQty).toBe(item.count);
    const expected = line.opening + line.received + line.transfers - item.consumed - line.waste;
    expect(line.expectedQty).toBeCloseTo(expected, 3);
    expect(line.varianceQty).toBeCloseTo(expected - item.count, 3);
  }
  if (rt.refs.wasteFinalized) expect(countLine(result, inv.items[0]!).waste).toBe(2);
  return { state: 'complete', revision: 2, countedItems: inv.items.length, completeImportItems: coverage.complete.length,
    totalVarianceValueHalalas: result.totalVarianceValueHalalas };
}

export async function correctDailyCount(rt: Runtime) {
  const key = rt.refs.inventoryOperation;
  need(key, 'No finalized synthetic count to correct.');
  const inv = stockFixture(rt);
  const { api: a, user } = await rt.admin('accountant');
  const item = inv.items[0]!;
  need(item.count >= 1, 'Use a first count of at least one for the correction scenario.');
  const before = await snapshot(a, rt);
  expect(countLine(before, item).actualQty).toBe(item.count);
  await rt.allowWrites();
  const afterQty = item.count - 1;
  const corrected = await post(a, `accountant/inventory/operations/${key}/correct`, 'Accountant corrects approved count', {
    items: [{ itemId: item.id, actualQty: afterQty, reason: rt.label }],
  });
  const history = corrected.correctionHistory;
  expect(history?.length).toBe(1);
  expect(history[0].oldQty).toBe(item.count);
  expect(history[0].newQty).toBe(afterQty);
  expect(history[0].correctedById).toBe(user.id);
  expect(Date.parse(history[0].correctedAt)).not.toBeNaN();
  const detail = await get(a, `operations/${key}`, 'Read corrected finalized count');
  expect(detail.status).toBe('final-approved');
  const readBack = await snapshot(a, rt);
  expect(countLine(readBack, item).actualQty).toBe(afterQty);
  expect(readBack.correctionHistory).toEqual(history);
  return { operationId: key, beforeQty: item.count, afterQty, auditEntries: history.length };
}

export async function inventoryTransfer(rt: Runtime) {
  const inv = stockFixture(rt);
  const { branchAId, branchBId } = rt.cfg;
  need(branchBId, 'Configure the second synthetic branch.');
  need(inv.items.length >= 2, 'Use a separate UAT item for the internal transfer.');
  const item = inv.items[1]!;
  const { api: a } = await rt.mobile('managerA');
  const { api: b } = await rt.mobile('managerB');
  const { api: accountant } = await rt.admin('accountant');
  await rt.checkBranch(branchBId);
  const receiverBefore = await peerStock(b, branchAId, item);
  const senderBefore = await peerStock(a, branchBId, item);
  need(senderBefore >= 10, 'Branch B needs ten units of the dedicated transfer item.');
  need(Number.isSafeInteger(inv.transferSenderUnitCostHalalas) && inv.transferSenderUnitCostHalalas > 0, 'Configure the sender weighted cost.');
  await rt.allowWrites();
  await monthlyCost(accountant, rt, branchBId, item, inv.transferSenderUnitCostHalalas);
  const orders = rows(await post(a, 'purchase/orders', 'Create internal stock transfer for fixture branches', {
    branches: [{
      branch_id: branchBId, priority: 'normal', justification: rt.label,
      items: [{ item_id: item.id, quantity: 10, quality: 'standard' }],
    }],
    is_draft: false,
  }, [201]));
  expect(orders.length).toBe(1);
  const transferId = rt.record('inventoryTransfer', orders[0]?.id);
  const summary = (await get(a, `purchase/orders/${transferId}/summary`, 'Internal transfer summary')).data;
  expect(summary?.request_summary?.from?.id).toBe(branchBId);
  expect(summary?.items?.length).toBe(1);
  const orderItemId = id(summary.items[0].id);
  await post(b, `purchase/pending/${transferId}/approve-transfer`, 'Sender approves dispatch', {
    action: 'approve_all', ready_time: '1_hour',
  });
  expect(await peerStock(a, branchBId, item)).toBeCloseTo(senderBefore - 10, 3);
  expect(await peerStock(b, branchAId, item)).toBeCloseTo(receiverBefore, 3);
  await post(a, `purchase/receiving/orders/${transferId}/receive-internal-transfer`, 'Receiver confirms eight actual units', {
    items: [{ purchase_order_item_id: orderItemId, quantity_received: 8 }],
  }, [201]);
  expect(await peerStock(b, branchAId, item)).toBeCloseTo(receiverBefore + 8, 3);
  const history = async () => (await get(a, `purchase/history/${transferId}`, 'Transfer history')).data;
  expect((await history()).request_summary?.status).toBe('variance');
  const body = { resolution: 'returned_to_sender', reason: rt.label, idempotency_key: randomUUID() };
  const endpoint = `purchase/receiving/orders/${transferId}/close-transfer-variance`;
  const closure = await post(a, endpoint, 'Receiving manager closes two physically returned synthetic units', body);
  expect(closure.data?.order_status).toBe('closed');
  expect(closure.data?.closed_variance_ids?.length).toBe(1);
  expect(await peerStock(a, branchBId, item)).toBeCloseTo(senderBefore - 8, 3);
  expect(await peerStock(b, branchAId, item)).toBeCloseTo(receiverBefore + 8, 3);
  expect((await history()).request_summary?.status).toBe('closed');
  return { transferId, sent: 10, received: 8, returned: 2, closedBy: 'receiving branch manager' };
}
