import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { test as base, expect, type Page } from '@playwright/test';
import { CompanyShell } from '../src/ui/dashboard';
import { fixtureEmail, loginAdmin, expectLogin, logoutAdmin } from '../src/api/auth';
import { env } from '../src/env';

const test = base.extend<{ accountant: Page }>({
  accountant: async ({ page }, use) => {
    if (env.mode !== 'isolated' || !env.password || !env.frontendUrl || !env.apiOrigin) {
      throw new Error('G3 requires isolated mode, fixture credentials and local frontend/API origins.');
    }
    for (const value of [env.frontendUrl, env.apiOrigin]) {
      const url = new URL(value);
      if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.origin !== value) {
        throw new Error('G3 requires explicit loopback origins.');
      }
    }
    const session = expectLogin('synthetic accountant', await loginAdmin(env.apiOrigin, fixtureEmail(env.namespace, 'accountant'), env.password));
    try {
      // Restrict the browser to this isolated pair. The local Vite proxy must target the fixture API.
      await page.route('**/*', route => {
        const origin = new URL(route.request().url()).origin;
        return [env.apiOrigin, env.frontendUrl].includes(origin) ? route.continue() : route.abort();
      });
      await page.addInitScript(({ accessToken, refreshToken, frontend }) => {
        if (location.origin !== frontend) return;
        localStorage.setItem('asab_lang', 'en');
        localStorage.setItem('asab_entry_selection', JSON.stringify({ slug: 'asab/CompanyDashboard', role: 'accountant' }));
        sessionStorage.setItem('asab.tokens', JSON.stringify({ accessToken, refreshToken }));
      }, { accessToken: session.accessToken, refreshToken: session.refreshToken, frontend: env.frontendUrl });
      await page.goto(env.frontendUrl);
      await use(page);
    } finally {
      await logoutAdmin(session);
    }
  },
});

test('FIX-01 / UAT-FA-01 — accountant registers a synthetic asset and searches the persisted register', async ({ accountant: page }) => {
  const name = 'G3 fixture ' + randomUUID();
  const register = '/api/v1/accountant/assets';
  const opened = page.waitForResponse(r => new URL(r.url()).pathname === register && r.request().method() === 'GET');
  await new CompanyShell(page).go('Fixed Assets', 'الأصول الثابتة');
  const initial = await opened;
  expect(initial.status()).toBe(200);
  const { meta } = await initial.json();
  expect(meta.branches).toHaveLength(1);
  const branchId = meta.branches[0].id;
  await page.getByRole('button', { name: /Add New Asset|إضافة أصل جديد/ }).click();
  await page.getByPlaceholder(/ثلاجة عرض/).fill(name);
  await page.getByRole('combobox').filter({ has: page.locator('option[value=""]', { hasText: /Select Branch|اختر الفرع/ }) }).selectOption(branchId);
  await page.getByPlaceholder('0.00', { exact: true }).fill('123.45');
  const posted = page.waitForResponse(r => new URL(r.url()).pathname === register && r.request().method() === 'POST');
  await page.getByRole('button', { name: /Save & Send to Branch|حفظ وإرسال للفرع/ }).click();
  const created = await posted;
  expect(created.status()).toBe(201);
  const asset = await created.json();
  expect(asset).toMatchObject({ branchId, name, costHalalas: 12345, status: 'pending_branch' });
  expect(asset.publicId).toMatch(/^FA-/);
  const search = page.getByPlaceholder(/Asset name, code or custodian|اسم الأصل أو الكود/);
  const filtered = page.waitForResponse(r => {
    const url = new URL(r.url());
    return url.pathname === register && url.searchParams.get('search') === asset.publicId;
  });
  await search.fill(asset.publicId);
  const result = await filtered;
  expect(result.status()).toBe(200);
  const { data } = await result.json();
  expect(data.map((row: { id: string }) => row.id)).toEqual([asset.id]);
  await expect(page.getByText(name, { exact: true })).toBeVisible();
});

