import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { ApiClient } from '../src/api/client';
import type { AdminSession } from '../src/api/auth';
import { env } from '../src/env';
import { isolatedOrigins } from './isolated-session';

export async function purchaseFinance(accountant: ApiClient, head: ApiClient, orderId: string, total: number, reReview = false) {
  const ops = await accountant.get('operations', { moduleKey: 'purchases', pageSize: 100 });
  expect(ops.status).toBe(200);
  const row = ops.body.data.find((op: { sourceId: string }) => op.sourceId === orderId);
  expect(row?.id).toBeTruthy();
  const path = 'operations/' + row.id;
  const eligible = async () => {
    const response = await head.get('head/erp/eligible-operations', { pageSize: 100 });
    expect(response.status).toBe(200);
    return response.body.data.find((op: { id: string }) => op.id === row.id);
  };
  expect((await head.post(path + '/final-approve', {}, true)).status).toBe(409);
  expect((await accountant.post(path + '/approve', {}, true)).status).toBe(200);
  expect(await eligible()).toBeUndefined();
  const returnNote = 'Recheck the substituted invoice evidence';
  if (reReview) {
    const returned = await head.post(path + '/return-for-review', { note: returnNote }, true);
    expect(returned.status, returned.code).toBe(200);
    expect(returned.body.status).toBe('pending');
    expect((await head.post(path + '/final-approve', {}, true)).status).toBe(409);
    expect(await eligible()).toBeUndefined();
    expect((await accountant.post(path + '/approve', {}, true)).status).toBe(200);
  }
  expect((await head.post(path + '/final-approve', {}, true)).status).toBe(200);
  expect(await eligible()).toMatchObject({ id: row.id, amountHalalas: total, status: 'final-approved' });

  const audit = await accountant.get(path + '/audit-trail');
  expect(audit.status).toBe(200);
  if (reReview) expect(audit.body.data).toContainEqual(expect.objectContaining({ note: returnNote }));
  const steps = audit.body.data.map((step: { stageId: string }) => step.stageId);
  expect(steps.at(-1)).toBe('final');
  return { operationId: row.id, steps };
}

export async function physicalCredit(
  manager: ApiClient, accountant: AdminSession, head: AdminSession,
  orderId: string, lineId: string, checkStock: () => Promise<number>,
  terms: { credit: number; variance: number; owner?: AdminSession },
) {
  const path = 'purchase/returns';
  const initial = await checkStock();
  const { credit, variance, owner } = terms;
  const created = await manager.post(path, {
    purchase_order_id: orderId, required_action: owner ? 'cash_refund' : 'credit_future_order',
    items: [{ purchase_order_item_id: lineId, return_quantity: 1, quality_reason: 'poor' }],
  }, true);
  expect(created.status, created.code).toBe(201);
  const ret = created.body.data;
  const returnPath = path + '/' + ret.id;
  const financePath = 'purchases/returns/' + ret.id;

  const { api, password } = isolatedOrigins();
  const supplier = await ApiClient.create(api);
  try {
    const login = await supplier.post('supplier/auth/login', { identifier: env.namespace + '.supplier-a@fixture.invalid', password });
    expect(login.status).toBe(200);
    supplier.withToken(login.body.data.token);
    const approved = await supplier.post('supplier/returns/' + ret.id + '/approve', { resolution_type: owner ? 'refund' : 'credit' }, true);
    expect(approved.status, approved.code).toBe(200);
  } finally {
    if (supplier.hasToken) await supplier.post('supplier/auth/logout');
    await supplier.dispose();
  }

  expect(await checkStock()).toBe(initial);
  expect((await accountant.api.post(financePath + '/review', {}, true)).status).toBe(409);
  const evidence = await manager.post(returnPath + '/refund-decision/evidence', {
    document_ref: 'Synthetic credit ' + ret.id,
    lines: [{ return_item_id: ret.items[0].id, credited_halalas: credit }],
  }, true);
  expect(evidence.status, evidence.code).toBe(200);
  expect(evidence.body.lines[lineId]).toMatchObject({ variance_halalas: variance, limit_halalas: 900 });
  const decision = { context_hash: evidence.body.context_hash, purchase_order_item_ids: [lineId],
    reason: 'Reconciled the supplier document against the original purchase' };
  const decisionPath = returnPath + '/refund-decision/approve';
  if (owner) expect((await manager.post(decisionPath, decision, true)).status).toBe(403);
  const decided = await (owner?.api ?? manager).post(decisionPath, decision, true);
  expect(decided.status, decided.code).toBe(200);
  expect(await checkStock()).toBe(initial);
  const handover = randomUUID();
  expect((await manager.post(returnPath + '/confirm-handover', {}, handover)).status).toBe(200);
  expect((await manager.post(returnPath + '/confirm-handover', {}, handover)).status).toBe(200);
  expect(await checkStock()).toBe(initial - 1);

  expect((await head.api.post(financePath + '/final-approve', {}, true)).status).toBe(409);
  expect((await accountant.api.post(financePath + '/review', {}, true)).status).toBe(200);
  const credits = async () => {
    const response = await head.api.get('head/erp/eligible-operations', { pageSize: 100 });
    expect(response.status).toBe(200);
    return response.body.data.filter((op: { sourceId?: string; amountHalalas: number }) =>
      op.sourceId === ret.id || op.amountHalalas === -credit);
  };
  expect(await credits()).toHaveLength(0);
  const final = await head.api.post(financePath + '/final-approve', {}, true);
  expect(final.status, final.code).toBe(200);
  expect(final.body.financial_status).toBe('approved_by_head');
  expect((await head.api.post(financePath + '/final-approve', {}, true)).body.approved_by_head_at).toBe(final.body.approved_by_head_at);
  const exported = await credits();
  expect(exported).toHaveLength(1);
  expect(exported[0]).toMatchObject({ amountHalalas: -credit, status: 'final-approved' });
  const posting = await accountant.api.get('operations/' + exported[0].id);
  expect(posting.status).toBe(200);
  expect(posting.body).toMatchObject({ sourceId: ret.id, sourceModule: 'purchase_return', amountHalalas: -credit });
  return { returnId: ret.id, creditOperationId: exported[0].id, creditHalalas: -credit, varianceHalalas: variance, approver: owner ? 'brand-owner' : 'branch-manager' };
}
