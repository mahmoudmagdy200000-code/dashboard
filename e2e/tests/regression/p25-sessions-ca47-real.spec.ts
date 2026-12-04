import { test, expect } from '@playwright/test';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

function evidenceDir(): string | null {
  const dir = process.env.CA47_EVIDENCE_DIR;
  if (!dir) return null;
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

test.describe('P25 / CA-47 — Real Integrated Active Sessions E2E (No Mocks)', () => {
  const baseUrl = process.env.ASSAB_E2E_FRONTEND_URL || 'http://127.0.0.1:4180';
  const email = process.env.CA47_ADMIN_EMAIL || 'ca47-admin@assab.test';
  const password = process.env.ASSAB_E2E_PASSWORD || 'Password123!';

  test('3 independent logins -> 3 logical rows -> revoke 1 -> access+refresh rejected -> 2 persist after reload', async ({
    page,
    request,
  }) => {
    const login = async (userAgent: string) => {
      const res = await request.post(`${baseUrl}/api/v1/auth/login`, {
        headers: { 'User-Agent': userAgent },
        data: { email, password },
      });
      expect(res.status()).toBe(200);
      return (await res.json()) as { accessToken: string; refreshToken: string; sessionId: string };
    };

    // 1. Three independent real logins
    const s1 = await login('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0');
    const s2 = await login('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1');
    const s3 = await login('Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15) Firefox/128.0');

    expect(s1.sessionId).toBeTruthy();
    expect(s2.sessionId).toBeTruthy();
    expect(s3.sessionId).toBeTruthy();
    expect(new Set([s1.sessionId, s2.sessionId, s3.sessionId]).size).toBe(3);

    await page.addInitScript((tok) => {
      window.localStorage.setItem('asab_lang', 'en');
      window.sessionStorage.setItem(
        'asab.tokens',
        JSON.stringify({ accessToken: tok.accessToken, refreshToken: tok.refreshToken }),
      );
    }, s1);

    const openActiveSessions = async () => {
      const mainDashBtn = page.getByRole('button', { name: /Main Dashboard/i });
      if (await mainDashBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
        await mainDashBtn.click();
      }
      await page.getByRole('button', { name: /System Settings/i }).click();
      await expect(page.getByRole('heading', { name: /System Settings/i, level: 2 })).toBeVisible();
      await page.getByRole('button', { name: /Active Sessions/i }).click();
      await expect(page.getByText('Active Sessions', { exact: true }).last()).toBeVisible();
    };

    await page.goto(`${baseUrl}/#/preview/asab/ASABPrototype`);
    await openActiveSessions();

    // 1. Three independent login sessions appear as 3 rows in Active Sessions
    await expect(page.getByText('3 sessions', { exact: true })).toBeVisible();
    const revokeButtons = page.getByRole('button', { name: /^Revoke$/ });
    await expect(revokeButtons).toHaveCount(3);
    await expect(page.getByText('This device', { exact: true })).toBeVisible();

    const outDir = evidenceDir();
    if (outDir) {
      await page.screenshot({ path: join(outDir, '01_real_3_sessions.png'), fullPage: false });
    }

    // 2. Revoke one non-current session (s2) from the Dashboard UI
    // Find the first enabled Revoke button (current session's Revoke button is disabled)
    const enabledRevokeIndex = (await revokeButtons.nth(0).isDisabled()) ? 1 : 0;
    const deletePromise = page.waitForResponse(
      (res) => res.url().includes('/api/v1/auth/sessions/') && res.request().method() === 'DELETE',
    );
    await revokeButtons.nth(enabledRevokeIndex).click();
    const deleteRes = await deletePromise;
    expect(deleteRes.status()).toBe(204);
    const revokedSessionId = deleteRes.url().split('/api/v1/auth/sessions/')[1];

    await expect(page.getByText('2 sessions', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Revoke$/ })).toHaveCount(2);

    if (outDir) {
      await page.screenshot({ path: join(outDir, '02_real_after_revoke_2_sessions.png'), fullPage: false });
    }

    // 3. Access and refresh are rejected for the revoked session, while the other non-current session stays valid
    const revokedTokens = revokedSessionId === s2.sessionId ? s2 : s3;
    const survivingTokens = revokedSessionId === s2.sessionId ? s3 : s2;

    const revokedMeRes = await request.get(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${revokedTokens.accessToken}` },
    });
    expect(revokedMeRes.status()).toBe(401);

    const revokedRefreshRes = await request.post(`${baseUrl}/api/v1/auth/refresh`, {
      data: { refreshToken: revokedTokens.refreshToken },
    });
    expect(revokedRefreshRes.status()).toBe(401);

    const survivingMeRes = await request.get(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${survivingTokens.accessToken}` },
    });
    expect(survivingMeRes.status()).toBe(200);

    // 4. The other two sessions persist after page reload
    await page.reload();
    await openActiveSessions();
    await expect(page.getByText('2 sessions', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Revoke$/ })).toHaveCount(2);

    if (outDir) {
      await page.screenshot({ path: join(outDir, '03_real_after_reload_2_sessions.png'), fullPage: false });
    }
  });
});
