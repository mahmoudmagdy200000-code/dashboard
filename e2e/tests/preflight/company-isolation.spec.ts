import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fixtureEmail, loginAdmin, logoutAdmin, type AdminSession } from '../../src/api/auth';
import { env } from '../../src/env';

type Tenant = { namespace: string; companyId: string; branchId: string };

test('A10 synthetic tenants see their own branches only', async () => {
  const path = process.env.ASSAB_E2E_FIXTURE_MANIFEST;
  test.skip(env.mode !== 'isolated' || !path, 'Local isolated two-company fixture required');
  const fixture: Tenant & { secondary: Tenant } = JSON.parse(readFileSync(path!, 'utf8'));
  expect(fixture.companyId).not.toBe(fixture.secondary.companyId);
  expect(fixture.branchId).not.toBe(fixture.secondary.branchId);
  const origin = new URL(env.apiOrigin!);
  expect(origin.hostname).toBe('127.0.0.1');

  for (const [own, other] of [[fixture, fixture.secondary], [fixture.secondary, fixture]] as const) {
    let session: AdminSession | undefined;
    try {
      const login = await loginAdmin(origin.origin, fixtureEmail(own.namespace, 'accountant'), env.password!);
      session = login.session;
      expect(login.result.status, 'synthetic accountant login').toBe(200);
      expect(session?.user.companyId).toBe(own.companyId);
      const result = await session!.api.get('company/me/lookups/branches');
      expect(result.status).toBe(200);
      const ids = result.body.data.map((branch: { id: string }) => branch.id);
      expect(ids).toContain(own.branchId);
      expect(ids).not.toContain(other.branchId);
    } finally {
      await logoutAdmin(session);
    }
  }
});
