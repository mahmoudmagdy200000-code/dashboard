import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { GlobalWindow } from "happy-dom";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { HeadERP } from "./_pages/head/HeadERP.tsx";
import type { Op, PageProps } from "./_shared/types";
import { getLocalDateString } from "./headReviewGuards";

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

test("ERP batch history count follows recorded operations when module filters change", async () => {
  const win = new GlobalWindow({ url: "http://localhost:3000" });
  const installedGlobals = Object.assign(globalThis, {
    window: win,
    document: win.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const container = win.document.createElement("div");
  win.document.body.append(container);
  const root = createRoot(container as unknown as HTMLElement);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });

  const purchase: Op = {
    id: "purchase",
    branch: "North",
    moduleKey: "purchases",
    moduleLabel: "Purchases",
    amount: 50,
    operationDate: getLocalDateString(),
    timeAgo: "",
    match: "exact",
    attachments: 0,
    status: "final-approved",
    origin: "procurement",
  };
  const sale: Op = { ...purchase, id: "sale", moduleKey: "sales", moduleLabel: "Sales" };
  const priorSale: Op = { ...sale, id: "recorded-sale", erpPosted: true, erpBatchId: "batch-1" };
  const noop = () => {};
  const props: PageProps = {
    detailId: null,
    ops: [],
    navigate: noop,
    setModal: noop,
    setDetailId: noop,
    approveOp: noop,
    rejectOp: noop,
    finalApproveOp: noop,
    bulkApprove: noop,
  };
  const render = (ops: Op[]) => act(() => root.render(
    React.createElement(QueryClientProvider, { client }, React.createElement(HeadERP, { ...props, ops })),
  ));
  const recordedLabel = "عملية مدرجة في دفعات ASSAB سابقة";

  try {
    await render([purchase, sale]);
    const purchaseFilter = [...container.querySelectorAll("label")].find(label => label.textContent === "المشتريات");
    assert.ok(purchaseFilter);
    const radio = purchaseFilter.querySelector("input");
    assert.ok(radio);
    await act(() => radio.click());
    assert.match(container.textContent, /1تنتظر تسجيل دفعة ASSAB/);
    assert.ok(!container.textContent.includes(recordedLabel), "Filtering out sales must not count them as recorded");

    await render([purchase, sale, priorSale]);
    assert.match(container.textContent, /1تنتظر تسجيل دفعة ASSAB/);
    assert.ok(container.textContent.includes(`✓ 1 ${recordedLabel}`));
  } finally {
    await act(() => root.unmount());
    client.clear();
    await win.happyDOM.close();
    Reflect.deleteProperty(installedGlobals, "window");
    Reflect.deleteProperty(installedGlobals, "document");
    Reflect.deleteProperty(installedGlobals, "IS_REACT_ACT_ENVIRONMENT");
  }
});
