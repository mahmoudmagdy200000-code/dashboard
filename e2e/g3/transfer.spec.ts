import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { expectLogin, loginMobile, logoutMobile } from '../src/api/auth';
import { ok } from '../src/api/shiftCycle';
import { env } from '../src/env';
import { isolatedOrigins } from './isolated-session';

test('TRANSFER-HTTP — request two items, receive partially, and return remaining quantities exactly once', async ({}, info) => {
  const { api, password } = isolatedOrigins();
  const fixture = JSON.parse(readFileSync(process.env.ASSAB_E2E_FIXTURE_MANIFEST!, 'utf8'));
  const receiverBranch: string = fixture.branchId;
  const senderBranch: string = fixture.purchasingBranchBId;
  const items = fixture.transferItems as Array<{ id: string; opening: number; costHalalas: number }>;
  expect(items).toHaveLength(2);
  expect(senderBranch).not.toBe(receiverBranch);
  const received = [7, 8];
  const quantity = 10;
  const reader = fileURLToPath(new URL('./read-purchase-costs.py', import.meta.url));
  const snapshot = (branch: string) => items.map(item => JSON.parse(execFileSync('python3', [
    reader, env.companyId, branch, item.id, env.businessDate.slice(0, 7), '--stock',
  ], { encoding: 'utf8' })));

  const login = async (tag: string) => expectLogin(tag, await loginMobile(api, 'branch-manager',
    env.namespace + '.' + tag + '@fixture.invalid', password));
  const receiver = await login('branch-manager');
  try {
    const sender = await login('purchasing-branch-b');
    try {
      const before = [snapshot(senderBranch), snapshot(receiverBranch)];
      for (const branch of before) expect(branch.map(row => row.stock)).toEqual(items.map(it => it.opening));
      const request = ok(await receiver.api.post('purchase/orders', { branches: [{
        branch_id: senderBranch,
        items: items.map(item => ({ item_id: item.id, quantity })),
      }] }, true), 'create an actual internal transfer', 201).body.data;
      expect(request).toHaveLength(1);
      const order = request[0];
      expect(order.status).toBe('pending');
      expect(order.items).toHaveLength(2);
      const details = 'purchase/pending/internal-transfer/' + order.id;
      const approval = 'purchase/pending/' + order.id + '/approve-transfer';
      const receiving = 'purchase/receiving/orders/' + order.id;
      expect([snapshot(senderBranch), snapshot(receiverBranch)]).toEqual(before);
      ok(await sender.api.post(approval, { action: 'approve_all', ready_time: '1_hour' }), 'sender dispatches stock');
      ok(await receiver.api.get(details), 'receiver views dispatched order');
      expect(snapshot(senderBranch).map(row => row.stock)).toEqual(items.map(item => item.opening - quantity));
      expect(snapshot(receiverBranch).map(row => row.stock)).toEqual(items.map(item => item.opening));

      const receipt = order.items.map((line: { id: string; item_id: string }) => {
        const index = items.findIndex(item => item.id === line.item_id);
        expect(index).toBeGreaterThanOrEqual(0);
        return { purchase_order_item_id: line.id, quantity_received: received[index] };
      });
      ok(await receiver.api.post(receiving + '/receive-internal-transfer', { items: receipt }), 'receiver records a partial receipt', 201);
      const partial = [snapshot(senderBranch), snapshot(receiverBranch)];
      expect(partial[1]!.map(row => row.stock)).toEqual(items.map((item, i) => item.opening + received[i]!));
      const close = receiving + '/close-transfer-variance';
      const payload = { resolution: 'returned_to_sender', reason: 'Synthetic return of both in-transit remainders', idempotency_key: randomUUID() };
      expect((await sender.api.post(close, payload)).status).toBe(403);
      expect([snapshot(senderBranch), snapshot(receiverBranch)]).toEqual(partial);
      const resolved = ok(await receiver.api.post(close, payload), 'receiver returns the rest').body.data;
      expect(resolved.order_status).toBe('closed');
      expect(resolved.closed_variance_ids).toHaveLength(2);
      const final = [snapshot(senderBranch), snapshot(receiverBranch)];
      expect(ok(await receiver.api.post(close, payload), 'repeat the exact variance command').body.data.idempotent_replay).toBe(true);
      expect([snapshot(senderBranch), snapshot(receiverBranch)]).toEqual(final);
      for (const [i, item] of items.entries()) {
        const arrived = received[i]!;
        const remainder = quantity - arrived;
        expect(final[0]![i].stock).toBe(item.opening - arrived);
        expect(final[1]![i].stock).toBe(item.opening + arrived);
        const senderMovements = final[0]![i].movements.filter((m: { movement_type: string }) => m.movement_type.startsWith('transfer_'));
        const receiverMovements = final[1]![i].movements.filter((m: { movement_type: string }) => m.movement_type.startsWith('transfer_'));
        expect(senderMovements).toEqual([
          expect.objectContaining({ movement_type: 'transfer_out', qty_delta: -quantity, unit_cost_halalas: item.costHalalas, total_cost_halalas: quantity * item.costHalalas }),
          expect.objectContaining({ movement_type: 'transfer_return_in', qty_delta: remainder, unit_cost_halalas: item.costHalalas, total_cost_halalas: remainder * item.costHalalas }),
        ]);
        expect(receiverMovements).toEqual([
          expect.objectContaining({ movement_type: 'transfer_in', qty_delta: arrived, unit_cost_halalas: item.costHalalas, total_cost_halalas: arrived * item.costHalalas }),
        ]);
      }

      await info.attach('workflow-evidence', {
        contentType: 'application/json',
        body: JSON.stringify({ scenarioId: 'TRANSFER-HTTP', orderId: order.id, senderBranch, receiverBranch,
          senderId: sender.user.id, receiverId: receiver.user.id, varianceIds: resolved.closed_variance_ids,
          before, partial, final }),
      });
    } finally {
      await logoutMobile(sender, 'branch-manager');
    }
  } finally {
    await logoutMobile(receiver, 'branch-manager');
  }
});
