import { expect, test } from '@playwright/test';
import { CompanyShell } from '../src/ui/dashboard';
import { env } from '../src/env';
import { openAs, withActor } from './isolated-session';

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
