import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import registry from '../../traceability/scenarios.json';
import { expect, test } from '@playwright/test';
import { Blocked, Runtime } from '../../src/acceptance/runtime';
import { approvePurchaseOrder, createPurchaseCatalog, dashboardNavigation, dashboardShift } from '../../src/acceptance/dashboard';
import { approveWorkday, balancedShift, branchBalance, closeWorkday, custodyFunding, employeeSettlement, expenseInvoices, expensePreApproval, quickCashExpense } from '../../src/acceptance/finance';
import { approveDailyCount, correctDailyCount, importConsumption, inventoryTransfer, wasteFinalApproval } from '../../src/acceptance/inventory';

type Case = { id: string; cycle: string; layer: string; execution: 'AUTO' | 'MANUAL' | 'DECISION' | 'DEFERRED'; description: string };
type Result = Case & { rule: string; status: 'PASS' | 'FAIL' | 'BLOCKED' | 'NOT_RUN'; notes?: string; evidence?: unknown };
const cases: Case[] = JSON.parse(readFileSync('references/cases.json', 'utf8'));
type Job = { run: (rt: Runtime) => Promise<unknown>; dependencies?: string[]; read?: boolean };

const jobs: Record<string, Job> = {
  'PRE-01': { read: true, run: async rt => {
    await rt.checkBranch();
    const m = await rt.mobile('managerA');
    return { managerId: m.user.id, branchId: rt.cfg.branchAId, branchBalanceHalalas: await branchBalance(rt) };
  } },
  'WEB-01': { read: true, run: dashboardNavigation, dependencies: ['PRE-01'] },
  'SHIFT-01': { run: balancedShift, dependencies: ['PRE-01'] },
  'CASH-DAY-01': { run: closeWorkday, dependencies: ['SHIFT-01'] },
  'WEB-02': { run: dashboardShift, dependencies: ['CASH-DAY-01'] },
  'SALES-01': { run: approveWorkday, dependencies: ['CASH-DAY-01'] },
  'CUSTODY-01': { run: custodyFunding, dependencies: ['PRE-01'] },
  'EXP-01': { run: quickCashExpense, dependencies: ['CUSTODY-01'] },
  'EXP-02': { run: expensePreApproval, dependencies: ['CUSTODY-01'] },
  'EXP-03': { run: expenseInvoices, dependencies: ['EXP-01'] },
  'EMP-01': { run: employeeSettlement, dependencies: ['PRE-01'] },
  'INV-01': { run: approveDailyCount, dependencies: ['PRE-01'] },
  'WASTE-01': { run: wasteFinalApproval, dependencies: ['INV-01'] },
  'INV-02': { run: importConsumption, dependencies: ['INV-01'] },
  'INV-03': { run: correctDailyCount, dependencies: ['INV-01'] },
  'TRF-01': { run: inventoryTransfer, dependencies: ['PRE-01'] },
  'PUR-00': { run: createPurchaseCatalog, dependencies: ['PRE-01'] },
  'PUR-01': { run: approvePurchaseOrder, dependencies: ['PRE-01'] },
};

