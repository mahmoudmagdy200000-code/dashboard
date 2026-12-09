import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { adminAs, branchManager, releaseActors } from '../src/actors';
import { expectLogin, fixtureEmail, loginAdmin, loginMobile, logoutAdmin, logoutMobile } from '../src/api/auth';
import { ok } from '../src/api/shiftCycle';
import { env } from '../src/env';
import { isolatedOrigins } from './isolated-session';

test.afterEach(releaseActors);

test('OPENING-STOCK-VALUATION — branch opening stock reconciles to independent monthly valuation records', async ({}, info) => {
  const { api, password } = isolatedOrigins();
  const seed = JSON.parse(readFileSync(process.env.ASSAB_E2E_FIXTURE_MANIFEST!, 'utf8'));
  const item = seed.transferItems[0];
  const yearMonth = '2026-09';
  const path = 'accountant/inventory/monthly-costs/';
  const reader = fileURLToPath(new URL('./read-purchase-costs.py', import.meta.url));
  const snapshot = (branchId: string, companyId = env.companyId, itemId = item.id) => JSON.parse(execFileSync('python3', [
    reader, companyId, branchId, itemId, yearMonth, '--stock',
  ], { encoding: 'utf8' }));
  const manager = await branchManager();
  const accountant = await adminAs('accountant');
  const head = await adminAs('head-accountant');
  const peer = expectLogin('branch B accountant', await loginAdmin(api, env.namespace + '.report-accountant-b@fixture.invalid', password));
  const foreign = expectLogin('foreign head', await loginAdmin(api, fixtureEmail(seed.secondary.namespace, 'head-accountant'), password));
  const peerManager = expectLogin('branch B inventory counter', await loginMobile(api, 'branch-manager',
    env.namespace + '.purchasing-branch-b@fixture.invalid', password));
  try {
    const inputs = [
      { branchId: env.branchId, itemId: item.id, yearMonth, openingQty: item.opening, openingValueHalalas: item.opening * item.costHalalas },
      { branchId: seed.purchasingBranchBId, itemId: item.id, yearMonth, openingQty: item.opening, openingValueHalalas: item.opening * 1400 },
    ] as const;
    const before = inputs.map(input => snapshot(input.branchId));
    expect(before.map(row => row.stock)).toEqual([item.opening, item.opening]);
    expect(before.map(row => row.monthly)).toEqual([null, null]);
    const foreignBefore = snapshot(seed.secondary.branchId, seed.secondary.companyId);

    expect((await accountant.api.post(path + 'recalculate', inputs[1], true)).status).toBe(404);
    expect((await peer.api.post(path + 'recalculate', inputs[0], true)).status).toBe(404);
    expect((await foreign.api.post(path + 'recalculate', inputs[0], true)).status).toBe(404);
    expect((await accountant.api.post(path + 'recalculate', { ...inputs[0], openingValueHalalas: -1 }, true)).status).toBe(422);
    expect(inputs.map(input => snapshot(input.branchId))).toEqual(before);

    const results = [];
    for (const [input, actor, counter, index] of [[inputs[0], accountant, manager, 0], [inputs[1], peer, peerManager, 1]] as const) {
      const mutationKey = crypto.randomUUID();
      const first = ok(await actor.api.post(path + 'recalculate', input, mutationKey), 'record opening valuation').body;
      expect(first).toMatchObject({ company_id: env.companyId, branch_id: input.branchId, status: 'PROVISIONAL', revision: 1 });
      expect(first.approved_by_id).toBeNull();
      const replay = ok(await actor.api.post(path + 'recalculate', input, mutationKey), 'repeat provisional calculation').body;
      expect(replay).toMatchObject({ id: first.id, opening_qty: first.opening_qty,
        opening_value_halalas: first.opening_value_halalas, unit_cost_halalas: first.unit_cost_halalas, revision: 2 });
      const approval = { branchId: input.branchId, itemId: item.id, yearMonth };
      expect((await actor.api.post(path + 'approve', approval, true)).status).toBe(403);
      expect(await head.api.post(path + 'approve', approval, true))
        .toMatchObject({ status: 409, code: 'APPROVED_INVENTORY_COUNT_REQUIRED' });
      const saved = snapshot(input.branchId);
      expect(saved).toEqual({ ...before[index], monthly: expect.objectContaining({
        id: first.id, opening_qty: input.openingQty, opening_value_halalas: input.openingValueHalalas,
        unit_cost_halalas: input.openingValueHalalas / input.openingQty, status: 'PROVISIONAL', revision: 2,
      }) });
      const month = 'inventory/monthly';
      const countId = ok(await counter.api.post(month, { inventory_date: yearMonth + '-30' }, true),
        'start the period closing count', 201).body.data.id;
      const countPath = month + '/' + countId;
      const lines = ok(await counter.api.get(countPath + '/products'), 'read branch count items').body.data as Array<{ item_id: string; id: string }>;
      expect(lines.map(row => row.item_id)).toContain(item.id);
      for (const line of lines) {
        const quantity = snapshot(input.branchId, env.companyId, line.item_id).stock;
        expect(typeof quantity).toBe('number');
        ok(await counter.api.call('PUT', countPath + '/products/' + line.id, { data: { quantity_inventory: quantity } }),
          'enter measured item quantity from the synthetic fixture');
      }
      ok(await counter.api.post(countPath + '/submit', {}, true), 'submit counted stock for review');
      const inventory = ok(await actor.api.get('operations', { moduleKey: 'inventory', pageSize: 100 }), 'find submitted count').body.data;
      const count = inventory.find((row: { sourceId: string }) => row.sourceId === countId);
      expect(count?.branchId).toBe(input.branchId);
      const operation = 'operations/' + count.id;
      expect(ok(await actor.api.post(operation + '/approve', {}, true), 'accountant approves count').body.status).toBe('approved');
      expect(ok(await head.api.post(operation + '/final-approve', {}, true), 'head finalizes count').body.status).toBe('final-approved');

      const counted = snapshot(input.branchId);
      expect(counted.stock).toBe(saved.stock);
      expect(counted.monthly).toEqual(saved.monthly);
      expect(counted.movements).toHaveLength(saved.movements.length + 1);
      const countMovement = counted.movements.find((row: { source_id: string }) => row.source_id === countId);
      expect(countMovement).toMatchObject({
        movement_type: 'stocktake_adjustment', source_type: 'monthly_inventory', qty_delta: 0, total_cost_halalas: 0,
      });
      expect((await head.api.post(operation + '/final-approve', {}, true)).status).toBe(409);
      expect(snapshot(input.branchId)).toEqual(counted);
      const close = () => head.api.post(path + 'approve', approval, true);
      const approved = ok(await close(), 'head approves opening-based period valuation').body;
      expect(approved).toMatchObject({ id: first.id, status: 'APPROVED', revision: 2, approved_by_id: head.user.id,
        approved_at: expect.any(String), unit_cost_halalas: saved.monthly.unit_cost_halalas });
      expect(ok(await close(), 'repeat close without a second posting').body).toEqual(approved);
      expect(await actor.api.post(path + 'recalculate', { ...input, openingValueHalalas: input.openingValueHalalas + 1 }, true))
        .toMatchObject({ status: 409, code: 'COST_PERIOD_CLOSED' });
      expect(snapshot(input.branchId)).toEqual({ ...counted, monthly: { ...saved.monthly, status: 'APPROVED' } });
      results.push({ actorId: actor.user.id, counterId: counter.user.id, branchId: input.branchId,
        countId, operationId: count.id, countMovement, valuation: approved, quantity: saved.stock });
    }
    expect(new Set(results.map(row => row.valuation.id)).size).toBe(2);
    expect(snapshot(seed.secondary.branchId, seed.secondary.companyId)).toEqual(foreignBefore);
    await info.attach('workflow-evidence', { contentType: 'application/json', body: JSON.stringify({
      scenarioId: 'OPENING-STOCK-VALUATION', companyId: env.companyId, yearMonth,
      headId: head.user.id, foreignActorId: foreign.user.id, results,
    }) });
  } finally {
    await logoutMobile(peerManager, 'branch-manager');
    await logoutAdmin(peer);
    await logoutAdmin(foreign);
  }
});
