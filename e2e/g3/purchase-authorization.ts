import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, type Browser } from '@playwright/test';
import { expectLogin, fixtureEmail, loginMobile, logoutMobile, type AdminSession } from '../src/api/auth';
import { ApiClient } from '../src/api/client';
import { env } from '../src/env';
import { CompanyShell } from '../src/ui/dashboard';
import { isolatedOrigins, openAs, withActor } from './isolated-session';

export async function verifySupplierDetailScope(orderId: string, privateValue: string) {
  const { api, password } = isolatedOrigins();
  for (const [tag, expected] of [['a', 200], ['b', 404]] as const) {
    const supplier = await ApiClient.create(api);
    try {
      const session = await supplier.post('supplier/auth/login', {
        identifier: env.namespace + '.supplier-' + tag + '@fixture.invalid', password,
      });
      expect(session.status).toBe(200);
      supplier.withToken(session.body.data.token);
      const detail = await supplier.get('supplier/orders/' + orderId);
      expect(detail.status, 'fixture supplier ' + tag + ' order detail').toBe(expected);
      if (tag === 'a') {
        expect(detail.body.data.id).toBe(orderId);
      } else {
        const missing = await supplier.get('supplier/orders/' + randomUUID());
        expect(missing.status).toBe(404);
        expect(detail.body).toEqual(missing.body);
        expect(detail.body.data ?? null).toBeNull();
        expect(JSON.stringify(detail.body)).not.toContain(orderId);
        expect(JSON.stringify(detail.body)).not.toContain(privateValue);
      }
    } finally {
      if (supplier.hasToken) await supplier.post('supplier/auth/logout');
      await supplier.dispose();
    }
  }
}

export async function verifyOrderHistoryScope(manager: ApiClient, orderId: string, privateValue: string) {
  const { api, password } = isolatedOrigins();
  const outsider = expectLogin('secondary fixture manager', await loginMobile(api, 'branch-manager',
    fixtureEmail(env.namespace + '-b', 'branch-manager'), password));
  try {
    const path = 'purchase/history/' + orderId;
    const allowed = await manager.get(path);
    expect(allowed.status).toBe(200);
    expect(JSON.stringify(allowed.body.data)).toContain(orderId);
    const denied = await outsider.api.get(path);
    expect([403, 404]).toContain(denied.status);
    expect(denied.body.data ?? null).toBeNull();
    expect(JSON.stringify(denied.body)).not.toContain(orderId);
    expect(JSON.stringify(denied.body)).not.toContain(privateValue);
    return { actorId: outsider.user.id, status: denied.status };
  } finally {
    await logoutMobile(outsider, 'branch-manager');
  }
}

export async function verifyPurchaseEvidenceScope(
  operationId: string, download: URL, privateValues: string[], supplier: AdminSession,
) {
  const { api } = isolatedOrigins();
  expect(download.origin).toBe(api);
  async function assertDenied(actor: AdminSession) {
    const denied = [];
    for (const url of [
      new URL('/api/v1/operations/' + operationId, api),
      new URL('/api/v1/operations/' + operationId + '/attachments', api),
      download,
    ]) {
      const response = await fetch(url, {
        headers: { Authorization: 'Bearer ' + actor.accessToken, Accept: 'application/json' },
        redirect: 'manual', signal: AbortSignal.timeout(30_000),
      });
      expect([403, 404], 'out-of-scope actor receives a denial').toContain(response.status);
      expect(response.headers.get('location')).toBeNull();
      expect(response.headers.get('content-disposition')).toBeNull();
      expect(response.headers.get('content-type')).toContain('application/json');
      const body = await response.text();
      for (const value of privateValues) expect(body).not.toContain(value);
      expect(JSON.parse(body).data ?? null).toBeNull();
      denied.push(response.status);
    }
    return { actorId: actor.user.id, tenantId: actor.user.companyId, denied };
  }

  const supplierDenials = await assertDenied(supplier);
  const foreignTenantDenials = await withActor('accountant', outsider => {
    expect(outsider.user.companyId).not.toBe(env.companyId);
    return assertDenied(outsider);
  }, env.namespace + '-b');
  return { supplierDenials, foreignTenantDenials };
}

export async function verifyPurchaseBrowserAndExpiry(browser: Browser, invoice: string, download: URL, filename: string) {
  const { api } = isolatedOrigins();
  expect(download.origin).toBe(api);
  const foreignBrowserActorId = await withActor('accountant', async outsider => {
    expect(outsider.user.companyId).not.toBe(env.companyId);
    const page = await browser.newPage({ serviceWorkers: 'block' });
    try {
      await openAs(page, 'accountant', outsider, 'ASABPrototype');
      const [list] = await Promise.all([
        page.waitForResponse(r => new URL(r.url()).pathname === '/api/v1/company/me/purchases' && r.request().method() === 'GET'),
        new CompanyShell(page).go('Purchases', 'المشتريات'),
      ]);
      expect(list.status()).toBe(200);
      expect(JSON.stringify(await list.json())).not.toContain(invoice);
      await expect(page.getByText(invoice, { exact: true })).toHaveCount(0);
      return outsider.user.id;
    } finally {
      await page.close();
    }
  }, env.namespace + '-b');

  const expiredDownloadStatus = await withActor('accountant', async reader => {
    expect(reader.user.companyId).toBe(env.companyId);
    const read = () => fetch(download, {
      headers: { Authorization: 'Bearer ' + reader.accessToken, Accept: 'application/json' },
      redirect: 'manual', signal: AbortSignal.timeout(30_000),
    });
    const authorized = await read();
    expect(authorized.status).toBe(200);
    await authorized.arrayBuffer();
    const tokenId = reader.accessToken.split('|')[0] ?? '';
    expect(/^\d+$/.test(tokenId)).toBe(true);
    const expire = fileURLToPath(new URL('./expire-purchase-session.py', import.meta.url));
    execFileSync('python3', [expire, tokenId, reader.user.id, env.companyId]);
    const expired = await read();
    expect(expired.status).toBe(401);
    expect(expired.headers.get('location')).toBeNull();
    expect(expired.headers.get('content-disposition')).toBeNull();
    const body = await expired.text();
    expect(body).not.toContain(filename);
    expect(body).not.toContain(invoice);
    return expired.status;
  });
  return { foreignBrowserActorId, expiredDownloadStatus };
}
