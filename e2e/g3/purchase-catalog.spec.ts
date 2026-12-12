import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { createPurchaseCatalog } from '../src/acceptance/dashboard';
import { id } from '../src/acceptance/runtime';
import { expectLogin, loginAdmin, logoutAdmin } from '../src/api/auth';
import { env } from '../src/env';
import { isolatedOrigins } from './isolated-session';

test('PUR-00 — create both synthetic catalog items in the real procurement dashboard', async ({}, info) => {
  const { api, frontend, password } = isolatedOrigins();
  const procurement = expectLogin('local procurement', await loginAdmin(
    api, env.namespace + '.procurement@fixture.invalid', password,
  ));
  try {
    expect(procurement.user.companyId).toBe(env.companyId);
    expect(procurement.user.roles.map(role => role.key)).toContain('procurement');
    const result = await createPurchaseCatalog({
      cfg: { apiOrigin: frontend, dashboardOrigin: frontend },
      admin: async role => {
        expect(role).toBe('procurement');
        return procurement;
      },
      allowWrites: async () => { isolatedOrigins(); },
      label: randomUUID(),
      record: (_key, value) => id(value),
    });
    expect(new Set(result.productIds).size).toBe(2);
    await info.attach('workflow-evidence', {
      contentType: 'application/json',
      body: JSON.stringify({
        scenarioId: 'PUR-00', layer: 'browser-real-api',
        actorId: procurement.user.id, role: 'procurement', companyId: procurement.user.companyId,
        before: 'unregistered SKU names', after: result, stockMovement: 'no stock posting in catalog registration',
      }),
    });
  } finally {
    await logoutAdmin(procurement);
  }
});
