import { expect } from '@playwright/test';
import type { AdminSession, MobileSession } from '../src/api/auth';

export async function correctDailyCount(
  manager: MobileSession, accountant: AdminSession, head: AdminSession, date: string,
  itemId: string, label: string,
) {
  const startTime = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).format(new Date());
  const created = await manager.api.post('inventory/daily-quick/sessions', {
    assigned_to_type: 'personal', inventory_date: date, start_time: startTime, notes: label,
    items: [{ item_id: itemId, quantity: 4 }],
  }, true);
  expect([200, 201], created.code).toContain(created.status);
  const countId = created.body.data.id;
  const counts = await accountant.api.get('operations', { moduleKey: 'inventory', pageSize: 100 });
  expect(counts.status).toBe(200);
  const operation = counts.body.data.find((row: { sourceId?: string }) => row.sourceId === countId);
  expect(operation?.id).toBeTruthy();
  const path = 'operations/' + operation.id;
  const correct = 'accountant/inventory/' + path + '/correct';
  const reason = 'Synthetic recount of the same item';
  const data = { items: [{ itemId, actualQty: 3, reason }] };
  const before = await accountant.api.post(correct, data, true);
  expect(before.status).toBe(409);
  expect(before.code).toBe('INVENTORY_NOT_FINAL_APPROVED');
  expect((await accountant.api.post(path + '/approve', {}, true)).status).toBe(200);
  expect((await head.api.post(path + '/final-approve', {}, true)).body.status).toBe('final-approved');
  expect((await head.api.post(correct, data, true)).status).toBe(403);
  const corrected = await accountant.api.post(correct, data, true);
  expect(corrected.status, corrected.code).toBe(200);
  expect(corrected.body.correctionHistory).toEqual([expect.objectContaining({
    itemId, oldQty: 4, newQty: 3, delta: -1, correctedById: accountant.user.id, reason,
  })]);
  return { countId, operationId: operation.id, correction: corrected.body.correctionHistory[0] };
}
