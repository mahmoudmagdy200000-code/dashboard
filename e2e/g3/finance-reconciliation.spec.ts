import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type TestInfo } from '@playwright/test';
import { adminAs, releaseActors } from '../src/actors';
import { expectLogin, fixtureEmail, loginAdmin, logoutAdmin, type AdminSession } from '../src/api/auth';
import { ok } from '../src/api/shiftCycle';
import { env } from '../src/env';
import { CompanyShell } from '../src/ui/dashboard';
import { isolatedOrigins, openAs } from './isolated-session';

type Report = { id: string; publicId: string; moduleKey: 'sales'; branchId: string; amountHalalas: number; date: string; operationDate: string };
const xlsxReader = fileURLToPath(new URL('../scripts/read-statement-xlsx.py', import.meta.url));

async function workbook(head: AdminSession, batchId: string, info: TestInfo, label: string): Promise<string[][]> {
  const content = await fetch(new URL('/api/v1/erp/batches/' + batchId + '/download.xlsx', isolatedOrigins().api), {
    headers: { Authorization: 'Bearer ' + head.accessToken }, redirect: 'error', signal: AbortSignal.timeout(30_000),
  });
  expect(content.status).toBe(200);
  const path = info.outputPath(label + '.xlsx');
  writeFileSync(path, Buffer.from(await content.arrayBuffer()));
  const rows: string[][] = JSON.parse(execFileSync('python3', [xlsxReader, path], { encoding: 'utf8' }));
  expect(rows[0]).toEqual(['رقم العملية', 'الموديول', 'الفرع', 'المبلغ (هللة)', 'الحالة', 'التاريخ']);
  return rows.slice(1);
}

test.afterEach(releaseActors);

