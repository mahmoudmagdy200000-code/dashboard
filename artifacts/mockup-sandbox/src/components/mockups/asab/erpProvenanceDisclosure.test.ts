import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = dirname(fileURLToPath(import.meta.url));
const read = (path: string) => readFileSync(resolve(root, path), "utf8");

test("ERP screens distinguish ASSAB export records from external ERP confirmation", () => {
  const headErp = read("_pages/head/HeadERP.tsx");
  assert.match(
    headErp,
    /The mock connector records export batches in ASSAB\. It does not confirm import into an external ERP\./,
  );
  assert.match(
    headErp,
    /الموصل التجريبي يسجل دفعات التصدير داخل ASSAB ولا يؤكد استيرادها إلى نظام ERP خارجي\./,
  );

  const activeStatusFiles = [
    "_pages/head/HeadERP.tsx",
    "_pages/head/HeadApproved.tsx",
    "_pages/head/HeadDashboard.tsx",
    "_pages/head/HeadModuleRecords.tsx",
    "_pages/head/ModuleAggregationGrid.tsx",
    "_pages/head/OwnerReportsPage.tsx",
    "_pages/admin/AdminERP.tsx",
    "ERPExportScreen.tsx",
    "HeadAccountantDashboard.tsx",
    "_pages/accountant/AccSalesDetail.tsx",
    "_shared/auditTrail.tsx",
    "_shared/displayConfig.ts",
    "_shared/PipelineOverview.tsx",
    "CompanyDashboard.tsx",
    "ASABPrototype.tsx",
  ];
  const falseClaims = [
    /Imported ERP Reports/i,
    /imported from ERP/i,
    /Posted Successfully!/i,
    /sent to ERP/i,
    /posted in ERP/i,
    /Posted to ERP/i,
    /ERP-Approved Amounts/i,
    /Approved ERP data only/i,
    /ERP Verified Data/i,
    /ERP connected and active/i,
    /Ready to Send to ERP/i,
    /Confirm (?:& )?Send to ERP/i,
    /exported to ERP/i,
    /تقارير ERP المُستوردة/,
    /مُرحَّل لـ ERP/,
    /تم التصدير لـ ERP/,
    /نظام ERP متصل ونشط/,
    /جاهز للإرسال لـ ERP/,
    /تأكيد الإرسال/,
    /تأكيد وإرسال للـ ERP/,
    /تم الترحيل بنجاح/,
    /مُعتمدة في ERP/,
  ];

  for (const path of activeStatusFiles) {
    const source = read(path);
    for (const claim of falseClaims) {
      assert.equal(claim.test(source), false, `${path} must not imply external import confirmation (${claim})`);
    }
  }

  assert.match(headErp, /useRetryERPBatch/);
  assert.match(headErp, /useDownloadERPBatch/);
  assert.match(headErp, /markErpPosted/);
});