test('INV-04 — accountant switches between monthly and daily inventory reviews', async ({ accountant: page }) => {
  const response = (type: string) => page.waitForResponse(r => {
    const url = new URL(r.url());
    return url.pathname === '/api/v1/company/me/inventory/branches' && url.searchParams.get('type') === type;
  });
  const monthly = response('monthly');
  await new CompanyShell(page).go('Inventory', 'المخزون');
  expect((await monthly).status()).toBe(200);
  await expect(page.getByRole('heading', { name: /Monthly — current vs. previous month|الجرد الشهري —/ })).toBeVisible();
  const daily = response('daily');
  await page.getByRole('button', { name: /^(Daily|الجرد اليومي)$/ }).click();
  const res = await daily;
  expect(res.status()).toBe(200);
  expect(Array.isArray((await res.json()).branches)).toBe(true);
  await expect(page.getByRole('heading', { name: /Daily — stock equation|الجرد اليومي —/ })).toBeVisible();
});

test('FIX-01 / UAT-FA-11/12 — download, inspect, fill and selectively import an XLSX template', async ({ accountant: page }, info) => {
  const prefix = 'G3 workbook ' + randomUUID();
  const reg = '/api/v1/accountant/assets';
  const importApi = '/api/v1/company/me/assets/import';
  const opened = page.waitForResponse(r => new URL(r.url()).pathname === reg);
  await new CompanyShell(page).go('Fixed Assets', 'الأصول الثابتة');
  const { meta } = await (await opened).json();
  expect(meta.branches).toHaveLength(1);
  const branchId = meta.branches[0].id;

  await page.getByRole('button', { name: /Import from Excel|استيراد من Excel/ }).click();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'XLSX', exact: true }).click();
  const template = await downloaded;
  expect(template.suggestedFilename()).toMatch(/\.xlsx$/i);
  const destination = info.outputPath('fixture.xlsx');
  const templatePath = info.outputPath('template.xlsx');
  await template.saveAs(templatePath);
  execFileSync('php', [fileURLToPath(new URL('./prepare-asset-workbook.php', import.meta.url)), templatePath, destination, branchId, prefix]);

  const previewed = page.waitForResponse(r => new URL(r.url()).pathname === importApi + '/preview', { timeout: 18_000 });
  await page.locator('#asab-asset-import-input').setInputFiles({
    name: 'fixture.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: readFileSync(destination),
  });
  const preview = await previewed;
  expect(preview.status()).toBe(201);
  const { batchId, summary } = await preview.json();
  expect(summary.parsedRows).toBe(3);
  const row = (suffix: string) => page.getByRole('row').filter({ has: page.getByText(prefix + suffix, { exact: true }) }).getByRole('checkbox');
  await expect(row(' selected')).toBeChecked();
  await expect(row(' invalid')).toBeDisabled();
  await row(' unselected').uncheck();

  const confirmed = page.waitForResponse(r => new URL(r.url()).pathname === importApi + '/' + batchId + '/confirm');
  await page.getByRole('button', { name: /Confirm Import & Notify|تأكيد الاستيراد وإرسال/ }).click();
  const imported = await confirmed;
  expect(imported.status()).toBe(201);
  const { createdAssets } = await imported.json();
  expect(createdAssets).toHaveLength(1);
  expect(createdAssets[0]).toMatchObject({ name: prefix + ' selected', costHalalas: 1234, status: 'pending_branch' });
  await page.getByRole('button', { name: /Return to Asset Registry|العودة إلى سجل الأصول/ }).click();
  const readback = page.waitForResponse(r => {
    const url = new URL(r.url());
    return url.pathname === reg && url.searchParams.get('search') === prefix;
  });
  await page.getByPlaceholder(/Asset name, code or custodian|اسم الأصل أو الكود/).fill(prefix);
  expect((await (await readback).json()).data.map((asset: { id: string }) => asset.id)).toEqual([createdAssets[0].id]);
  await expect(page.getByText(prefix + ' selected', { exact: true })).toBeVisible();
});
