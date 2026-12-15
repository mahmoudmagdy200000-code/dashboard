import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { pngProof } from '../src/acceptance/finance';
import { adminAs, branchManager, cashierActor, releaseActors } from '../src/actors';
import { expectLogin, loginMobile, logoutMobile } from '../src/api/auth';
import { cashier, endPayload, findShfForCashierShift, manager, ok, pollFor } from '../src/api/shiftCycle';
import { env } from '../src/env';
import { CompanyShell } from '../src/ui/dashboard';
import { isolatedOrigins, openAs, withActor } from './isolated-session';

test('CUSTODY-EXP-LIABILITY — fund and spend branch custody while posting only a separately approved shortage to the employee', async ({ page }, info) => {
  const { api, password } = isolatedOrigins();
  const branch = await branchManager();
  const clerk = await cashierActor();
  const owner = expectLogin('fixture brand owner', await loginMobile(api, 'brand-owner',
    env.namespace + '.purchasing-owner@fixture.invalid', password));
  const fixture = JSON.parse(readFileSync(process.env.ASSAB_E2E_FIXTURE_MANIFEST!, 'utf8'));
  const custody = async () => Number(ok(await branch.api.get('branch-manager/ledger/branch-custody-balance'), 'branch custody').body.data.currentBalance);
  const personal = async () => Number(ok(await branch.api.get('branch-manager/ledger/personal-balance-only'), 'manager cash').body.data.personalCustodyBalance);

  let peer: typeof branch | undefined;
  let foreign: typeof branch | undefined;
  try {
    const date = new Date(env.businessDate + 'T00:00:00Z');
    const nextMonth = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
    const report = async (actor: typeof branch, period: Date) =>
      ok(await actor.api.get('brand-owner/reports/custody/custody', {
        month: period.getUTCMonth() + 1, year: period.getUTCFullYear(),
      }), 'branch-scoped monthly custody report').body.data.branches;
    const { secondary } = fixture;
    peer = expectLogin('peer branch', await loginMobile(api, 'branch-manager',
      env.namespace + '.purchasing-branch-b@fixture.invalid', password));
    foreign = expectLogin('other company branch', await loginMobile(api, 'branch-manager',
      secondary.namespace + '.branch-manager@fixture.invalid', password));
    const recorded = await report(branch, date);
    expect(recorded).toHaveLength(1);
    const openingBefore = await report(branch, nextMonth);
    const peerBefore = await report(peer, nextMonth);
    const foreignBefore = await report(foreign, nextMonth);
    for (const rows of [openingBefore, peerBefore, foreignBefore]) expect(rows).toHaveLength(1);
    expect(peerBefore[0].name).not.toBe(recorded[0].name);

    const custodyPeer = peer;
    const custodyForeign = foreign;
    await withActor('accountant', async accountant => {
      const initial = await custody();
      const startingSalesCash = await personal();
      const path = `company/me/employees/${fixture.liabilityEmployeeId}/movements`;
      const ledger = async () => ok(await accountant.api.get(path), 'employee statement').body;
      const ledgerBefore = await ledger();
      expect(ledgerBefore).toMatchObject({ balance: 0, movementCount: 0 });
      const funding = ok(await branch.api.post('custody/request-cashin', {
        requestedAmount: 300, purpose: 'Synthetic expense float', preferredReceiptMethod: 'bank_transfer',
      }), 'request 300 SAR', 201).body.data.requestId;
      const request = 'custody/requests/' + funding;
      expect((await accountant.api.post(request + '/approve', {})).status).toBe(403);
      expect(ok(await owner.api.post(request + '/approve', {}), 'owner approves funding').body.data.status).toBe('approved');
      expect(await custody()).toBe(initial);

      await openAs(page, 'accountant', accountant);
      await new CompanyShell(page).go('Cash Custody Management', 'إدارة العهدة النقدية');
      const panel = page.getByRole('heading', { name: 'Branch Custody Funding Requests' }).locator('..');
      await panel.getByRole('button', { name: 'Execute Funding Send' }).click();
      const reference = 'UAT-FUND-' + randomUUID();
      await panel.getByPlaceholder('Bank transfer reference (required)').fill(reference);
      await panel.getByLabel('Bank transfer slip').setInputFiles(pngProof);
      const receipt = page.waitForResponse(response =>
        new URL(response.url()).pathname === '/api/v1/' + request + '/execute' && response.request().method() === 'POST');
      await panel.getByRole('button', { name: 'Confirm Send & Attach Proof' }).click();
      expect((await receipt).status()).toBe(200);
      await expect(panel.getByText('Executed, awaiting manager receipt')).toBeVisible();
      expect(await custody()).toBe(initial);
      const received = ok(await branch.api.post(request + '/confirm-receipt', {}), 'manager confirms receipt').body.data;
      expect(received.status).toBe('completed');
      expect((await branch.api.post(request + '/confirm-receipt', {})).status).toBe(422);
      expect(await custody()).toBe(initial + 300);

      const expense = 'branch-manager/expenses/quick-cash';
      const key = randomUUID();
      const body = {
        expense_date: env.businessDate, expense_name: 'Synthetic approved branch expense',
        total_amount: 40, payment_method: 'custody', is_draft: false,
        items: [{ title: 'Supplies', amount: 40 }],
      };
      const paid = ok(await branch.api.post(expense, body, key), 'submit expense from custody', 201).body.data;
      expect(ok(await branch.api.post(expense, body, key), 'replay expense submission', 201).body.data.id).toBe(paid.id);
      expect(await custody()).toBe(initial + 260);
      const review = { review_revision: 1 };
      const approval = 'brand-owner/expenses/' + paid.id + '/approve';
      ok(await owner.api.post(approval, review), 'owner approves expense');
      expect((await owner.api.post(approval, review)).status).toBe(400);
      expect(await custody()).toBe(initial + 260);
      expect(await personal()).toBe(startingSalesCash);
      expect((await ledger()).movements).toEqual(ledgerBefore.movements);

      const closing = await report(branch, date);
      const opening = await report(branch, nextMonth);
      expect(closing).toHaveLength(1);
      expect(opening).toHaveLength(1);
      expect(closing[0].amounts).toMatchObject({
        month_opening_balance: recorded[0].amounts.month_opening_balance,
        total_cash_in: recorded[0].amounts.total_cash_in + 300,
        total_cash_out: recorded[0].amounts.total_cash_out + 40,
        current_balance: initial + 260,
      });
      expect(opening[0].amounts).toMatchObject({
        month_opening_balance: closing[0].amounts.current_balance,
        total_cash_in: 0, total_cash_out: 0, current_balance: initial + 260,
      });
      expect(await report(custodyPeer, nextMonth)).toEqual(peerBefore);
      expect(await report(custodyForeign, nextMonth)).toEqual(foreignBefore);
      const head = await adminAs('head-accountant');
      const eligibleExpenses = ok(await head.api.get('head/erp/eligible-operations', {
        moduleKey: 'expenses', pageSize: 100,
      }), 'approved expenses eligible for export').body.data;
      const expenseOperations = ok(await head.api.get('operations', {
        moduleKey: 'expenses', pageSize: 100,
      }), 'find the operation by authoritative expense ID').body.data;
      const expenseOperation = expenseOperations.find((row: { sourceId: string }) => row.sourceId === paid.id);
      expect(expenseOperation).toBeDefined();
      expect(eligibleExpenses).toContainEqual(expect.objectContaining({
        id: expenseOperation.id, branchId: env.branchId, amountHalalas: 4000,
      }));
      const expensePath = 'operations/' + expenseOperation.id;
      const approvedExpense = ok(await head.api.get(expensePath), 'approved owner expense mirror').body;
      expect(approvedExpense).toMatchObject({
        status: 'final-approved', erpPosted: false, sourceId: paid.id, amountHalalas: 4000,
        payload: { custodyChargeHalalas: 4000, legacyDecision: { byRole: 'brand_owner' } },
      });
      expect(await accountant.api.post(expensePath + '/approve', {}, true))
        .toMatchObject({ status: 409, code: 'EXPENSE_DECISION_NOT_AUTHORIZED' });
      expect(await head.api.post(expensePath + '/final-approve', {}, true))
        .toMatchObject({ status: 409, code: 'EXPENSE_DECISION_NOT_AUTHORIZED' });
      const exportInput = { operationIds: [expenseOperation.id] };
      expect((await accountant.api.post('erp/batches', exportInput, true)).status).toBe(403);
      const expenseBatch = ok(await head.api.post('erp/batches', exportInput, true), 'export approved branch expense', 201).body;
      expect(expenseBatch).toMatchObject({ count: 1, status: 'exported', totalAmountHalalas: 4000 });
      const batchId = expenseBatch.batches[0].batchId;
      const expenseXlsx = await fetch(new URL('/api/v1/erp/batches/' + batchId + '/download.xlsx', api), {
        headers: { Authorization: 'Bearer ' + head.accessToken }, redirect: 'error', signal: AbortSignal.timeout(30_000),
      });
      expect(expenseXlsx.status).toBe(200);
      const expenseWorkbook = info.outputPath('approved-branch-expense.xlsx');
      writeFileSync(expenseWorkbook, Buffer.from(await expenseXlsx.arrayBuffer()));
      const xlsxReader = fileURLToPath(new URL('../scripts/read-statement-xlsx.py', import.meta.url));
      const expenseRows: string[][] = JSON.parse(execFileSync('python3', [xlsxReader, expenseWorkbook], { encoding: 'utf8' }));
      expect(expenseRows.slice(1)).toEqual([[
        approvedExpense.publicId, 'expenses', env.branchId, '4000', 'final-approved', approvedExpense.operationDate,
      ]]);
      expect(await head.api.post('erp/batches', exportInput, true)).toMatchObject({ status: 422, code: 'NO_ELIGIBLE_OPS' });
      expect(ok(await head.api.get(expensePath), 'posted expense readback').body.erpPosted).toBe(true);
      expect(await custody()).toBe(initial + 260);
      await info.attach('expense-erp-evidence', { contentType: 'application/json', body: JSON.stringify({
        scenarioId: 'ERP-OWNER-EXPENSE-RECONCILIATION', companyId: env.companyId, branchId: env.branchId,
        ownerId: owner.user.id, accountantId: accountant.user.id, headId: head.user.id,
        expenseId: paid.id, operationId: expenseOperation.id, batchId, rows: expenseRows.slice(1), downstreamConnector: 'simulated',
      }) });
      await info.attach('custody-opening-evidence', { contentType: 'application/json', body: JSON.stringify({
        scenarioId: 'OPENING-CUSTODY-ROLLOVER', fundingId: funding, expenseId: paid.id,
        companyId: env.companyId, actors: [branch.user.id, custodyPeer.user.id, custodyForeign.user.id],
        branches: [env.branchId, fixture.purchasingBranchBId, secondary.branchId],
        closing: closing[0].amounts, nextOpening: opening[0].amounts,
      }) });

      const current = ok(await manager.current(branch.api), 'workday').body.data.shift;
      if (current.status === 'not_started') ok(await manager.start(branch.api), 'open the workday');
      const shifts = async () => ok(await cashier.myShifts(clerk.api), 'cashier shifts').body.data as Array<{ id: string }>;
      const prior = new Set((await shifts()).map(row => row.id));
      ok(await manager.assign(branch.api, clerk.user.id, fixture.shiftTemplateId, env.businessDate), 'assign synthetic shift');
      const shift = (await shifts()).find(row => !prior.has(row.id));
      expect(shift).toBeDefined();
      ok(await cashier.start(clerk.api, shift!.id), 'start synthetic shift');
      ok(await cashier.endOnly(clerk.api, shift!.id, endPayload({
        grossSar: '100.00', cardSar: '50.00', appsSar: '10.00', aggregatorId: fixture.aggregatorId,
        countedSar: '30.00', confirmedOpeningSar: '0.00',
      }, '40.00', [{ type: 'employee', id: fixture.liabilityEmployeeId, amountSar: '10.00' }])), 'submit separate shortage');
      const { op, detail } = await pollFor('shortage operation', async () => {
        const result = await findShfForCashierShift(accountant.api, env.branchId, shift!.id);
        return result.op ? result : undefined;
      });
      expect(detail.payload).toMatchObject({ cashExpectedHalalas: 4000, cashActualHalalas: 3000, varianceHalalas: -1000 });
      const approve = () => manager.approveLiability(branch.api, shift!.id, detail.liability.version, detail.reportRevision);
      ok(await approve(), 'approve employee responsibility');
      expect([200, 409]).toContain((await approve()).status);
      const final = await ledger();
      expect(final.balance).toBe(ledgerBefore.balance - 1000);
      expect(final.movementCount).toBe(ledgerBefore.movementCount + 1);
      expect(final.movements[0]).toMatchObject({ movementType: 'debit', runningBalanceHalalas: final.balance });
      const settlementKey = randomUUID();
      const settlementPath = `company/me/employees/${fixture.liabilityEmployeeId}/settle-balance`;
      const settlementBody = { amountHalalas: 1000, reason: 'Settle the approved isolated shortage in full' };
      const settlement = ok(await accountant.api.post(settlementPath, settlementBody, settlementKey), 'request settlement', 201).body;
      expect(settlement.status).toBe('pending');
      expect(ok(await accountant.api.post(settlementPath, settlementBody, settlementKey), 'replay settlement request', 201).body.id)
        .toBe(settlement.id);
      expect((await ledger()).balance).toBe(-1000);
      const approveSettlement = 'company/me/employee-settlements/' + settlement.id + '/approve';
      expect((await accountant.api.post(approveSettlement, {}, true)).status).toBe(403);
      const approvalKey = randomUUID();
      const approved = ok(await head.api.post(approveSettlement, {}, approvalKey), 'head approves settlement').body;
      expect(approved.balanceHalalas).toBe(0);
      const repeated = await head.api.post(approveSettlement, {}, approvalKey);
      expect([200, 409]).toContain(repeated.status);
      if (repeated.status === 200) expect(repeated.body.ref).toBe(approved.ref);
      const settled = await ledger();
      expect(settled).toMatchObject({ balance: 0, movementCount: 2, totalDebit: 1000, totalCredit: 1000 });
      expect(settled.movements.map((movement: { ref: string }) => movement.ref).sort()).toEqual([approved.ref, final.movements[0].ref].sort());
      expect(await custody()).toBe(initial + 260);
      expect(await personal()).toBe(startingSalesCash);

      await new CompanyShell(page).go('Employee Accounts', 'كشف حساب الموظفين');
      await page.getByRole('button').filter({ has: page.getByText(settled.employee.name, { exact: true }) }).click();
      await page.getByTestId('tab-emp-dues').click();
      const [workbook] = await Promise.all([
        page.waitForEvent('download'), page.getByRole('button', { name: 'Excel', exact: true }).click(),
      ]);
      const parser = fileURLToPath(new URL('../scripts/read-statement-xlsx.py', import.meta.url));
      const rows: string[][] = JSON.parse(execFileSync('python3', [parser, await workbook.path()], { encoding: 'utf8' }));
      expect(rows).toHaveLength(4);
      expect(rows.slice(1, -1).map(row => row[1]).sort()).toEqual([approved.ref, final.movements[0].ref].sort());
      expect(rows.slice(1, -1).map(row => Number(row[5]))).toEqual([10, 10]);
      expect(rows.at(-1)?.[3]).toBe('الرصيد الختامي');
      expect(rows.at(-1)?.[6]).toBe('0.00');
      await info.attach('workflow-evidence', { contentType: 'application/json', body: JSON.stringify({
        scenarioId: 'CUSTODY-EXP-LIABILITY', companyId: env.companyId, branchId: env.branchId,
        ownerId: owner.user.id, accountantId: accountant.user.id, managerId: branch.user.id,
        cashierId: clerk.user.id, employeeId: fixture.liabilityEmployeeId, funding, reference, expenseId: paid.id,
        operationId: op!.id, sourceShiftId: shift!.id, movementRef: final.movements[0].ref,
        initialCustodyHalalas: initial * 100, finalCustodyHalalas: (initial + 260) * 100,
        expenseHalalas: 4000, liabilityHalalas: 1000, settlementId: settlement.id, settlementRef: approved.ref,
        headId: head.user.id, finalEmployeeHalalas: settled.balance, workbookClosingSar: rows.at(-1)?.[6],
      }) });
    });
  } finally {
    await logoutMobile(peer, 'branch-manager');
    await logoutMobile(foreign, 'branch-manager');
    await logoutMobile(owner, 'brand-owner');
    await releaseActors();
  }
});
