import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { pngProof } from '../src/acceptance/finance';
import { expect, test, type Page } from '@playwright/test';
import { expectLogin, loginAdmin, loginMobile, logoutAdmin, logoutMobile } from '../src/api/auth';
import { branchCatalogue, linkedMobileItem } from '../src/acceptance/catalogue';
import { env } from '../src/env';
import { CompanyShell } from '../src/ui/dashboard';
import { correctDailyCount } from './inventory-correction';
import { verifyOrderHistoryScope, verifyPurchaseBrowserAndExpiry, verifyPurchaseEvidenceScope, verifySupplierDetailScope } from './purchase-authorization';
import { reconcileMixedReceipts } from './purchase-mixed-receipts';
import { physicalCredit, purchaseFinance } from './purchase-closeout';
import { isolatedOrigins, openAs, withActor } from './isolated-session';

function purchaseCosts(itemId: string, period: string) {
  const reader = fileURLToPath(new URL('./read-purchase-costs.py', import.meta.url));
  return JSON.parse(execFileSync('python3', [reader, env.companyId!, env.branchId!, itemId, period], { encoding: 'utf8' }));
}

async function supplierLogin(tag: 'a' | 'b') {
  const { api, password } = isolatedOrigins();
  const session = expectLogin('fixture supplier', await loginAdmin(api, env.namespace + '.supplier-' + tag + '@fixture.invalid', password));
  expect(session.user.companyId).toBe(env.companyId);
  expect(session.user.roles.map(role => role.key)).toContain('supplier');
  return session;
}

type Product = { code: string; name: string; unit: string; price: string };

