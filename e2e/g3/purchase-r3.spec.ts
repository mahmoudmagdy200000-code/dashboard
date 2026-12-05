import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { expectLogin, loginAdmin, loginMobile, logoutAdmin, logoutMobile } from '../src/api/auth';
import { branchCatalogue, linkedMobileItem } from '../src/acceptance/catalogue';
import { env } from '../src/env';
import { CompanyShell } from '../src/ui/dashboard';
import { isolatedOrigins, openAs, withActor } from './isolated-session';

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

  // This isolated API step exercises the external supplier contract. The
  // current procurement UI has no supplier or SKU control in its item forms.
  const procurement = expectLogin('fixture procurement', await loginAdmin(api,
    env.namespace + '.procurement@fixture.invalid', password));
  try {
    const supplier = await procurement.api.post('company/me/procurement/suppliers', {
      name: 'Synthetic External ' + token, contactEmail: token + '@fixture.invalid', isExternal: true,
    }, true);
    expect(supplier.status).toBe(201);
    expect(supplier.body.isExternal).toBe(true);
    const link = await procurement.api.post('company/me/procurement/items', {
      name: flour.name, code: flour.code, unit: flour.unit, supplierId: supplier.body.id, lastPriceHalalas: 4800,
    }, true);
    expect(link.status).toBe(201);
    expect(link.body).toMatchObject({ supplierId: supplier.body.id, lastPriceHalalas: 4800 });
    links.push({ supplier: 'c-via-api', actorId: procurement.user.id, id: link.body.id, code: flour.code, priceHalalas: 4800 });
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
        const branchItem = stock.body.data.find((row: { item_id: string }) => row.item_id === itemId);
        expect(branchItem).toMatchObject({ item_code: product.code, item_quantity: 0 });
        offers.push({
          itemId, code: product.code, quantity, pricesAndTotalsSar: expected,
          stockQuantity: branchItem.item_quantity, cataloguePriceSar: branchItem.item_price,
        });
      }
      branches.push({ branchId, actorId: manager.user.id, offers });
    } finally {
      await logoutMobile(manager, 'branch-manager');
    }
  }
  expect(branches[0]?.offers.map(row => row.itemId)).toEqual(branches[1]?.offers.map(row => row.itemId));
  await info.attach('workflow-evidence', {
    contentType: 'application/json',
    body: JSON.stringify({ scenarioId: 'SETUP-00', scope: 'supplier A/B portal, external supplier C API, branch A/B API readback', links, branches, outstanding: ['Supplier C UI linkage', 'Native selection and stock evidence'] }),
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

for (const { path, scenarioId, checkWorkbook } of [
  { path: 'D', scenarioId: 'PUR-E2E-12-D', checkWorkbook: false },
  { path: 'P', scenarioId: 'PUR-E2E-12-P', checkWorkbook: false },
  { path: 'D', scenarioId: 'PUR-E2E-18', checkWorkbook: true },
] as const) {
  const outcome = checkWorkbook ? ' — reconcile a final-approved invoice with the live workbook' :
    ' — live order, physical receipt, price decision and ERP eligibility';
  test(scenarioId + outcome, async ({ page }, info) => {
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
    const product = { code: 'UAT-12D-' + suffix, name: 'R3 direct ' + suffix, unit: 'KG', price: '45.00' };
    const supplier = await supplierLogin('a');
    const manager = expectLogin('fixture manager', await loginMobile(api, 'branch-manager',
      env.namespace + '.branch-manager@fixture.invalid', password));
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

      const catalogue = await branchCatalogue(manager.api, suffix);
      const itemId = linkedMobileItem(catalogue, product);
      const offer = await manager.api.get('purchase/orders/direct-supplier-items', { item_id: itemId, quantity: 1 });
      expect(offer.status).toBe(200);
      expect(offer.body.data).toHaveLength(1);
      const offerRow = offer.body.data[0];
      expect(offerRow).toMatchObject({ item_id: itemId, item_price: 45, total_amount: 45 });
      const stockQuantity = async () => {
        const result = await manager.api.get('purchase/orders/branch-items', { search: suffix });
        expect(result.status).toBe(200);
        const row = result.body.data.find((entry: { item_id: string }) => entry.item_id === itemId);
        expect(row?.item_quantity).toEqual(expect.any(Number));
        return row.item_quantity;
      };
      const beforeStock = await stockQuantity();
      expect(beforeStock).toBe(0);
      const lines = [{ item_id: itemId, quantity: 1 }];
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
      const supplierOrder = 'asab/supplier/orders/' + order.id;
      for (const action of ['accept', 'prepare', 'dispatch', 'mark-delivered']) {
        const reply = await supplier.api.post(supplierOrder + '/' + action, {}, true);
        expect(reply.status, action + ': ' + (reply.code ?? '')).toBe(200);
      }

      expect(await stockQuantity()).toBe(beforeStock);
      const orderSummary = await manager.api.get('purchase/orders/' + order.id + '/summary');
      expect(orderSummary.status).toBe(200);
      const line = orderSummary.body.data.items.find((row: { item_name: string }) => row.item_name === product.name);
      expect(line?.id).toBeTruthy();
      const receipt = await manager.api.post('purchase/receiving/orders/' + order.id + '/start', {
        items: [{ item_id: line.id, quantity_received: 1, quality: 'normal' }],
        document_type: 'delivery_note',
      }, true);
      expect(receipt.status, receipt.code).toBe(201);
      const receiptId = receipt.body.data.id;
      const receiptPath = 'purchase/receiving/' + receiptId;
      const invoiceNumber = 'R3-' + path + '-' + suffix;
      // 47.25 SAR at 15% VAT yields 7.09 SAR. The 2.25 SAR uplift is exactly 5%.
      const invoice = await manager.api.post(receiptPath + '/invoice', {
        invoice_number: invoiceNumber, invoice_date: today, tax_rate: 15,
        invoice_lines: [{ purchase_order_item_id: line.id, unit_price: '47.25' }],
      }, true);
      expect(invoice.status, invoice.code).toBe(201);
      expect(Number(invoice.body.data.tax_amount)).toBe(7.09);
      expect(Number(invoice.body.data.total_amount)).toBe(54.34);
      const reviewer = buyer ?? manager;
      const decisionPath = buyer ? 'company/me/procurement/receiving/' + receiptId : receiptPath + '/decisions/price';
      const review = await reviewer.api.get(buyer ? decisionPath + '/price-review' : decisionPath);
      expect(review.status, review.code).toBe(200);
      const receiptLineId = receipt.body.data.items[0].id;
      if (buyer) {
        expect(review.body.lines[0]).toMatchObject({ receipt_item_id: receiptLineId, invoice_available_halalas: 4725 });
      } else {
        expect(review.body.lines[0].assessment).toMatchObject({ variance_halalas: 225, limit_halalas: 225 });
      }
      const decisionData = { context_hash: review.body.context_hash, receipt_item_ids: [receiptLineId], reason: 'Verified synthetic supplier invoice' };
      const decisionUrl = decisionPath + (buyer ? '/price-approvals' : '/approve');
      const wrongActor = await accountant.api.post(decisionUrl, decisionData, true);
      expect(wrongActor.status).toBe(403);
      const decided = await reviewer.api.post(decisionUrl, decisionData, true);
      expect(decided.status, decided.code).toBe(200);
      const afterStock = await stockQuantity();
      expect(afterStock).toBe(beforeStock + 1);

      const ops = await accountant.api.get('operations', { moduleKey: 'purchases', pageSize: 100 });
      expect(ops.status).toBe(200);
      const operation = ops.body.data.find((row: { sourceId?: string }) => row.sourceId === order.id);
      expect(operation?.id).toBeTruthy();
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
      expect(exportable).toMatchObject({ id: operation.id, amountHalalas: 5434, status: 'final-approved' });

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
          priceIncreaseHalalas: 225, taxHalalas: 709, invoiceTotalHalalas: 5434, accountantReviewed: true, headFinalized: true, erpEligible: true }),
      });
    } finally {
      await Promise.all([logoutMobile(manager, 'branch-manager'), logoutAdmin(supplier), logoutAdmin(accountant), logoutAdmin(head), logoutAdmin(buyer)]);
    }
  });
}
