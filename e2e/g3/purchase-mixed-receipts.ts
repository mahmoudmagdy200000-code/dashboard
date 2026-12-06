import { env } from '../src/env';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, type Browser, type TestInfo } from '@playwright/test';
import type { AdminSession, MobileSession } from '../src/api/auth';
import { CompanyShell } from '../src/ui/dashboard';
import { isolatedOrigins, openAs } from './isolated-session';
import { purchaseFinance } from './purchase-closeout';

export async function reconcileMixedReceipts(input: {
  manager: MobileSession;
  accountant: AdminSession;
  head: AdminSession;
  orderId: string;
  lineId: string;
  itemName: string;
  date: string;
  reference: string;
  readStock: () => Promise<number>;
  browser: Browser;
  info: TestInfo;
}) {
  const { manager, accountant, head, orderId, lineId, itemName, date, reference, readStock, browser, info } = input;
  const receipts: Array<{ id: string; invoiceNumber: string; vatHalalas: number; totalHalalas: number }> = [];
  for (const [price, base, vat, total] of [['46.00', 9200, 1380, 10580], ['47.25', 9450, 1418, 10868]] as const) {
    const received = await manager.api.post('purchase/receiving/orders/' + orderId + '/start', {
      document_type: 'delivery_note', items: [{ item_id: lineId, quantity_received: 2, quality: 'normal' }],
    }, true);
    expect(received.status, received.code).toBe(201);
    expect(await readStock()).toBe((receipts.length + 1) * 2);
    const receipt = received.body.data;
    const path = 'purchase/receiving/' + receipt.id;
    const invoiceNumber = reference + '-' + (receipts.length + 1);
    const invoice = await manager.api.post(path + '/invoice', {
      invoice_number: invoiceNumber, invoice_date: date, tax_rate: 15,
      invoice_lines: [{ purchase_order_item_id: lineId, unit_price: price }],
    }, true);
    expect(invoice.status, invoice.code).toBe(201);
    expect(Number(invoice.body.data.amount_before_tax)).toBe(base / 100);
    expect(Number(invoice.body.data.tax_amount)).toBe(vat / 100);
    expect(Number(invoice.body.data.total_amount)).toBe(total / 100);
    const decision = path + '/decisions/price';
    const review = await manager.api.get(decision);
    expect(review.status, review.code).toBe(200);
    const approved = await manager.api.post(decision + '/approve', {
      context_hash: review.body.context_hash, receipt_item_ids: [receipt.items[0].id], reason: 'Reviewed the actual supplier invoice for this batch',
    }, true);
    expect(approved.status, approved.code).toBe(200);
    receipts.push({ id: receipt.id, invoiceNumber, vatHalalas: vat, totalHalalas: total });
  }

  const financial = await purchaseFinance(accountant.api, head.api, orderId, 21448);
  expect(await readStock()).toBe(4);
  const order = await manager.api.get('purchase/orders/' + orderId + '/summary');
  expect(order.status).toBe(200);
  expect(order.body.data.items).toContainEqual(expect.objectContaining({ id: lineId, price_rate: 45 }));

  const board = await accountant.api.get('company/me/purchases', { q: itemName, status: 'final-approved' });
  expect(board.status).toBe(200);
  const invoice = board.body.data.flatMap((group: { invoices: Array<{ id: string }> }) => group.invoices)
    .find((row: { id: string }) => row.id === financial.operationId);
  expect(invoice).toMatchObject({ totalHalalas: 21448, linesTotalHalalas: 18650, vatHalalas: 2798 });
  expect(invoice.lines).toHaveLength(1);
  expect(invoice.lines[0]).toMatchObject({
    unitPriceHalalas: null, orderedUnitPriceHalalas: 4500, qty: 4, totalHalalas: 18650,
    priceSegments: [
      { unitPriceHalalas: 4600, qty: 2, totalHalalas: 9200 },
      { unitPriceHalalas: 4725, qty: 2, totalHalalas: 9450 },
    ],
  });

  const { api } = isolatedOrigins();
  const url = new URL('/api/v1/company/me/purchases/export', api);
  url.search = new URLSearchParams({ format: 'xlsx', q: itemName, status: 'final-approved' }).toString();
  const exportResponse = await fetch(url, { headers: { Authorization: 'Bearer ' + accountant.accessToken },
    redirect: 'error', signal: AbortSignal.timeout(30_000) });
  expect(exportResponse.status).toBe(200);
  expect(exportResponse.headers.get('content-type')).toContain('spreadsheetml');
  const workbook = info.outputPath('mixed-approved-prices.xlsx');
  writeFileSync(workbook, Buffer.from(await exportResponse.arrayBuffer()));
  const reader = fileURLToPath(new URL('../scripts/read-statement-xlsx.py', import.meta.url));
  const rows: string[][] = JSON.parse(execFileSync('python3', [reader, workbook], { encoding: 'utf8' }));
  expect(rows.slice(1).map(row => [row[7], Number(row[9]), Number(row[12]), Number(row[13])]))
    .toEqual([[itemName, 46, 2, 92], [itemName, 47.25, 2, 94.5]]);

  const page = await browser.newPage({ serviceWorkers: 'block' });
  try {
    await openAs(page, 'accountant', accountant, 'ASABPrototype');
    await new CompanyShell(page).go('Purchases', 'المشتريات');
    await page.getByText(invoice.invoiceNumber, { exact: true }).click();
    await expect(page.getByText('Mixed approved prices', { exact: true })).toBeVisible();
    await expect(page.getByText(/PO Price:.*45\.00/)).toBeVisible();
  } finally {
    await page.close();
  }
  const request = { operationIds: [financial.operationId] };
  expect((await accountant.api.post('erp/batches', request, true)).status).toBe(403);
  const selected = await head.api.get('operations/' + financial.operationId);
  expect(selected.status).toBe(200);
  const publicId = selected.body.publicId;
  expect(publicId).toBeTruthy();
  const eligible = await head.api.get('head/erp/eligible-operations', { moduleKey: 'purchases', pageSize: 100 });
  expect(eligible.status).toBe(200);
  expect(eligible.body.meta.totalPages ?? eligible.body.meta.last_page ?? 1).toBe(1);
  type Eligible = { id: string; publicId: string; moduleKey: string; branchId: string; amountHalalas: number; operationDate: string };
  const batchDay = selected.body.date;
  expect(batchDay).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  const ready = (eligible.body.data as Eligible[]).filter(row => row.operationDate.slice(0, 10) === batchDay);
  expect(ready).toContainEqual(expect.objectContaining({ id: financial.operationId, publicId, amountHalalas: 21448 }));
  const expectedRows = ready.map(row => [row.publicId, row.moduleKey, row.branchId, String(row.amountHalalas)]);
  const expectedTotal = ready.reduce((total, row) => total + row.amountHalalas, 0);
  const batch = await head.api.post('erp/batches', { operationIds: ready.map(row => row.id) }, true);
  expect(batch.status, batch.code).toBe(201);
  expect(batch.body).toMatchObject({ count: 1, totalAmountHalalas: expectedTotal, status: 'exported' });
  const exported = batch.body.batches[0];
  expect(exported).toMatchObject({ operationCount: expectedRows.length, totalAmountHalalas: expectedTotal });
  const xlsx = await fetch(new URL('/api/v1/erp/batches/' + exported.batchId + '/download.xlsx', api), {
    headers: { Authorization: 'Bearer ' + head.accessToken },
    redirect: 'error', signal: AbortSignal.timeout(30_000),
  });
  expect(xlsx.status).toBe(200);
  const erpWorkbook = info.outputPath('mixed-approved-erp.xlsx');
  writeFileSync(erpWorkbook, Buffer.from(await xlsx.arrayBuffer()));
  const erpRows: string[][] = JSON.parse(execFileSync('python3', [reader, erpWorkbook], { encoding: 'utf8' }));
  const actualRows = erpRows.slice(1).map(row => row.slice(0, 4));
  expect(actualRows).toHaveLength(expectedRows.length);
  expect(actualRows).toContainEqual([publicId, 'purchases', env.branchId, '21448']);
  expect(actualRows.sort()).toEqual(expectedRows.sort());
  const repeated = await head.api.post('erp/batches', request, true);
  expect(repeated).toMatchObject({ status: 422, code: 'NO_ELIGIBLE_OPS' });
  return { ...financial, receipts, totalHalalas: 21448, vatHalalas: 2798,
    originalUnitPriceHalalas: 4500, erp: { batchId: exported.batchId, publicId, expectedTotal, rows: actualRows } };

}