async function addSupplierItem(page: Page, product: Product) {
  await page.getByRole('button', { name: 'Add Item', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Add item' });
  await form.getByLabel('Item name').fill(product.name);
  await form.getByLabel('Code').fill(product.code);
  await form.getByLabel('Unit').fill(product.unit);
  await form.locator('#supplier-item-price').fill(product.price);
  const saved = page.waitForResponse(r =>
    new URL(r.url()).pathname === '/api/v1/asab/supplier/items' && r.request().method() === 'POST');
  await form.getByRole('button', { name: 'Save', exact: true }).click();
  const response = await saved;
  expect(response.status()).toBe(201);
  const link = await response.json();
  expect(link).toMatchObject({ name: product.name, code: product.code, unit: product.unit, priceHalalas: Math.round(Number(product.price) * 100) });
  await expect(form).toBeHidden();
  return { id: link.id, code: product.code, priceHalalas: link.priceHalalas };
}

test('SETUP-00 — register supplier links and verify priced items in both branches', async ({ browser }, info) => {
  const { api, password } = isolatedOrigins();
  const token = randomUUID().slice(0, 8);
  const flour = { code: 'UAT-FLOUR-' + token, name: 'R3 flour ' + token, unit: 'KG', price: '45.00' };
  const cups = { code: 'UAT-CUPS-' + token, name: 'R3 cups ' + token, unit: 'EA', price: '12.00' };
  const links = [];
  for (const [tag, catalog] of [['a', [flour, cups]], ['b', [{ ...cups, price: '13.50' }]]] as const) {
    const session = await supplierLogin(tag);
    const page = await browser.newPage({ serviceWorkers: 'block' });
    try {
      await openAs(page, 'supplier', session);
      const openItems = () => new CompanyShell(page).go('Items & Prices', 'الأصناف والأسعار');
      await openItems();
      for (const product of catalog) links.push({ supplier: tag, actorId: session.user.id, ...await addSupplierItem(page, product) });
      await page.reload();
      await openItems();
      for (const product of catalog) {
        const row = page.getByRole('row').filter({ hasText: product.code });
        await expect(row).toHaveCount(1);
        await expect(row).toContainText(product.price);
      }
      if (tag === 'b') await expect(page.getByText(flour.code, { exact: true })).toHaveCount(0);
    } finally {
      await page.close();
      await logoutAdmin(session);
    }
  }

  const externalName = 'Synthetic External ' + token;
  const supplierC = await withActor('accountant', async accountant => {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    try {
      await openAs(page, 'accountant', accountant, 'ASABPrototype');
      await new CompanyShell(page).go('Purchases', 'المشتريات');
      await page.getByRole('button', { name: /Suppliers$/ }).click();
      await expect(page.getByText('Synthetic Supplier A', { exact: true }).filter({ visible: true })).toBeVisible();
      await expect(page.getByText('Synthetic Supplier B', { exact: true }).filter({ visible: true })).toBeVisible();
      await page.getByRole('button', { name: 'Add Supplier', exact: true }).click();
      const form = page.getByRole('heading', { name: 'Add New Supplier' }).locator('../..');
      await form.locator('label').filter({ hasText: 'Supplier Name' }).locator('../input').fill(externalName);
      await form.locator('label').filter({ hasText: /^Email$/ }).locator('../input').fill(token + '@fixture.invalid');
      await form.getByRole('checkbox', { name: 'External Supplier (no portal login)' }).check();
      const [created] = await Promise.all([
        page.waitForResponse(r => new URL(r.url()).pathname === '/api/v1/company/me/suppliers' && r.request().method() === 'POST'),
        form.getByRole('button', { name: 'Add Supplier', exact: true }).click(),
      ]);
      expect(created.status()).toBe(201);
      const supplier = await created.json();
      expect(supplier).toMatchObject({ name: externalName, isExternal: true });
      await expect(page.getByText(externalName, { exact: true }).filter({ visible: true })).toBeVisible();
      return { ...supplier, actorId: accountant.user.id };
    } finally {
      await page.close();
    }
  });

  // The procurement item form has no supplier or SKU control.
  const procurement = expectLogin('fixture procurement', await loginAdmin(api,
    env.namespace + '.procurement@fixture.invalid', password));
  try {
    const link = await procurement.api.post('company/me/procurement/items', {
      name: flour.name, code: flour.code, unit: flour.unit, supplierId: supplierC.id, lastPriceHalalas: 4800,
    }, true);
    expect(link.status).toBe(201);
    expect(link.body).toMatchObject({ supplierId: supplierC.id, lastPriceHalalas: 4800 });
    links.push({ supplier: 'c-via-api', actorId: procurement.user.id, id: link.body.id, code: flour.code, priceHalalas: 4800, supplierId: supplierC.id });
  } finally {
    await logoutAdmin(procurement);
  }

  const fixture = JSON.parse(readFileSync(process.env.ASSAB_E2E_FIXTURE_MANIFEST!, 'utf8'));
  expect(fixture.purchasingBranchBId).not.toBe(fixture.branchId);
  const branches = [];
  for (const [key, branchId] of [['branch-manager', fixture.branchId], ['purchasing-branch-b', fixture.purchasingBranchBId]]) {
    const manager = expectLogin('fixture branch manager', await loginMobile(api, 'branch-manager',
      env.namespace + '.' + key + '@fixture.invalid', password));
    try {
      const catalogue = await branchCatalogue(manager.api, token);
      const stock = await manager.api.get('purchase/orders/branch-items', { search: token });
      expect(stock.status).toBe(200);
      expect(stock.body.data).toHaveLength(2);
      const offers = [];
      for (const [product, quantity, expected] of [[flour, 2, [[45, 90], [48, 96]]], [cups, 3, [[12, 36], [13.5, 40.5]]]] as const) {
        const itemId = linkedMobileItem(catalogue, product);
        const response = await manager.api.get('purchase/orders/direct-supplier-items', { item_id: itemId, quantity });
        expect(response.status).toBe(200);
        const rows = response.body.data;
        expect(rows.map((row: { item_id: string }) => row.item_id)).toEqual(expected.map(() => itemId));
        expect(rows.map((row: { item_price: number; total_amount: number }) => [row.item_price, row.total_amount])).toEqual(expected);
        const expectedSupplierNames = product === flour ? ['Synthetic Supplier A', externalName] :
          ['Synthetic Supplier A', 'Synthetic Supplier B'];
        const supplierIds = rows.map((row: { supplier_id: string; supplier: { id: string; name: string } }, index: number) => {
          expect(row.supplier).toMatchObject({ id: row.supplier_id, name: expectedSupplierNames[index] });
          return row.supplier_id;
        });
        expect(new Set(supplierIds).size).toBe(2);
        const branchItem = stock.body.data.find((row: { item_id: string }) => row.item_id === itemId);
        expect(branchItem).toMatchObject({ item_code: product.code, item_quantity: 0 });
        offers.push({
          itemId, code: product.code, quantity, pricesAndTotalsSar: expected, supplierIds,
          stockQuantity: branchItem.item_quantity, cataloguePriceSar: branchItem.item_price,
        });
      }
      branches.push({ branchId, actorId: manager.user.id, offers });
    } finally {
      await logoutMobile(manager, 'branch-manager');
    }
  }
  expect(branches[0]?.offers).toEqual(branches[1]?.offers);
  await info.attach('workflow-evidence', {
    contentType: 'application/json',
    body: JSON.stringify({ scenarioId: 'SETUP-00', scope: 'supplier A/B portal, C accountant browser creation and HTTP item link, branch A/B HTTP readback', supplierC: { id: supplierC.id, actorId: supplierC.actorId }, links, branches, outstanding: ['Supplier C item-link UI control', 'Native selection and stock evidence'] }),
  });
});

test('PUR-E2E-20 — supplier orders empty state, network recovery and bilingual responsive view', async ({ page }, info) => {
  const session = await supplierLogin('a');
  try {
    await openAs(page, 'supplier', session);
    const route = '**/api/v1/asab/supplier/orders?*';
    await page.route(route, r => r.abort('internetdisconnected'));
    await new CompanyShell(page).go('New Orders', 'الطلبات الجديدة');
    const alert = page.getByRole('alert').filter({ hasText: 'Could not load data' });
    await expect(alert).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('No new orders', { exact: true })).toHaveCount(0);
    await page.unroute(route);
    const recovered = page.waitForResponse(r =>
      new URL(r.url()).pathname === '/api/v1/asab/supplier/orders' && r.request().method() === 'GET' && r.ok());
    await alert.getByRole('button', { name: 'Retry' }).click();
    expect((await (await recovered).json()).data).toEqual([]);
    for (const width of [1440, 768, 390]) {
      await page.setViewportSize({ width, height: 850 });
      await expect(page.getByText('No new orders', { exact: true })).toBeVisible();
      const pager = page.getByRole('navigation', { name: 'Order pages' });
      await expect(pager).toContainText('Total orders 0');
      await expect(pager).toHaveCSS('direction', 'ltr');
    }
    await page.setViewportSize({ width: 1440, height: 850 });
    await page.getByTitle('التبديل للعربية').filter({ visible: true }).first().click();
    for (const width of [1440, 768, 390]) {
      await page.setViewportSize({ width, height: 850 });
      await expect(page.getByText('لا توجد طلبات جديدة', { exact: true })).toBeVisible();
      const pager = page.getByRole('navigation', { name: 'صفحات الطلبات' });
      await expect(pager).toContainText(/إجمالي الطلبات\s+[0٠]/);
      await expect(pager).toHaveCSS('direction', 'rtl');
    }
    await info.attach('workflow-evidence', {
      contentType: 'application/json',
      body: JSON.stringify({ scenarioId: 'PUR-E2E-20', layer: 'browser-real-api', widths: [390, 768, 1440], records: 0, outcome: 'error and recovery verified on read', languages: ['en', 'ar'] }),
    });
  } finally {
    await logoutAdmin(session);
  }
});

type ReceiptVariant = {
  path: 'D' | 'P';
  scenarioId: string;
  checkWorkbook: boolean;
  outcome?: string;
  closeout?: 'shortage' | 'correction' | 'credit' | 'inventory';
  aggregateVat?: boolean;
  mixedReceipts?: boolean;
  splitReceipt?: boolean;
  lateCost?: boolean;
  combinedExcess?: boolean;
  boundary?: { ordered: string; invoiced: string; limit: number; variance: number; vat: number; total: number };
};

const receiptVariants: ReceiptVariant[] = [
  { path: 'D', scenarioId: 'PUR-E2E-09-SHORTAGE', checkWorkbook: false, closeout: 'shortage',
    outcome: 'accept the shortage and approve only the three received units' },
  { path: 'D', scenarioId: 'PUR-E2E-12-D-CORRECTION', checkWorkbook: false, closeout: 'correction',
    outcome: 'reject the price and resubmit the corrected invoice without another stock posting' },
  { path: 'D', scenarioId: 'PUR-E2E-16-CREDIT', checkWorkbook: false, closeout: 'credit',
    outcome: 'review a credit note and deduct one unit on physical handover' },
  { path: 'D', scenarioId: 'PUR-E2E-12-D', checkWorkbook: false },
  { path: 'P', scenarioId: 'PUR-E2E-12-P', checkWorkbook: false },
  { path: 'D', scenarioId: 'PUR-E2E-18-MIXED', checkWorkbook: false, mixedReceipts: true,
    outcome: 'reconcile two approved receipt prices in the board, ERP and XLSX' },
  { path: 'D', scenarioId: 'PUR-E2E-18', checkWorkbook: true, outcome: 'reconcile a final-approved invoice with the live workbook' },
  { path: 'D', scenarioId: 'PUR-E2E-12-D-DEC02-LATE-COST', checkWorkbook: false, lateCost: true,
    outcome: 'close the approved inventory cost period before a late invoice' },
  { path: 'D', scenarioId: 'INV-POST-APPROVAL-RECOUNT', checkWorkbook: false, closeout: 'inventory',
    outcome: 'authorize a daily inventory recount and post its signed correction' },
  { path: 'D', scenarioId: 'PUR-E2E-19-SPLIT-REPLAY', checkWorkbook: false, splitReceipt: true,
    outcome: 'receive two batches and replay the first without another stock posting' },
  { path: 'P', scenarioId: 'PUR-E2E-12-P-DEC03-AGGREGATE', checkWorkbook: false, aggregateVat: true },
  { path: 'D', scenarioId: 'PUR-E2E-12-D-COMBINED-EXCESS', checkWorkbook: false, combinedExcess: true,
    outcome: 'release reserved excess only after combined price and quantity approval',
    boundary: { ordered: '100.00', invoiced: '101.00', limit: 5000, variance: 5040, vat: 15756, total: 120796 } },
  { path: 'D', scenarioId: 'PUR-E2E-12-D-ABOVE-PERCENT', checkWorkbook: false,
    boundary: { ordered: '45.00', invoiced: '47.26', limit: 225, variance: 226, vat: 709, total: 5435 } },
  { path: 'D', scenarioId: 'PUR-E2E-12-D-AT-CAP', checkWorkbook: false,
    boundary: { ordered: '3000.00', invoiced: '3100.00', limit: 10000, variance: 10000, vat: 46500, total: 356500 } },
  { path: 'D', scenarioId: 'PUR-E2E-12-D-ABOVE-CAP', checkWorkbook: false,
    boundary: { ordered: '3000.00', invoiced: '3100.01', limit: 10000, variance: 10001, vat: 46500, total: 356501 } },
];

for (const { path, scenarioId, outcome = 'live order, physical receipt, price decision and ERP eligibility',
  checkWorkbook, closeout, boundary, aggregateVat, mixedReceipts, splitReceipt, lateCost, combinedExcess } of receiptVariants) {
  test(scenarioId + ' — ' + outcome, async ({ page, browser }, info) => {
    const { api, password } = isolatedOrigins();
    // Earlier company-settings coverage deliberately changes this fixture's policy.
    // Set the documented DEC-01 baseline before exercising the exact 5% route.
    await withActor('company-admin', async admin => {
      const tolerance = { percentageBasisPoints: 500, capHalalas: 10000 };
      const saved = await admin.api.call('PUT', 'company/me/settings', { data: { purchaseTolerance: tolerance } });
      expect(saved.status).toBe(200);
      expect(saved.body.purchaseTolerance).toMatchObject(tolerance);
    });
    const suffix = randomUUID().slice(0, 8);
    const product = { code: 'UAT-12D-' + suffix, name: 'R3 direct ' + suffix, unit: 'KG', price: splitReceipt ? '12.00' : aggregateVat ? '0.07' : boundary?.ordered ?? '45.00' };
    const supplier = await supplierLogin('a');
    const manager = expectLogin('fixture manager', await loginMobile(api, 'branch-manager',
      env.namespace + '.branch-manager@fixture.invalid', password));
    const escalated = boundary !== undefined && boundary.variance > boundary.limit;
    const owner = escalated || closeout === 'credit' ? expectLogin('fixture brand owner', await loginAdmin(api,
      env.namespace + '.purchasing-owner@fixture.invalid', password)) : undefined;
    if (owner) {
      expect(owner.user.companyId).toBe(env.companyId);
      expect(owner.user.roles.map(role => role.key)).toContain('brand-owner');
    }
    const accountant = expectLogin('fixture accountant', await loginAdmin(api,
      env.namespace + '.accountant@fixture.invalid', password));
    const head = expectLogin('fixture head', await loginAdmin(api,
      env.namespace + '.head-accountant@fixture.invalid', password));
    const buyer = path === 'P' ? expectLogin('fixture procurement', await loginAdmin(api,
      env.namespace + '.procurement@fixture.invalid', password)) : undefined;
    const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh', dateStyle: 'short' });
    const today = dayFormat.format(new Date());
    const eta = dayFormat.format(new Date(Date.now() + 2 * 86400_000));
    const buyerPath = 'company/me/procurement/purchase-orders';
    try {
      await openAs(page, 'supplier', supplier);
      await new CompanyShell(page).go('Items & Prices', 'الأصناف والأسعار');
      const catalogLink = await addSupplierItem(page, product);
      const products = [product];
      if (aggregateVat) {
        for (const part of ['2', '3']) {
          const extra = { ...product, code: product.code + '-' + part, name: product.name + ' line ' + part };
          await addSupplierItem(page, extra);
          products.push(extra);
        }
      }

      const catalogue = await branchCatalogue(manager.api, suffix);
      const itemId = linkedMobileItem(catalogue, product);
      const offer = await manager.api.get('purchase/orders/direct-supplier-items', { item_id: itemId, quantity: 1 });
      expect(offer.status).toBe(200);
      expect(offer.body.data).toHaveLength(1);
      const offerRow = offer.body.data[0];
      expect(offerRow).toMatchObject({ item_id: itemId, item_price: Number(product.price), total_amount: Number(product.price) });
      const stockQuantity = async () => {
        const result = await manager.api.get('purchase/orders/branch-items', { search: suffix });
        expect(result.status).toBe(200);
        const row = result.body.data.find((entry: { item_id: string }) => entry.item_id === itemId);
        expect(row?.item_quantity).toEqual(expect.any(Number));
        return row.item_quantity;
      };
      const beforeStock = await stockQuantity();
      expect(beforeStock).toBe(0);
      const lines = products.map(entry => ({ item_id: linkedMobileItem(catalogue, entry), quantity: closeout || mixedReceipts ? 4 : splitReceipt || combinedExcess ? 10 : 1 }));
      const source = path === 'P' ? { purchase_officer: [{ items: lines }] } : {
        direct_supplier: [{ supplier_id: offerRow.supplier_id, quality_level: 'standard', notification_channels: ['email'], items: lines }],
      };
      const created = await manager.api.post('purchase/orders', { is_draft: false, ...source }, true);
      expect(created.status, created.code).toBe(201);
      expect(created.body.data).toHaveLength(1);
      const order = created.body.data[0];
      let groupId: string | null = null;
      if (buyer) {
        const reviewed = await buyer.api.post(buyerPath + '/' + order.id + '/approve', {}, true);
        expect(reviewed.status, reviewed.code).toBe(200);
        const sent = await buyer.api.post(buyerPath + '/grouped/send', {
          supplierId: offerRow.supplier_id, orderIds: [order.id], expectedDeliveryDate: eta,
        }, true);
        expect(sent.status, sent.code).toBe(201);
        groupId = sent.body.groupId;
        expect(groupId).toBeTruthy();
        expect(sent.body.ordersCount).toBe(1);
      }
      const pending = await supplier.api.get('asab/supplier/orders', { status: 'pending' });
      expect(pending.status).toBe(200);
      expect(pending.body.data.map((row: { id: string }) => row.id)).toContain(order.id);
      const scopeCheck = scenarioId === 'PUR-E2E-12-D-ABOVE-PERCENT';
      let otherSupplierActorId: string | undefined;
      if (scopeCheck) {
        const other = await supplierLogin('b');
        try {
          const visible = await other.api.get('asab/supplier/orders', { status: 'pending' });
          expect(visible.status).toBe(200);
          expect(visible.body.data.map((row: { id: string }) => row.id)).not.toContain(order.id);
          const hiddenOrder = pending.body.data.find((row: { id: string }) => row.id === order.id);
          expect(hiddenOrder?.publicId).toBeTruthy();
          const outsiderPage = await browser.newPage({ serviceWorkers: 'block' });
          try {
            await openAs(outsiderPage, 'supplier', other);
            const [list] = await Promise.all([
              outsiderPage.waitForResponse(r => {
                const url = new URL(r.url());
                return url.pathname === '/api/v1/asab/supplier/orders' && url.searchParams.get('status') === 'pending';
              }),
              new CompanyShell(outsiderPage).go('New Orders', 'الطلبات الجديدة'),
            ]);
            expect(list.status()).toBe(200);
            expect(JSON.stringify(await list.json())).not.toContain(hiddenOrder.publicId);
            await expect(outsiderPage.getByText(hiddenOrder.publicId, { exact: false })).toHaveCount(0);
          } finally {
            await outsiderPage.close();
          }
          otherSupplierActorId = other.user.id;
        } finally {
          await logoutAdmin(other);
        }
      }
      const supplierOrder = 'asab/supplier/orders/' + order.id;
      if (boundary) {
        const pendingOrder = pending.body.data.find((row: { id: string }) => row.id === order.id);
        await new CompanyShell(page).go('New Orders', 'الطلبات الجديدة');
        const orderTotalHalalas = Math.round(Number(product.price) * lines[0]!.quantity * 115);
        expect(pendingOrder.total).toBe(orderTotalHalalas);
        const title = page.getByRole('heading', { name: `${pendingOrder.from} · ${pendingOrder.publicId}`, exact: true });
        const card = title.locator('../..');
        for (const width of [1440, 768, 390]) {
          await page.setViewportSize({ width, height: 850 });
          await expect(title).toBeVisible();
          await expect(card.getByText(pendingOrder.itemsText, { exact: true })).toContainText(product.name);
          await expect(card.getByRole('button', { name: 'Accept Order' })).toBeVisible();
          const totalEn = (orderTotalHalalas / 100).toLocaleString('en-US', { minimumFractionDigits: 2 });
          await expect(card.getByText(totalEn + ' SAR', { exact: true })).toBeVisible();
        }
        await page.setViewportSize({ width: 1440, height: 850 });
        await page.getByTitle('التبديل للعربية').filter({ visible: true }).first().click();
        for (const width of [1440, 768, 390]) {
          await page.setViewportSize({ width, height: 850 });
          await expect(title).toBeVisible();
          await expect(card.getByText(pendingOrder.itemsText, { exact: true })).toContainText(product.name);
          await expect(card.getByRole('button', { name: 'قبول الطلب' })).toBeVisible();
          const totalAr = (orderTotalHalalas / 100).toLocaleString('ar-SA-u-nu-arab', { minimumFractionDigits: 2 });
          await expect(card.getByText(totalAr + ' ر.س', { exact: true })).toBeVisible();
        }
        const accepted = page.waitForResponse(response =>
          new URL(response.url()).pathname === '/api/v1/' + supplierOrder + '/accept' && response.request().method() === 'POST');
        await card.getByRole('button', { name: 'قبول الطلب' }).click();
        expect((await accepted).status()).toBe(200);
        await expect(title).toHaveCount(0);
      }
      for (const action of boundary ? ['prepare', 'dispatch', 'mark-delivered'] : ['accept', 'prepare', 'dispatch', 'mark-delivered']) {
        const reply = await supplier.api.post(supplierOrder + '/' + action, {}, true);
        expect(reply.status, action + ': ' + (reply.code ?? '')).toBe(200);
      }

      expect(await stockQuantity()).toBe(beforeStock);
      const orderSummary = await manager.api.get('purchase/orders/' + order.id + '/summary');
      expect(orderSummary.status).toBe(200);
      const line = orderSummary.body.data.items.find((row: { item_name: string }) => row.item_name === product.name);
      expect(line?.id).toBeTruthy();
      const ordered = products.map(entry => {
        const match = orderSummary.body.data.items.find((row: { item_name: string }) => row.item_name === entry.name);
        expect(match?.id).toBeTruthy();
        return match;
      });
      if (mixedReceipts) {
        const evidence = await reconcileMixedReceipts({ manager, accountant, head, orderId: order.id, lineId: line.id,
          itemName: product.name, date: today, reference: 'MIXED-' + suffix, readStock: stockQuantity, browser, info });
        await info.attach('workflow-evidence', { contentType: 'application/json', body: JSON.stringify({
          scenarioId, orderId: order.id, itemId, branchId: env.branchId, tenantId: env.companyId,
          actors: { manager: manager.user.id, accountant: accountant.user.id, head: head.user.id }, ...evidence,
        }) });
        return;
      }
      if (splitReceipt) {
        const receiving = 'purchase/receiving/orders/' + order.id + '/start';
        const batch = (quantity: number) => ({
          items: [{ item_id: line.id, quantity_received: quantity, quality: 'normal' }],
          document_type: 'delivery_note',
        });
        const month = today.slice(0, 7);
        expect(purchaseCosts(itemId, month)).toEqual({ movements: [], monthly: null });
        const firstKey = randomUUID();
        const first = await manager.api.post(receiving, batch(4), firstKey);
        expect(first.status, first.code).toBe(201);
        expect(first.body.data.financial_summary.received_amount).toBe(48);
        expect(await stockQuantity()).toBe(4);
        const partial = await manager.api.get('purchase/receiving/' + first.body.data.id);
        expect(partial.status).toBe(200);
        expect(partial.body.data.items).toContainEqual(expect.objectContaining({ quantity_received: 4 }));
        expect(partial.body.data.purchase_order).toMatchObject({ id: order.id, status: 'delivered' });

        const replay = await manager.api.post(receiving, batch(4), firstKey);
        expect(replay.status, replay.code).toBe(201);
        expect(replay.body.data.id).toBe(first.body.data.id);
        expect(await stockQuantity()).toBe(4);
        const firstPosting = purchaseCosts(itemId, month);
        expect(firstPosting.movements).toHaveLength(1);
        expect(firstPosting.movements[0]).toMatchObject({ source_id: first.body.data.id, qty_delta: 4, total_cost_halalas: 4800 });
        expect(firstPosting.monthly).toMatchObject({ purchases_qty: 4, purchases_value_halalas: 4800 });

        const second = await manager.api.post(receiving, batch(6), true);
        expect(second.status, second.code).toBe(201);
        expect(second.body.data.id).not.toBe(first.body.data.id);
        expect(second.body.data.financial_summary.received_amount).toBe(72);
        expect(await stockQuantity()).toBe(10);
        const completed = await manager.api.get('purchase/receiving/' + second.body.data.id);
        expect(completed.status).toBe(200);
        expect(completed.body.data.items).toContainEqual(expect.objectContaining({ quantity_received: 6 }));
        expect(completed.body.data.purchase_order).toMatchObject({ id: order.id, status: 'closed' });
        const finalCosts = purchaseCosts(itemId, month);
        expect(finalCosts.movements).toHaveLength(2);
        expect(finalCosts.movements).toEqual([
          firstPosting.movements[0],
          expect.objectContaining({ source_id: second.body.data.id, movement_type: 'purchase_in',
            qty_delta: 6, unit_cost_halalas: 1200, total_cost_halalas: 7200 }),
        ]);
        expect(finalCosts.monthly).toMatchObject({ opening_qty: 0, opening_value_halalas: 0,
          purchases_qty: 10, purchases_value_halalas: 12000, unit_cost_halalas: 1200 });
        await info.attach('workflow-evidence', {
          contentType: 'application/json',
          body: JSON.stringify({ scenarioId, layer: 'browser-catalog-and-laravel-http', tenantId: env.companyId,
            branchId: env.branchId, actorId: manager.user.id, role: 'branch-manager', orderId: order.id, itemId,
            receiptIds: [first.body.data.id, second.body.data.id], replayReceiptId: replay.body.data.id,
            stock: [0, 4, 4, 10], receiptsValueHalalas: [4800, 7200], movements: finalCosts.movements, monthlyCost: finalCosts.monthly }),
        });
        return;
      }
      if (closeout) {
        const quantity = closeout === 'shortage' ? 3 : 4;
        const receiving = 'purchase/receiving/orders/' + order.id + '/start';
        const reference = 'R3-CLOSE-' + suffix;
        const invoiceData = (price: string, invoiceNumber: string) => ({
          invoice_number: invoiceNumber, invoice_date: today, tax_rate: 0,
          invoice_lines: [{ purchase_order_item_id: line.id, unit_price: price }],
        });
        const request = {
          items: [{ item_id: line.id, quantity_received: quantity, quality: 'normal' }],
          ...(closeout === 'correction' ? { document_type: 'delivery_note' } : {
            document_type: 'invoice', invoice_data: invoiceData('45.00', reference),
            ...(closeout === 'shortage' && { variance: { action: 'accept' } }),
          }),
        };
        const receiptKey = randomUUID();
        const received = await manager.api.post(receiving, request, receiptKey);
        expect(received.status, received.code).toBe(201);
        const receiptId = received.body.data.id;
        const replayed = await manager.api.post(receiving, request, receiptKey);
        expect(replayed.status, replayed.code).toBe(201);
        expect(replayed.body.data.id).toBe(receiptId);
        expect(await stockQuantity()).toBe(quantity);
        const receiptPath = 'purchase/receiving/' + receiptId;
        const cost = () => purchaseCosts(itemId, today.slice(0, 7));
        const baseline = cost();
        expect(baseline.movements).toEqual([expect.objectContaining({
          source_id: receiptId, movement_type: 'purchase_in', qty_delta: quantity, total_cost_halalas: quantity * 4500,
        })]);

        if (closeout === 'inventory') {
          const recount = await correctDailyCount(manager, accountant, head, today, itemId, reference);
          const current = cost().movements.filter((row: { movement_type: string }) => row.movement_type === 'stocktake_correction');
          // This movement stores magnitude in total_cost_halalas and direction in qty_delta.
          expect(current).toEqual([expect.objectContaining({
            source_id: recount.countId, qty_delta: -1, unit_cost_halalas: 4500, total_cost_halalas: 4500,
          })]);
          expect(await stockQuantity()).toBe(3);
          await info.attach('workflow-evidence', { contentType: 'application/json', body: JSON.stringify({
            scenarioId, layer: 'browser-catalog-and-laravel-http', tenantId: env.companyId,
            branchId: env.branchId, itemId, receiptId, ...recount, stockMovementId: current[0].id,
          }) });
          return;
        }

        let rejectionTimelineId: string | undefined;
        if (closeout === 'correction') {
          const original = await manager.api.post(receiptPath + '/invoice', invoiceData('47.25', reference), true);
          expect(original.status, original.code).toBe(201);
          expect(Number(original.body.data.amount_before_tax)).toBe(189);
          const decision = receiptPath + '/decisions/price';
          const review = await manager.api.get(decision);
          expect(review.status, review.code).toBe(200);
          const reason = 'Synthetic invoice rejected for a unit price mismatch';
          const rejected = await manager.api.post(decision + '/reject', {
            context_hash: review.body.context_hash, receipt_item_ids: [received.body.data.items[0].id], reason,
          }, true);
          expect(rejected.status, rejected.code).toBe(200);
          const held = await manager.api.get(receiptPath);
          expect(held.status).toBe(200);
          expect(held.body.data.cost_adjustment_status).toBe('awaiting_corrected_document');
          const corrected = await manager.api.call('POST', receiptPath + '/invoice', { idempotency: true, multipart: {
            invoice_number: reference + '-C', invoice_date: today, tax_rate: 0,
            'invoice_lines[0][purchase_order_item_id]': line.id, 'invoice_lines[0][unit_price]': '45.00',
            file: pngProof,
          } });
          expect(corrected.status, corrected.code).toBe(201);
          expect(Number(corrected.body.data.amount_before_tax)).toBe(180);
          const current = await manager.api.get(receiptPath);
          expect(current.status).toBe(200);
          expect(current.body.data.cost_adjustment_meta?.awaiting_corrected_document).not.toBe(true);
          const event = current.body.data.timelines.find((entry: { event_type: string }) => entry.event_type === 'approval_denied');
          expect(event?.id).toBeTruthy();
          expect(held.body.data.cost_adjustment_meta.price_rejection_reason).toBe(reason);
          rejectionTimelineId = event.id;
        }
        const current = await manager.api.get(receiptPath);
        expect(current.status).toBe(200);
        expect(Number(current.body.data.invoice.amount_before_tax)).toBe(quantity * 45);
        expect(Number(current.body.data.invoice.final_amount)).toBe(quantity * 45);
        const financial = await purchaseFinance(accountant.api, head.api, order.id, quantity * 4500, closeout === 'correction');
        let attachmentId: string | undefined;
        let scopeEvidence;
        if (closeout === 'correction') {
          const path = 'operations/' + financial.operationId;
          const detail = await accountant.api.get(path);
          expect(detail.status).toBe(200);
          expect(detail.body).toMatchObject({ id: financial.operationId, status: 'final-approved' });
          const attachments = await accountant.api.get(path + '/attachments');
          expect(attachments.status).toBe(200);
          const attachment = attachments.body.data.find((file: { filename: string }) => file.filename === pngProof.name);
          expect(attachment?.id).toBeTruthy();
          const url = new URL(attachment.downloadUrl, api);
          expect(url.origin).toBe(api);
          const downloaded = await fetch(url, {
            headers: { Authorization: 'Bearer ' + accountant.accessToken },
            redirect: 'error', signal: AbortSignal.timeout(30_000),
          });
          expect(downloaded.status).toBe(200);
          expect(Buffer.from(await downloaded.arrayBuffer())).toEqual(pngProof.buffer);
          attachmentId = attachment.id;
          await verifySupplierDetailScope(order.id, product.name);
          const other = await supplierLogin('b');
          try {
            const orderHistory = await verifyOrderHistoryScope(manager.api, order.id, product.name);
            scopeEvidence = {
              scenarioIds: ['PUR-E2E-17-S', 'PUR-E2E-17-T'],
              orderHistory,
              ...await verifyPurchaseEvidenceScope(financial.operationId, url,
                [financial.operationId, attachment.id, pngProof.name, reference + '-C'], other),
            };
          } finally {
            await logoutAdmin(other);
          }
          const reviewPage = await browser.newPage({ serviceWorkers: 'block' });
          try {
            await openAs(reviewPage, 'accountant', accountant, 'ASABPrototype');
            await new CompanyShell(reviewPage).go('Purchases', 'المشتريات');
            await reviewPage.getByText(reference + '-C', { exact: true }).click();
            await reviewPage.getByRole('button', { name: /^Attachments/ }).first().click();
            const viewer = reviewPage.getByRole('dialog');
            await expect(viewer.getByRole('heading')).toContainText(reference + '-C');
            await expect(viewer.getByText(pngProof.name, { exact: true })).toBeVisible();
          } finally {
            await reviewPage.close();
          }
          scopeEvidence = { ...scopeEvidence, ...await verifyPurchaseBrowserAndExpiry(browser, reference + '-C', url, pngProof.name) };
        }
        expect(await stockQuantity()).toBe(quantity);
        expect(cost()).toEqual(baseline);

        const credits = [];
        if (closeout === 'credit') {
          for (const terms of [{ credit: 4501, variance: 1 }, { credit: 5400, variance: 901, owner }]) {
            const credit = await physicalCredit(manager.api, accountant, head, order.id, line.id, stockQuantity, terms);
            credits.push(credit);
            expect(cost().movements.filter((row: { source_id: string }) => row.source_id === credit.returnId))
              .toEqual([expect.objectContaining({ qty_delta: -1, total_cost_halalas: -4500 })]);
          }
          expect(await stockQuantity()).toBe(2);
        }
        await info.attach('workflow-evidence', { contentType: 'application/json', body: JSON.stringify({
          scenarioId, layer: 'browser-catalog-and-laravel-http', tenantId: env.companyId, branchId: env.branchId,
          orderId: order.id, receiptId, receivedQuantity: quantity, paidHalalas: quantity * 4500, rejectionTimelineId, attachmentId, scopeEvidence,
          ...financial, credits, actors: { manager: manager.user.id, accountant: accountant.user.id, head: head.user.id },
        }) });
        return;
      }
      const receipt = await manager.api.post('purchase/receiving/orders/' + order.id + '/start', {
        items: ordered.map(row => ({ item_id: row.id, quantity_received: combinedExcess ? 10.4 : 1, quality: 'normal' })),
        document_type: 'delivery_note',
      }, true);
      expect(receipt.status, receipt.code).toBe(201);
      const receiptId = receipt.body.data.id;
      const receiptPath = 'purchase/receiving/' + receiptId;
      const invoiceNumber = 'R3-' + path + '-' + suffix;
      const month = today.slice(0, 7);
      let closedPeriod: { countId: string; operationId: string; costs: ReturnType<typeof purchaseCosts> } | undefined;
      if (lateCost) {
        const monthlyCostPath = 'accountant/inventory/monthly-costs/approve';
        const costInput = { branchId: env.branchId, itemId, yearMonth: month };
        expect(await stockQuantity()).toBe(1);
        const provisional = purchaseCosts(itemId, month);
        expect(provisional.monthly).toMatchObject({ status: 'PROVISIONAL', purchases_qty: 1,
          purchases_value_halalas: 4500, unit_cost_halalas: 4500 });
        const earlyClose = await head.api.post(monthlyCostPath, costInput, true);
        expect(earlyClose.status).toBe(409);
        expect(earlyClose.code).toBe('APPROVED_INVENTORY_COUNT_REQUIRED');
        const localTime = new Intl.DateTimeFormat('sv-SE', {
          timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
        }).format(new Date());
        const count = await manager.api.post('inventory/daily-quick/sessions', {
          assigned_to_type: 'personal', inventory_date: today, start_time: localTime,
          notes: 'Isolated pre-close count ' + suffix, items: [{ item_id: itemId, quantity: 1 }],
        }, true);
        expect([200, 201], count.code).toContain(count.status);
        const countId = count.body.data.id;
        const counts = await accountant.api.get('operations', { moduleKey: 'inventory', pageSize: 100 });
        expect(counts.status).toBe(200);
        const countOp = counts.body.data.find((row: { sourceId?: string }) => row.sourceId === countId);
        expect(countOp?.id).toBeTruthy();
        const approved = await accountant.api.post('operations/' + countOp.id + '/approve', {}, true);
        expect(approved.status, approved.code).toBe(200);
        const finalized = await head.api.post('operations/' + countOp.id + '/final-approve', {}, true);
        expect(finalized.status, finalized.code).toBe(200);
        expect(finalized.body.status).toBe('final-approved');
        const forbidden = await accountant.api.post(monthlyCostPath, costInput, true);
        expect(forbidden.status).toBe(403);
        const closed = await head.api.post(monthlyCostPath, costInput, true);
        expect(closed.status, closed.code).toBe(200);
        expect(Number(closed.body.purchases_qty)).toBe(1);
        expect(closed.body).toMatchObject({ status: 'APPROVED',
          purchases_value_halalas: 4500, unit_cost_halalas: 4500 });
        const costs = purchaseCosts(itemId, month);
        expect(costs.monthly).toMatchObject({ id: closed.body.id, status: 'APPROVED', purchases_value_halalas: 4500 });
        closedPeriod = { countId, operationId: countOp.id, costs };
      }
      const excessUrl = receiptPath + '/decisions/excess';
      const excessLine = receipt.body.data.items[0];
      const totalStockBeforeDecision = combinedExcess ? await stockQuantity() : undefined;
      const priorExcess = combinedExcess ? await manager.api.get(excessUrl) : undefined;
      if (combinedExcess) {
        expect(priorExcess?.status).toBe(200);
        expect(priorExcess?.body.lines[excessLine.id].variance_halalas).toBe(4000);
        expect(excessLine).toMatchObject({ quantity_received: 10.4, quantity_available_posted: 10,
          quantity_excess_reserved: 0.4 });
        expect(totalStockBeforeDecision).toBe(10);
      }
      // 47.25 SAR at 15% VAT yields 7.09 SAR. The 2.25 SAR uplift is exactly 5%.
      const invoice = await manager.api.post(receiptPath + '/invoice', {
        invoice_number: invoiceNumber, invoice_date: today, tax_rate: 15,
        invoice_lines: ordered.map(row => ({ purchase_order_item_id: row.id, unit_price: aggregateVat ? '0.08' : boundary?.invoiced ?? '47.25' })),
      }, true);
      expect(invoice.status, invoice.code).toBe(201);
      // Three 0.08 SAR taxable lines sum to 0.24 SAR. Rounding VAT once
      // produces four halalas; line-by-line rounding would produce three.
      const vat = aggregateVat ? 4 : boundary?.vat ?? 709;
      const total = aggregateVat ? 28 : boundary?.total ?? 5434;
      if (aggregateVat) expect(Number(invoice.body.data.amount_before_tax)).toBe(0.24);
      expect(Number(invoice.body.data.tax_amount)).toBe(vat / 100);
      expect(Number(invoice.body.data.total_amount)).toBe(total / 100);
      if (combinedExcess) {
        const revised = await manager.api.get(excessUrl);
        expect(revised.status, revised.code).toBe(200);
        expect(revised.body.lines[excessLine.id].variance_halalas).toBe(5040);
        const approveExcess = { context_hash: revised.body.context_hash,
          receipt_item_ids: [excessLine.id], reason: 'Approved synthetic combined excess' };
        const stale = await manager.api.post(excessUrl + '/approve', {
          ...approveExcess, context_hash: priorExcess!.body.context_hash,
        }, true);
        expect(stale.status).toBe(409);
        expect(stale.code).toBe('STALE_EXCESS_REVIEW');
        expect((await manager.api.post(excessUrl + '/approve', approveExcess, true)).status).toBe(403);
        expect(await stockQuantity()).toBe(10);
        const reserved = await manager.api.get(receiptPath);
        expect(reserved.status).toBe(200);
        expect(reserved.body.data.items[0].quantity_excess_reserved).toBe(0.4);
        const decisionKey = randomUUID();
        const decision = await owner!.api.post(excessUrl + '/approve', approveExcess, decisionKey);
        expect(decision.status, decision.code).toBe(200);
        const replay = await owner!.api.post(excessUrl + '/approve', approveExcess, decisionKey);
        expect(replay.status, replay.code).toBe(200);
        expect(await stockQuantity()).toBe(10.4);
        const released = await manager.api.get(receiptPath);
        expect(released.status).toBe(200);
        expect(released.body.data.items[0].quantity_excess_reserved).toBe(0);
        const costs = purchaseCosts(itemId, month);
        const releaseRows = costs.movements.filter((row: { source_type: string }) => row.source_type === 'goods_receipt_excess_release');
        expect(releaseRows).toHaveLength(1);
        expect(releaseRows[0]).toMatchObject({ source_id: receiptId, qty_delta: 0.4 });
        await info.attach('workflow-evidence', {
          contentType: 'application/json',
          body: JSON.stringify({ scenarioId, layer: 'browser-catalog-and-laravel-http', tenantId: env.companyId,
            branchId: env.branchId, itemId, orderId: order.id, receiptId, invoiceNumber,
            actors: { manager: manager.user.id, owner: owner!.user.id }, stock: [0, 10, 10.4],
            reservedQuantity: [0.4, 0], assessedVarianceHalalas: [4000, 5040], invoiceTotalHalalas: total,
            releaseMovement: releaseRows[0] }),
        });
        return;
      }
      const reviewer = buyer ?? owner ?? manager;
      const decisionPath = buyer ? 'company/me/procurement/receiving/' + receiptId : receiptPath + '/decisions/price';
      const review = await reviewer.api.get(buyer ? decisionPath + '/price-review' : decisionPath);
      expect(review.status, review.code).toBe(200);
      const receiptLineId = receipt.body.data.items[0].id;
      if (buyer) {
        if (aggregateVat) {
          expect(review.body.lines).toHaveLength(3);
          for (const item of receipt.body.data.items) {
            expect(review.body.lines).toContainEqual(expect.objectContaining({
              receipt_item_id: item.id, invoice_available_halalas: 8,
            }));
          }
        } else {
          expect(review.body.lines[0]).toMatchObject({ receipt_item_id: receiptLineId, invoice_available_halalas: 4725 });
        }
      } else {
        expect(review.body.lines[0].assessment).toMatchObject({ variance_halalas: boundary?.variance ?? 225, limit_halalas: boundary?.limit ?? 225 });
      }
      const decisionData = { context_hash: review.body.context_hash, receipt_item_ids: receipt.body.data.items.map((item: { id: string }) => item.id), reason: 'Verified synthetic supplier invoice' };
      const decisionUrl = decisionPath + (buyer ? '/price-approvals' : '/approve');
      const wrongActor = await accountant.api.post(decisionUrl, decisionData, true);
      expect(wrongActor.status).toBe(403);
      if (escalated) {
        const denied = await manager.api.post(decisionUrl, decisionData, true);
        expect(denied.status).toBe(403);
      }
      const decided = await reviewer.api.post(decisionUrl, decisionData, true);
      expect(decided.status, decided.code).toBe(200);
      if (boundary) {
        expect(decided.body.payload.decisions[receiptLineId]).toMatchObject({
          variance_halalas: boundary.variance, limit_halalas: boundary.limit,
        });
        const replay = await reviewer.api.post(decisionUrl, decisionData, true);
        expect(replay.status).toBe(200);
        expect(replay.body.id).toBe(decided.body.id);
      }
      const afterStock = await stockQuantity();
      expect(afterStock).toBe(beforeStock + 1);
      if (aggregateVat) {
        const stock = await manager.api.get('purchase/orders/branch-items', { search: suffix });
        expect(stock.status).toBe(200);
        for (const ordered of lines) {
          expect(stock.body.data).toContainEqual(expect.objectContaining({
            item_id: ordered.item_id, item_quantity: 1,
          }));
        }
      }

      if (closedPeriod) {
        const persisted = await manager.api.get(receiptPath);
        expect(persisted.status).toBe(200);
        expect(persisted.body.data).toMatchObject({
          id: receiptId, cost_adjustment_status: 'pending_period_decision', pending_cost_delta_halalas: 225,
        });
        expect(purchaseCosts(itemId, month)).toEqual(closedPeriod.costs);
        const reopen = await head.api.post('accountant/inventory/monthly-costs/recalculate', {
          branchId: env.branchId, itemId, yearMonth: month, openingQty: 0,
          openingValueHalalas: 0, purchasesQty: 1, purchasesValueHalalas: 4725,
        }, true);
        expect(reopen.status).toBe(409);
        expect(reopen.code).toBe('COST_PERIOD_CLOSED');
        expect(purchaseCosts(itemId, month)).toEqual(closedPeriod.costs);
        await info.attach('workflow-evidence', {
          contentType: 'application/json',
          body: JSON.stringify({ scenarioId, layer: 'browser-catalog-and-laravel-http', tenantId: env.companyId,
            branchId: env.branchId, itemId, orderId: order.id, receiptId, invoiceNumber, month, closedPeriod,
            actors: { manager: manager.user.id, accountant: accountant.user.id, head: head.user.id },
            finalReceiptCostStatus: persisted.body.data.cost_adjustment_status, pendingCostHalalas: 225, stock: afterStock }),
        });
        return;
      }

      const ops = await accountant.api.get('operations', { moduleKey: 'purchases', pageSize: 100 });
      expect(ops.status).toBe(200);
      const operation = ops.body.data.find((row: { sourceId?: string }) => row.sourceId === order.id);
      expect(operation?.id).toBeTruthy();
      const otherTenant = scopeCheck ? await withActor('accountant', async actor => {
        expect(actor.user.companyId).toBeTruthy();
        expect(actor.user.companyId).not.toBe(env.companyId);
        const visible = await actor.api.get('operations', { moduleKey: 'purchases', pageSize: 100 });
        expect(visible.status).toBe(200);
        expect(visible.body.data).not.toContainEqual(expect.objectContaining({ id: operation.id }));
        return { tenantId: actor.user.companyId, actorId: actor.user.id };
      }, env.namespace + '-b') : undefined;
      const operationPath = 'operations/' + operation.id;
      const early = await head.api.post(operationPath + '/final-approve', {}, true);
      expect(early.status).toBe(409);
      const reviewed = await accountant.api.post(operationPath + '/approve', {}, true);
      expect(reviewed.status, reviewed.code).toBe(200);
      const eligible = async () => {
        const value = await head.api.get('head/erp/eligible-operations', { pageSize: 100 });
        expect(value.status, value.code).toBe(200);
        return value.body.data.find((row: { id: string }) => row.id === operation.id);
      };
      expect(await eligible()).toBeUndefined();
      const final = await head.api.post(operationPath + '/final-approve', {}, true);
      expect(final.status, final.code).toBe(200);
      const exportable = await eligible();
      expect(exportable).toMatchObject({ id: operation.id, amountHalalas: total, status: 'final-approved' });

      if (checkWorkbook) {
        const workbookUrl = new URL('/api/v1/company/me/purchases/export', api);
        workbookUrl.searchParams.set('format', 'xlsx');
        workbookUrl.searchParams.set('status', 'final-approved');
        workbookUrl.searchParams.set('q', operation.publicId);
        const exported = await fetch(workbookUrl, {
          headers: { Authorization: 'Bearer ' + accountant.accessToken },
          redirect: 'error', signal: AbortSignal.timeout(30_000),
        });
        expect(exported.status).toBe(200);
        expect(exported.headers.get('content-type')).toContain('spreadsheetml');
        const workbook = info.outputPath('purchase-board.xlsx');
        writeFileSync(workbook, Buffer.from(await exported.arrayBuffer()));
        const reader = fileURLToPath(new URL('../scripts/read-statement-xlsx.py', import.meta.url));
        const rows: string[][] = JSON.parse(execFileSync('python3', [reader, workbook], { encoding: 'utf8' }));
        expect(rows[0]?.slice(0, 4)).toEqual(['المورد', 'الفرع', 'رقم الفاتورة', 'معرف الاستلام']);
        expect(rows).toHaveLength(2);
        const row = rows[1]!;
        expect(row[0]).toBe('Synthetic Supplier A');
        expect(row.slice(2, 4)).toEqual([invoiceNumber, receipt.body.data.receipt_number]);
        expect(row[7]).toBe(product.name);
        expect(Number(row[12])).toBe(1);
        await info.attach('workflow-evidence', {
          contentType: 'application/json',
          body: JSON.stringify({ scenarioId, layer: 'laravel-workbook-http',
            actorId: accountant.user.id, operationId: operation.id, supplier: row[0],
            invoiceNumber, receiptNumber: row[3], expectedUnitPriceHalalas: 4725,
            exportedUnitPriceHalalas: Math.round(Number(row[9]) * 100),
            invoiceTotalHalalas: 5434, quantity: Number(row[12]) }),
        });
        expect(Number(row[9]), 'Workbook unit price for the final-approved invoice').toBe(47.25);
        return;
      }

      await info.attach('workflow-evidence', {
        contentType: 'application/json',
        body: JSON.stringify({ scenarioId, scope: 'isolated browser catalog and live HTTP order-to-ERP eligibility',
          catalogLink, orderId: order.id, groupId, receiptId, invoiceNumber, beforeStock, afterStock,
          actors: { branchManager: manager.user.id, supplier: supplier.user.id,
            reviewer: reviewer.user.id, accountant: accountant.user.id, head: head.user.id }, decisionId: decided.body.id, operationId: operation.id,
          tenantId: env.companyId, branchId: env.branchId,
          ...(scopeCheck && { scopeReadback: { otherSupplierActorId, otherTenant } }),
          priceIncreaseHalalas: aggregateVat ? 3 : boundary?.variance ?? 225, taxHalalas: vat, invoiceTotalHalalas: total,
          ...(aggregateVat && { taxableSubtotalHalalas: 24, taxableLines: 3, individuallyRoundedVatHalalas: 3, receivedItemIds: lines.map(line => line.item_id) }),
          ...(boundary && { limitHalalas: boundary.limit, replayDecisionId: decided.body.id,
            reviewerRole: escalated ? 'brand-owner' : 'branch-manager', browserCoverage: { scenarios: ['PUR-E2E-02', 'PUR-E2E-20'], languages: ['en', 'ar'], widths: [1440, 768, 390] } }),
          accountantReviewed: true, headFinalized: true, erpEligible: true }),
      });
    } finally {
      await Promise.all([logoutMobile(manager, 'branch-manager'), logoutAdmin(supplier), logoutAdmin(accountant), logoutAdmin(head), logoutAdmin(buyer), logoutAdmin(owner)]);
    }
  });
}
