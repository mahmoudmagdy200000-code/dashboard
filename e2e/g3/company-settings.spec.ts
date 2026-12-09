import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { CompanyShell } from '../src/ui/dashboard';
import { env } from '../src/env';
import { expectLogin, loginAdmin, logoutAdmin } from '../src/api/auth';
import { ok } from '../src/api/shiftCycle';
import { isolatedOrigins, openAs, withActor } from './isolated-session';

const endpoint = 'company/me/settings';
const initial = { percentageBasisPoints: 500, capHalalas: 10000 };
const revised = { percentageBasisPoints: 375, capHalalas: 4999 };

test('DEC-01 — company admin saves exact tolerance and the other tenant keeps its settings', async ({ page }, info) => {
  await withActor('company-admin', async admin => {
    const before = await admin.api.get(endpoint);
    expect(before.status).toBe(200);
    expect(before.body.purchaseTolerance).toEqual({ ...initial, revision: 0 });

    await openAs(page, 'company-admin', admin);
    await new CompanyShell(page).go('Company Settings', 'إعدادات الشركة');
    const group = page.getByRole('group', { name: 'Pre-tax purchase variance tolerance' });
    const rate = group.getByRole('spinbutton', { name: 'Line value percentage (%)' });
    const cap = group.getByRole('spinbutton', { name: 'SAR cap per line' });
    await expect(rate).toHaveValue('5.00');
    await expect(cap).toHaveValue('100.00');
    await rate.fill('3.75');
    await cap.fill('49.99');
    const response = page.waitForResponse(r =>
      new URL(r.url()).pathname === '/api/v1/' + endpoint && r.request().method() === 'PUT',
    );
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const saved = await response;
    expect(saved.status()).toBe(200);
    expect(saved.request().postDataJSON().purchaseTolerance).toEqual(revised);

    const denied = await withActor('accountant', actor => actor.api.call('PUT', endpoint, {
      data: { purchaseTolerance: initial },
    }));
    expect(denied.status).toBe(403);
    const persisted = await admin.api.get(endpoint);
    expect(persisted.body.purchaseTolerance).toMatchObject({ ...revised, revision: 1, updatedById: admin.user.id });
    await page.reload();
    await new CompanyShell(page).go('Company Settings', 'إعدادات الشركة');
    await expect(rate).toHaveValue('3.75');
    await expect(cap).toHaveValue('49.99');

    const other = await withActor('company-admin', async second => {
      expect(second.user.companyId).not.toBe(admin.user.companyId);
      const settings = await second.api.get(endpoint);
      expect(settings.status).toBe(200);
      expect(settings.body.purchaseTolerance).toEqual({ ...initial, revision: 0 });
      return second.user.companyId;
    }, env.namespace + '-b');

    await info.attach('workflow-evidence', {
      contentType: 'application/json',
      body: JSON.stringify({
        scenarioId: 'DEC-01-COMPANY-TOLERANCE', layer: 'browser-real-api',
        actorId: admin.user.id, role: 'company-admin', operationId: admin.user.companyId,
        before: initial, after: revised, otherCompanyId: other, otherCompanyAfter: initial,
        accountantWriteStatus: denied.status, stockMovement: 'not applicable to settings',
      }),
    });
  });
});