test('ERP-SALES-RECONCILIATION — reconcile actual branch reports to restricted ERP workbooks', async ({ page }, info) => {
  const { api, password } = isolatedOrigins();
  const seed = JSON.parse(readFileSync(process.env.ASSAB_E2E_FIXTURE_MANIFEST!, 'utf8'));
  const branch = expectLogin('branch A reporter', await loginAdmin(api, fixtureEmail(env.namespace, 'branch-manager'), password));
  const accountant = await adminAs('accountant');
  const head = await adminAs('head-accountant');
  const peer = expectLogin('branch B reporter', await loginAdmin(api, env.namespace + '.report-branch-b@fixture.invalid', password));
  const peerAccountant = expectLogin('branch B accountant', await loginAdmin(api, env.namespace + '.report-accountant-b@fixture.invalid', password));
  const foreign = expectLogin('foreign head', await loginAdmin(api, fixtureEmail(seed.secondary.namespace, 'head-accountant'), password));
  const reportPath = 'company/me/branch/upload';
  const operation = (id: string) => 'operations/' + id;
  try {
    async function submit(actor: AdminSession, branchId: string, amountHalalas: number): Promise<Report> {
      const moduleKey = 'sales';
      const body = { salesHalalas: amountHalalas };
      const key = crypto.randomUUID();
      const send = () => actor.api.post(reportPath, { reportType: moduleKey, date: env.businessDate, ...body }, key);
      const created = ok(await send(), 'submit source report', 201).body;
      expect(ok(await send(), 'replay source report', 201).body.createdOperationId).toBe(created.createdOperationId);
      const { id, publicId } = created.operations[0];
      expect(id).toBe(created.createdOperationId);
      const persisted = ok(await head.api.get(operation(id)), 'persisted source report').body;
      expect(persisted.operationDate.slice(0, 10)).toBe(env.businessDate);
      const source: Report = { id, publicId, moduleKey, branchId, amountHalalas, date: env.businessDate, operationDate: persisted.operationDate };
      expect(persisted).toMatchObject({ ...source, status: 'pending', erpPosted: false, payload: body });
      return source;
    }

    async function eligible(): Promise<string[]> {
      const rows = ok(await head.api.get('head/erp/eligible-operations', { moduleKey: 'sales', pageSize: 100 }), 'ERP eligibility').body.data as Report[];
      return rows.map(row => row.id);
    }

    async function approve(source: Report, reviewer: AdminSession) {
      const path = operation(source.id);
      expect((await reviewer.api.post(path + '/final-approve', {}, true)).status).toBe(403);
      expect(ok(await reviewer.api.post(path + '/approve', {}, true), 'accountant source review').body.status).toBe('approved');
      expect(await eligible()).not.toContain(source.id);
      expect(ok(await head.api.post(path + '/final-approve', {}, true), 'head source approval').body.status).toBe('final-approved');
      const finalized = ok(await head.api.get(path), 'verify two persisted reviews').body;
      expect(finalized).toMatchObject({
        ...source, erpPosted: false, approvedBy: reviewer === accountant ? '[HARNESS] Accountant' : '[HARNESS] Branch B accountant',
        finalApprovedBy: '[HARNESS] Head Accountant',
        approvedAt: expect.any(String), finalApprovedAt: expect.any(String),
      });
      const trail = ok(await head.api.get(path + '/audit-trail'), 'read approval history').body.data;
      expect(trail.slice(-2)).toMatchObject([
        { stageId: 'approved', by: finalized.approvedBy, time: expect.any(String) },
        { stageId: 'final', by: finalized.finalApprovedBy, time: expect.any(String), isTerminal: true },
      ]);
      expect(await eligible()).toContain(source.id);
    }

    async function exportBatch(sources: Report[], label: string, exclusions: Report[] = []) {
      const operationIds = [...sources, ...exclusions].map(row => row.id);
      const total = sources.reduce((sum, row) => sum + row.amountHalalas, 0);
      expect((await accountant.api.post('erp/batches', { operationIds }, true)).status).toBe(403);
      expect((await foreign.api.post('erp/batches', { operationIds }, true)).code).toBe('NO_ELIGIBLE_OPS');
      const posted = ok(await head.api.post('erp/batches', { operationIds }, true), 'export final source reports', 201).body;
      expect(posted).toMatchObject({ count: 1, totalAmountHalalas: total, status: 'exported' });
      const { batchId, operationCount, totalAmountHalalas } = posted.batches[0];
      expect(operationCount).toBe(sources.length);
      expect(totalAmountHalalas).toBe(total);
      const path = 'erp/batches/' + batchId + '/download.xlsx';
      expect((await accountant.api.get(path)).status).toBe(403);
      expect((await foreign.api.get(path)).status).toBe(404);
      const rows = await workbook(head, batchId, info, label);
      const expectedRows = sources.map(row => [row.publicId, row.moduleKey, row.branchId, String(row.amountHalalas), 'final-approved', row.operationDate]);
      expect(rows.sort()).toEqual(expectedRows.sort());
      expect(rows.reduce((sum, row) => sum + Number(row[3]), 0)).toBe(total);
      for (const row of sources) {
        expect(ok(await head.api.get(operation(row.id)), 'posted source readback').body).toMatchObject({ ...row, erpPosted: true });
        expect(await eligible()).not.toContain(row.id);
      }
      expect(await head.api.post('erp/batches', { operationIds }, true)).toMatchObject({ status: 422, code: 'NO_ELIGIBLE_OPS' });
      return { batchId, total, rows };
    }

    for (const data of [{ reportType: 'sales', salesHalalas: -550 }, { reportType: 'expenses', expensesHalalas: -550 }]) {
      expect((await branch.api.post(reportPath, data, true)).status).toBe(422);
    }
    const saleA = await submit(branch, env.branchId, 124567);
    const saleB = await submit(peer, seed.purchasingBranchBId, 78901);
    const pending = await submit(peer, seed.purchasingBranchBId, 2261);
    expect(await eligible()).toEqual([]);
    expect((await accountant.api.get(operation(saleB.id))).status).toBe(404);
    await approve(saleA, accountant);
    await approve(saleB, peerAccountant);
    const sales = await exportBatch([saleA, saleB], 'sales', [pending]);
    expect(ok(await head.api.get(operation(pending.id)), 'unposted pending report').body).toMatchObject({
      ...pending, status: 'pending', erpPosted: false,
    });
    await approve(pending, peerAccountant);
    const supplemental = await exportBatch([pending], 'supplemental-sales');
    expect(supplemental.batchId).not.toBe(sales.batchId);
    expect((await workbook(head, sales.batchId, info, 'original-sales')).sort()).toEqual(sales.rows);

    await openAs(page, 'head', head, 'ASABPrototype');
    await new CompanyShell(page).go('ERP Export', 'تصدير ERP');
    const download = page.waitForEvent('download');
    await page.getByText(sales.batchId, { exact: true }).locator('..').getByTitle('Download Excel').click();
    const browserWorkbook = info.outputPath('sales-browser.xlsx');
    await (await download).saveAs(browserWorkbook);
    const browserRows: string[][] = JSON.parse(execFileSync('python3', [xlsxReader, browserWorkbook], { encoding: 'utf8' }));
    expect(browserRows.slice(1)).toEqual(sales.rows);
    await info.attach('sales-erp-workbook', { path: browserWorkbook, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    await info.attach('workflow-evidence', { contentType: 'application/json', body: JSON.stringify({
      scenarioId: 'ERP-SALES-RECONCILIATION', companyId: env.companyId, downstreamConnector: 'simulated',
      actors: [branch.user.id, peer.user.id, accountant.user.id, peerAccountant.user.id, head.user.id, foreign.user.id],
      sources: [saleA, saleB, pending], sales, supplemental,
    }) });
  } finally {
    await logoutAdmin(branch);
    await logoutAdmin(peer);
    await logoutAdmin(peerAccountant);
    await logoutAdmin(foreign);
  }
});