function report(rt: Runtime, results: Result[], complete: boolean, resume: boolean, shiftCheck: boolean) {
  const scope = resume ? 'purchase-resume' : shiftCheck ? 'shift-review-check' : rt.write ? 'all-automated' : 'read-only';
  const targetedCases = resume ? ['PRE-01', 'PUR-01'] : shiftCheck ? ['PRE-01', 'SHIFT-01', 'CASH-DAY-01', 'WEB-02'] : null;
  const automated = results.filter(x => x.execution === 'AUTO' && (targetedCases ?
    targetedCases.includes(x.id) : rt.write || jobs[x.id]?.read));
  const summary = {
    scope, complete, suiteVersion: '0.2.0',
    status: !complete ? 'IN_PROGRESS' : automated.some(x => x.status === 'FAIL') ? 'AUTOMATION_FAILED' :
      automated.some(x => x.status !== 'PASS') ? 'BLOCKED' : 'AUTOMATED_SCOPE_PASSED',
    release: rt.release, businessDate: rt.date, label: rt.label, syntheticBranchId: rt.cfg.branchAId,
    count: { pass: results.filter(x => x.status === 'PASS').length, failed: results.filter(x => x.status === 'FAIL').length,
      blocked: results.filter(x => x.status === 'BLOCKED').length, notRun: results.filter(x => x.status === 'NOT_RUN').length },
    refs: rt.refs,
    cases: results,
  };
  writeFileSync(join(rt.output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  const table = results.map(x => `| ${x.id} | ${x.cycle} | ${x.layer} | ${x.status} | ${(x.notes ?? x.description).replace(/\|/g, '/')} |`);
  writeFileSync(join(rt.output, 'summary.md'), [
    '# قبول ASSAB على Staging', '',
    `**${summary.status}** · ${rt.date} · ${scope} · ${rt.label}`, '',
    `Backend \`${rt.release.backend.sha}\` · Dashboard \`${rt.release.dashboard.sha}\``, '',
    `PASS ${summary.count.pass} · FAIL ${summary.count.failed} · BLOCKED ${summary.count.blocked} · NOT_RUN ${summary.count.notRun}`, '',
    '| الحالة | الدورة | السطح | النتيجة | الدليل أو السبب |',
    '|---|---|---|---|---|', ...table, '',
    'تفاصيل الأرقام ومعرفات سجلات التجربة في summary.json وreferences.json عند توليد سجلات.', '',
    'إغلاق القبول يتطلب أدلة الحالات المعلقة وتجربة الموبايل على جهاز بالحزمة المعتمدة.',
    '',
  ].join('\n'));
  return summary.status;
}

test('ASSAB business acceptance on staging', async () => {
  const rt = new Runtime();
  const resume = process.env.ASSAB_UAT_PURCHASE_RESUME === 'true';
  const shiftCheck = process.env.ASSAB_UAT_SHIFT_REVIEW_CHECK === 'true';
  const targetedCases = resume ? ['PRE-01', 'PUR-01'] : shiftCheck ? ['PRE-01', 'SHIFT-01', 'CASH-DAY-01', 'WEB-02'] : null;
  const result: Result[] = cases.map(item => ({ ...item, rule: registry.find(row => row.id === item.id)!.rule, status: 'NOT_RUN' }));
  report(rt, result, false, resume, shiftCheck);
  try {
    for (const row of result) {
      const job = jobs[row.id];
      if (!job) {
        row.notes = row.execution === 'DECISION' ? 'Awaiting the recorded business decision.' :
          row.execution === 'DEFERRED' ? 'Pending implementation and staging release.' :
          'Requires the evidence specified in the manual acceptance matrix.';
        continue;
      }
      if ((targetedCases && !targetedCases.includes(row.id)) || (!rt.write && !job.read)) {
        row.notes = 'Outside this run scope.';
        continue;
      }
      await test.step(row.id, async () => {
        try {
          const prerequisites = job.dependencies ?? [];
          if (prerequisites.some(id => result.find(x => x.id === id)?.status !== 'PASS')) {
            throw new Blocked(`Prerequisite did not pass (${prerequisites.join(', ')}).`);
          }
          row.evidence = await job.run(rt);
          row.status = 'PASS';
        } catch (error) {
          row.status = error instanceof Blocked ? 'BLOCKED' : 'FAIL';
          const safe = error instanceof Error ? error.message.split('\n')[0] ?? '' : '';
          row.notes = error instanceof Blocked ? safe :
            /returned HTTP [0-9]{3}|^A numeric amount|^A valid synthetic|response is JSON|^Consumption (COMPLETE|PARTIAL) preview rejected/.test(safe)
              ? safe.slice(0, 190) : 'A functional assertion or browser step failed. See the last recorded synthetic references and test definitions.';
        }
        report(rt, result, false, resume, shiftCheck);
      });
      // An uncertain financial write must be reconciled before any further mutation.
      if (rt.write && !job.read && row.status !== 'PASS') break;
    }
  } finally {
    await rt.close();
  }
  const status = report(rt, result, true, resume, shiftCheck);
  expect(status, 'See summary.md for each result and unresolved prerequisites').toBe('AUTOMATED_SCOPE_PASSED');
});