test('COMPANY-ROLE-REVOCATION — role replacement revokes the active session within the owning tenant', async ({}, info) => {
  const { api, password } = isolatedOrigins();
  const address = env.namespace + '.role-transition@fixture.invalid';
  const user = expectLogin('fixture role transition', await loginAdmin(api, address, password));
  let replacement: typeof user | undefined;
  try {
    await withActor('company-admin', async admin => {
      const members = ok(await admin.api.get('company/me/users'), 'read scoped company members').body.data;
      const member = members.find((row: { email: string }) => row.email === address);
      expect(member?.roleKey).toBe('accountant');
      const path = 'company/me/users/' + member.id;
      const { purchasingBranchBId: branchId } = JSON.parse(readFileSync(process.env.ASSAB_E2E_FIXTURE_MANIFEST!, 'utf8'));
      const change = { roleKey: 'branch', brandId: null, branchId };
      const foreign = await withActor('company-admin', other => other.api.call('PATCH', path, { data: change, idempotency: true }), env.namespace + '-b');
      expect(foreign.status).toBe(404);
      expect((await user.api.get('company/me/purchases')).status).toBe(200);
      const updated = ok(await admin.api.call('PATCH', path, { data: change, idempotency: true }), 'replace role and branch').body;
      expect(updated).toMatchObject({ roleKey: 'branch', branch: { id: branchId } });
      expect((await user.api.get('auth/me')).status).toBe(401);
      expect((await user.api.post('auth/refresh', { refreshToken: user.refreshToken })).status).toBe(401);

      replacement = expectLogin('sign in after role replacement', await loginAdmin(api, address, password));
      const identity = ok(await replacement.api.get('auth/me'), 'read effective permissions after role replacement').body;
      expect(identity.roles.map((role: { key: string }) => role.key)).toEqual(['branch']);
      expect(identity.roles[0].branchIds).toEqual([branchId]);
      expect((await replacement.api.get('company/me/purchases')).status).toBe(403);
      expect((await replacement.api.get('company/me/branch/overview')).status).toBe(200);

      // Exercise the member's full supported deactivation/archive lifecycle,
      // preserving the previous role-replacement regression assertions.
      const forbiddenToggle = await withActor('company-admin', other =>
        other.api.post(path + '/toggle-status', {}, true), env.namespace + '-b');
      expect(forbiddenToggle.status).toBe(404);
      const disabled = ok(await admin.api.post(path + '/toggle-status', {}, true), 'suspend scoped member').body;
      expect(disabled).toMatchObject({ id: member.id, status: 'inactive' });
      expect((await replacement.api.get('auth/me')).status).toBe(401);
      expect((await replacement.api.post('auth/refresh', { refreshToken: replacement.refreshToken })).status).toBe(401);
      const blockedLogin = await loginAdmin(api, address, password);
      expect(blockedLogin.session, 'inactive member must not get new credentials').toBeUndefined();
      expect(blockedLogin.result.status).toBe(403);
      const inactiveList = ok(await admin.api.get('company/me/users', { status: 'inactive' }), 'inactive membership readback').body.data;
      expect(inactiveList).toContainEqual(expect.objectContaining({ id: member.id, status: 'inactive' }));

      const enabled = ok(await admin.api.post(path + '/toggle-status', {}, true), 'reactivate scoped member').body;
      expect(enabled).toMatchObject({ id: member.id, status: 'active' });
      const resumed = expectLogin('reactivated branch member', await loginAdmin(api, address, password));
      try {
        const restored = ok(await resumed.api.get('auth/me'), 're-enabled role scope').body;
        expect(restored.roles.map((role: { key: string }) => role.key)).toEqual(['branch']);
        expect(restored.roles[0].branchIds).toEqual([branchId]);
        const deleteMember = async (actor: typeof user): Promise<number> =>
          (await fetch(new URL('/api/v1/' + path, api), {
            method: 'DELETE', headers: { Authorization: 'Bearer ' + actor.accessToken },
            redirect: 'error', signal: AbortSignal.timeout(30_000),
          })).status;
        const foreignArchive = await withActor('company-admin', other => deleteMember(other), env.namespace + '-b');
        expect(foreignArchive).toBe(404);
        expect(await deleteMember(admin)).toBe(204);
        expect((await resumed.api.get('auth/me')).status).toBe(401);
        expect((await resumed.api.post('auth/refresh', { refreshToken: resumed.refreshToken })).status).toBe(401);
      } finally {
        await logoutAdmin(resumed);
      }
      const archivedLogin = await loginAdmin(api, address, password);
      expect(archivedLogin.session, 'archived member must not sign in').toBeUndefined();
      expect(archivedLogin.result.status).toBe(403);
      expect((await admin.api.post(path + '/toggle-status', {}, true)).status).toBe(409);
      const archivedList = ok(await admin.api.get('company/me/users', { status: 'archived' }), 'archived membership readback').body.data;
      expect(archivedList).toContainEqual(expect.objectContaining({ id: member.id, status: 'archived' }));

      await info.attach('workflow-evidence', { contentType: 'application/json', body: JSON.stringify({
        scenarioId: 'COMPANY-ROLE-REVOCATION', memberId: member.id, userId: user.user.id,
        companyId: admin.user.companyId, changedBy: admin.user.id, branchId, oldRole: 'accountant', newRole: 'branch',
        foreignStatus: foreign.status, previousSessionStatus: 401,
        inactiveDenied: blockedLogin.result.status, archiveDenied: archivedLogin.result.status,
        unauthorizedMutationStatus: forbiddenToggle.status, terminalStatus: 'archived',
      }) });
    });
  } finally {
    await logoutAdmin(replacement);
    await logoutAdmin(user);
  }
});
