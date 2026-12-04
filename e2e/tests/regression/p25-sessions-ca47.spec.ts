import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

interface LogicalSessionRow {
  id: string;
  device: string;
  name: string;
  ip: string;
  lastUsedAt: string;
  createdAt: string;
  expiresAt: string;
  current: boolean;
}

const HERE = dirname(fileURLToPath(import.meta.url));
const DASHBOARD_ROOT = resolve(HERE, '..', '..', '..');
const MOCKUP_SANDBOX_DIR = join(DASHBOARD_ROOT, 'artifacts', 'mockup-sandbox');

function evidenceDir(): string | null {
  const dir = process.env.CA47_EVIDENCE_DIR;
  if (!dir) return null;
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

async function waitForServer(url: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // server not ready yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for preview server at ${url}`);
}

test.describe('P25 / CA-47 — AdminSettings Active Sessions (logical session families)', () => {
  let serverProc: ChildProcess | null = null;
  let baseUrl = process.env.ASSAB_E2E_FRONTEND_URL ?? '';

  test.beforeAll(async () => {
    if (baseUrl) return;
    const port = 4175;
    baseUrl = `http://127.0.0.1:${port}`;
    const viteBin = join(MOCKUP_SANDBOX_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
    serverProc = spawn(
      process.execPath,
      [viteBin, 'preview', '--port', String(port), '--host', '127.0.0.1', '--strictPort'],
      {
        cwd: MOCKUP_SANDBOX_DIR,
        stdio: 'ignore',
        env: { ...process.env, BASE_PATH: '/' },
      },
    );
    await waitForServer(baseUrl);
  });

  test.afterAll(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill();
    }
  });

  test('renders 3 logical session rows, revokes 1 via DELETE /api/v1/auth/sessions/:id, and persists 2 across reload', async ({
    page,
  }) => {
    const now = Date.now();
    const iso = (offsetMin: number) => new Date(now + offsetMin * 60_000).toISOString();

    // Mirrors P25 backend AuthService::sessions() output: 3 logical AdminSession family rows
    // from 3 logins (NOT 6 access+refresh PersonalAccessToken rows), with safe labels and no secrets.
    let sessions: LogicalSessionRow[] = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        device: 'Chrome 130 on Windows 11',
        name: 'Chrome 130 on Windows 11',
        ip: '192.168.10.21',
        lastUsedAt: iso(-2),
        createdAt: iso(-120),
        expiresAt: iso(60 * 24),
        current: true,
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        device: 'Safari on iPhone 15',
        name: 'Safari on iPhone 15',
        ip: '10.0.4.18',
        lastUsedAt: iso(-18),
        createdAt: iso(-300),
        expiresAt: iso(60 * 24),
        current: false,
      },
      {
        id: '33333333-3333-4333-8333-333333333333',
        device: 'Firefox on macOS',
        name: 'Firefox on macOS',
        ip: '172.16.0.42',
        lastUsedAt: iso(-90),
        createdAt: iso(-600),
        expiresAt: iso(60 * 24),
        current: false,
      },
    ];

    const deletedIds: string[] = [];
    let sessionsGetCount = 0;

    await page.route('**/api/v1/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const path = url.pathname;
      const method = req.method().toUpperCase();

      if (path === '/api/v1/auth/me' && method === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            id: 'usr-admin-1',
            name: 'System Admin',
            email: 'admin@assab.test',
            role: 'admin',
            companyId: null,
            roles: [
              {
                key: 'admin',
                scope: 'all',
                brandIds: [],
                restaurantIds: [],
                branchIds: [],
                moduleKeys: [],
              },
            ],
            permissions: {},
          }),
        });
      }

      if (path === '/api/v1/auth/sessions' && method === 'GET') {
        sessionsGetCount += 1;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ data: sessions }),
        });
      }

      if (path.startsWith('/api/v1/auth/sessions/') && method === 'DELETE') {
        const targetId = path.slice('/api/v1/auth/sessions/'.length);
        deletedIds.push(targetId);
        sessions = sessions.filter((s) => s.id !== targetId);
        return route.fulfill({ status: 204, body: '' });
      }

      if (path === '/api/v1/admin/settings' && method === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            notifications: {
              approvalNotifications: true,
              subscriptionAlerts: true,
              dailyPerformanceReports: false,
            },
            backup: { dailyAutoBackup: true, weeklyBackup: true, dataEncryption: true },
            api: { erpConnection: true, paymentGatewayConnection: false, mobileAppInterface: true },
            security: {
              twoFactorAuthRequired: false,
              sessionDurationMinutes: 60,
              passwordPolicyEnabled: true,
            },
          }),
        });
      }

      // Deterministic empty responses for unrelated dashboard background queries
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: [] }),
      });
    });

    await page.addInitScript(() => {
      window.localStorage.setItem('asab_lang', 'en');
      window.sessionStorage.setItem(
        'asab.tokens',
        JSON.stringify({
          accessToken: 'e2e-session-access',
          refreshToken: 'e2e-session-refresh',
        }),
      );
    });

    const openActiveSessions = async () => {
      await page.getByRole('button', { name: /System Settings/i }).click();
      await expect(page.getByRole('heading', { name: /System Settings/i, level: 2 })).toBeVisible();
      await page.getByRole('button', { name: /Active Sessions/i }).click();
      await expect(page.getByText('Active Sessions', { exact: true }).last()).toBeVisible();
    };

    await page.goto(`${baseUrl}/#/preview/asab/ASABPrototype`);
    await openActiveSessions();

    // 1. Initial load renders 3 logical session rows with safe labels and no secrets
    await expect(page.getByText('3 sessions', { exact: true })).toBeVisible();
    await expect(page.getByText('Chrome 130 on Windows 11', { exact: true })).toBeVisible();
    await expect(page.getByText('Safari on iPhone 15', { exact: true })).toBeVisible();
    await expect(page.getByText('Firefox on macOS', { exact: true })).toBeVisible();
    await expect(page.getByText('This device', { exact: true })).toBeVisible();

    const revokeButtons = page.getByRole('button', { name: /^Revoke$/ });
    await expect(revokeButtons).toHaveCount(3);
    await expect(revokeButtons.nth(0)).toBeDisabled();
    await expect(revokeButtons.nth(1)).toBeEnabled();
    await expect(revokeButtons.nth(2)).toBeEnabled();

    const modalText = await page.locator('div[dir="rtl"]').filter({ hasText: 'Active Sessions' }).first().innerText();
    expect(modalText).not.toMatch(/e2e-session-access|e2e-session-refresh|Bearer|token_hash|password/i);

    const outDir = evidenceDir();
    if (outDir) {
      await page.screenshot({ path: join(outDir, '01_initial_3_sessions.png'), fullPage: false });
    }

    // 2. Selective revocation of 1 specific session via the UI button
    const deletePromise = page.waitForResponse(
      (res) =>
        res.url().includes('/api/v1/auth/sessions/22222222-2222-4222-8222-222222222222') &&
        res.request().method() === 'DELETE',
    );
    await revokeButtons.nth(1).click();
    const deleteRes = await deletePromise;
    expect(deleteRes.status()).toBe(204);
    expect(deletedIds).toEqual(['22222222-2222-4222-8222-222222222222']);

    await expect(page.getByText('2 sessions', { exact: true })).toBeVisible();
    await expect(page.getByText('Safari on iPhone 15')).toHaveCount(0);
    await expect(page.getByText('Chrome 130 on Windows 11', { exact: true })).toBeVisible();
    await expect(page.getByText('Firefox on macOS', { exact: true })).toBeVisible();

    if (outDir) {
      await page.screenshot({ path: join(outDir, '02_after_revoke_2_sessions.png'), fullPage: false });
    }

    // 3. Reload page and verify 2 remaining logical sessions persist
    const getsBeforeReload = sessionsGetCount;
    await page.reload();
    await openActiveSessions();

    expect(sessionsGetCount).toBeGreaterThan(getsBeforeReload);
    await expect(page.getByText('2 sessions', { exact: true })).toBeVisible();
    await expect(page.getByText('Safari on iPhone 15')).toHaveCount(0);
    await expect(page.getByText('Chrome 130 on Windows 11', { exact: true })).toBeVisible();
    await expect(page.getByText('Firefox on macOS', { exact: true })).toBeVisible();

    if (outDir) {
      await page.screenshot({ path: join(outDir, '03_after_reload_2_sessions.png'), fullPage: false });
    }
  });
});
