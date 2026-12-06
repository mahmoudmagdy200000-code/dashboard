import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { expectLogin, fixtureEmail, loginAdmin, loginMobile, logoutAdmin, logoutMobile } from '../src/api/auth';
import { ok } from '../src/api/shiftCycle';
import { pngProof } from '../src/acceptance/finance';
import { env } from '../src/env';
import { CompanyShell } from '../src/ui/dashboard';
import { isolatedOrigins, openAs } from './isolated-session';

const xlsxReader = fileURLToPath(new URL('../scripts/read-statement-xlsx.py', import.meta.url));

test('ERP-CROSS-MODULE — one authorized request creates separate day/module XLSX batches from real sales and expense sources', async ({ page }, info) => {
  const { api, password } = isolatedOrigins();
  const reporter = expectLogin('branch report actor', await loginAdmin(api, fixtureEmail(env.namespace, 'branch-manager'), password));
  const accountant = expectLogin('company accountant', await loginAdmin(api, fixtureEmail(env.namespace, 'accountant'), password));
  const head = expectLogin('company head', await loginAdmin(api, fixtureEmail(env.namespace, 'head-accountant'), password));
  const manager = expectLogin('custody branch manager', await loginMobile(api, 'branch-manager',
    env.namespace + '.branch-manager@fixture.invalid', password));
  const owner = expectLogin('custody brand owner', await loginMobile(api, 'brand-owner',
    env.namespace + '.purchasing-owner@fixture.invalid', password));
  try {
    // Source 1: actual branch sales report, not a direct Operation model insert.
    const sent = ok(await reporter.api.post('company/me/branch/upload', {
      reportType: 'sales', date: env.businessDate, salesHalalas: 1234,
    }, crypto.randomUUID()), 'submit real sales source', 201).body;
    const salesId: string = sent.createdOperationId;
    const sales = ok(await head.api.get('operations/' + salesId), 'read sales operation').body;
    expect(sales).toMatchObject({ moduleKey: 'sales', branchId: env.branchId,
      status: 'pending', erpPosted: false, amountHalalas: 1234 });
    ok(await accountant.api.post('operations/' + salesId + '/approve', {}, true), 'accountant approves sales');
    ok(await head.api.post('operations/' + salesId + '/final-approve', {}, true), 'head final approves sales');

    // Source 2: actual funding, manager receipt, paid custody expense and owner decision.
    const requestId = ok(await manager.api.post('custody/request-cashin', {
      requestedAmount: 100, purpose: 'Synthetic cross-module ERP fixture',
      preferredReceiptMethod: 'bank_transfer',
    }), 'fund expense float', 201).body.data.requestId;
    const funding = 'custody/requests/' + requestId;
    ok(await owner.api.post(funding + '/approve', {}), 'owner authorizes funding');
    await openAs(page, 'accountant', accountant);
    await new CompanyShell(page).go('Cash Custody Management', 'إدارة العهدة النقدية');
    const panel = page.getByRole('heading', { name: 'Branch Custody Funding Requests' }).locator('..');
    await panel.getByRole('button', { name: 'Execute Funding Send' }).click();
    await panel.getByPlaceholder('Bank transfer reference (required)').fill('ERP-XMODULE-' + crypto.randomUUID());
    await panel.getByLabel('Bank transfer slip').setInputFiles(pngProof);
    const executed = page.waitForResponse(r => new URL(r.url()).pathname === '/api/v1/' + funding + '/execute'
      && r.request().method() === 'POST');
    await panel.getByRole('button', { name: 'Confirm Send & Attach Proof' }).click();
    expect((await executed).status()).toBe(200);
    ok(await manager.api.post(funding + '/confirm-receipt', {}), 'manager confirms physical custody receipt');

    const expenseId = ok(await manager.api.post('branch-manager/expenses/quick-cash', {
      expense_date: env.businessDate, expense_name: 'Synthetic cross-module ERP expense',
      total_amount: 20, payment_method: 'custody', is_draft: false,
      items: [{ title: 'Supplies', amount: 20 }],
    }, crypto.randomUUID()), 'create real paid expense', 201).body.data.id;
    ok(await owner.api.post('brand-owner/expenses/' + expenseId + '/approve', { review_revision: 1 }),
      'owner approves expense');
    const allExpenses = ok(await head.api.get('operations', { moduleKey: 'expenses', pageSize: 100 }),
      'read expense source operations').body.data as Array<{ id: string; sourceId: string }>;
    const expenseIdOp = allExpenses.find(row => row.sourceId === expenseId)?.id;
    expect(expenseIdOp, 'approved expense must have an ERP source operation').toBeTruthy();
    const expense = ok(await head.api.get('operations/' + expenseIdOp), 'read expense operation').body;
    expect(expense).toMatchObject({ moduleKey: 'expenses', status: 'final-approved',
      amountHalalas: 2000, erpPosted: false, branchId: env.branchId });

    // ERP groups a mixed request into one batch PER (day x module); no combined workbook.
    const operationIds = [salesId, expenseIdOp];
    expect((await accountant.api.post('erp/batches', { operationIds }, true)).status).toBe(403);
    const posted = ok(await head.api.post('erp/batches', { operationIds }, true),
      'export both approved source modules in one request', 201).body;
    expect(posted.count).toBe(2);
    const batches = posted.batches as Array<{ batchId: string; moduleKey: string;
      batchDate: string; operationCount: number; totalAmountHalalas: number; status: string }>;
    const indexed = new Map(batches.map(batch => [batch.moduleKey, batch]));
    expect([...indexed.keys()].sort()).toEqual(['expenses', 'sales']);
    const expected = [
      { source: sales, batch: indexed.get('sales')!, amount: 1234 },
      { source: expense, batch: indexed.get('expenses')!, amount: 2000 },
    ];
    for (const { source, batch, amount } of expected) {
      expect(batch).toMatchObject({ operationCount: 1, totalAmountHalalas: amount, status: 'exported' });
      expect(batch.batchId).toBeTruthy();
      const workbookUrl = new URL('/api/v1/erp/batches/' + batch.batchId + '/download.xlsx', api);
      const response = await fetch(workbookUrl, {
        headers: { Authorization: 'Bearer ' + head.accessToken },
        redirect: 'error', signal: AbortSignal.timeout(30_000),
      });
      expect(response.status).toBe(200);
      const path = info.outputPath(batch.moduleKey + '-cross-module.xlsx');
      writeFileSync(path, Buffer.from(await response.arrayBuffer()));
      const rows: string[][] = JSON.parse(execFileSync('python3', [xlsxReader, path], { encoding: 'utf8' }));
      expect(rows[0]).toEqual(['رقم العملية', 'الموديول', 'الفرع', 'المبلغ (هللة)', 'الحالة', 'التاريخ']);
      expect(rows.slice(1)).toEqual([[source.publicId, source.moduleKey, env.branchId,
        String(amount), 'final-approved', source.operationDate]]);
      expect(ok(await head.api.get('operations/' + source.id), 'source export state').body.erpPosted).toBe(true);
      await info.attach('erp-' + batch.moduleKey, {
        path, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
    }
    expect(posted.totalAmountHalalas).toBe(3234);
    expect(await head.api.post('erp/batches', { operationIds }, true))
      .toMatchObject({ status: 422, code: 'NO_ELIGIBLE_OPS' });
    await info.attach('workflow-evidence', { contentType: 'application/json', body: JSON.stringify({
      scenarioId: 'ERP-CROSS-MODULE', companyId: env.companyId,
      sourceOperationIds: operationIds, sourceExpenseId: expenseId,
      batches, totalHalalas: 3234, downstreamConnector: 'simulated',
    }) });
  } finally {
    await logoutAdmin(reporter);
    await logoutAdmin(accountant);
    await logoutAdmin(head);
    await logoutMobile(manager, 'branch-manager');
    await logoutMobile(owner, 'brand-owner');
  }
});
