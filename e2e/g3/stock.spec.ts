import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { test as base, expect, type Page, type TestInfo } from '@playwright/test';
import { pngProof } from '../src/acceptance/finance';
import { branchManager, releaseActors } from '../src/actors';
import type { AdminSession } from '../src/api/auth';
import { ok } from '../src/api/shiftCycle';
import { CompanyShell } from '../src/ui/dashboard';
import { moveReceivedAsset } from './asset-transfer';
import { openAs, withActor } from './isolated-session';

const test = base.extend<{ accountant: { page: Page; actorId: string; session: AdminSession } }>({
  accountant: async ({ page }, use) => {
    await withActor('accountant', async session => {
      await openAs(page, 'accountant', session);
      await use({ page, actorId: session.user.id, session });
    });
  },
});

async function evidence(info: TestInfo, actorId: string, scenarioId: string, facts: object) {
  await info.attach('workflow-evidence', {
    contentType: 'application/json',
    body: JSON.stringify({ scenarioId, layer: 'browser-real-api', role: 'accountant', actorId, ...facts }),
  });
}

test('FIX-01 / UAT-FA-01 — accountant registers an asset, branch receives it, and accountant confirms its original value', async ({ accountant: { page, actorId, session } }, info) => {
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
  const manager = await branchManager();
  try {
    const base = 'branch-manager/fixed-assets/';
    const receivables = async () => ok(await manager.api.get(base + 'receive-assets'), 'pending branch receipts').body.data.data;
    const entry = (await receivables()).find((row: { assetCode: string }) => row.assetCode === asset.publicId);
    expect(entry).toMatchObject({ toBranchId: branchId, type: 'from_finance' });
    const zone = ok(await manager.api.post(base + 'zones', { name: 'Synthetic receipt zone ' + randomUUID() }),
      'create branch zone', 201).body.data;
    const types = ok(await manager.api.get(base + 'types'), 'read active asset types').body.data.data;
    expect(types.length).toBeGreaterThan(0);
    const fields = (pendingId: string) => ({
      type: 'from_finance', 'items[0][assetId]': pendingId, 'items[0][assignedZoneId]': zone.id,
      'items[0][assetTypeId]': types[0].id, 'items[0][assetCount]': 1, 'items[0][excellentCount]': 1,
      'items[0][needAttentionCount]': 0, 'items[0][problemCount]': 0, 'items[0][image]': pngProof,
    });
    const receive = (pendingId: string) => manager.api.call('POST', base + 'receive-assets/confirm', { multipart: fields(pendingId) });
    const first = ok(await receive(entry.id), 'confirm physical receipt', 201).body.data;
    expect(first.failed).toEqual([]);
    expect(first.received).toHaveLength(1);
    const receipt = first.received[0];
    expect(receipt).toMatchObject({ assetId: entry.id, received_count: 1 });
    const replay = ok(await receive(entry.id), 'repeat identical branch receipt', 201).body.data;
    expect(replay.received).toEqual([expect.objectContaining({ session_id: receipt.session_id, idempotent_replay: true })]);
    expect((await receivables()).some((row: { id: string }) => row.id === entry.id)).toBe(false);

    const read = async () => ok(await session.api.get('accountant/assets', { search: asset.publicId }), 'asset register readback').body.data;
    expect(await read()).toEqual([expect.objectContaining({ id: asset.id, status: 'pending_accountant', receivedById: manager.user.id })]);
    ok(await session.api.post('accountant/assets/' + asset.id + '/confirm', {}), 'accountant confirms receipt');
    expect(await read()).toEqual([expect.objectContaining({
      id: asset.id, branchId, publicId: asset.publicId, receivedById: manager.user.id,
      status: 'confirmed', originalValueHalalas: 12345, bookValueHalalas: 12345,
    })]);
    await evidence(info, actorId, 'UAT-FA-01/05', {
      branchId, operationId: asset.id, publicId: asset.publicId, receiptId: entry.id, sessionId: receipt.session_id,
      managerId: manager.user.id, costHalalas: 12345, before: asset.status, after: 'confirmed',
    });
    const companion = ok(await session.api.post('accountant/assets', {
      name: 'Companion to ' + name, branchId, category: 'equipment', cost: 2500,
    }, true), 'register second transfer asset', 201).body;
    const companionReceipt = (await receivables()).find((row: { assetCode: string }) => row.assetCode === companion.publicId);
    expect(companionReceipt?.id).toBeTruthy();
    ok(await receive(companionReceipt.id), 'physically receive second asset at source', 201);
    ok(await session.api.post('accountant/assets/' + companion.id + '/confirm', {}, true), 'confirm second asset at source');
    const transfer = await moveReceivedAsset(manager, asset.publicId, name, types[0].id, companion.publicId);
    await evidence(info, actorId, 'FIX-01-TRANSFER-AND-DAMAGE', {
      ...transfer, branchId, senderId: manager.user.id, bookValueHalalas: 12345,
    });
  } finally {
    await releaseActors();
  }
});

test('INV-04 — accountant switches between monthly and daily inventory reviews', async ({ accountant: { page, actorId } }, info) => {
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
  const dailyBranches = (await res.json()).branches;
  expect(Array.isArray(dailyBranches)).toBe(true);
  await expect(page.getByRole('heading', { name: /Daily — stock equation|الجرد اليومي —/ })).toBeVisible();
  await evidence(info, actorId, 'INV-04', {
    before: 'monthly view', after: 'daily view', dailyBranchCount: dailyBranches.length,
    stockMovement: 'read-only review', requestMethod: res.request().method(),
  });
});

test('FIX-01 / UAT-FA-11/12 — download, inspect, fill and selectively import an XLSX template', async ({ accountant: { page, actorId } }, info) => {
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
  await evidence(info, actorId, 'UAT-FA-11/12', {
    branchId, operationId: batchId, costHalalas: 1234, assetId: createdAssets[0].id,
    before: { parsedRows: summary.parsedRows, selectedRows: 1 },
    after: { registeredRows: createdAssets.length, state: createdAssets[0].status },
    stockMovement: 'import awaits physical receipt',
  });
});
