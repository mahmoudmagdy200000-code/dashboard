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
import { queryKeys } from "../../../api/queries/keys";
import { fmtAmt } from "./_shared/formatters";
import { api } from "../../../api/client";

const rootDir = dirname(fileURLToPath(import.meta.url));
const read = (path: string) => readFileSync(resolve(rootDir, path), "utf8");

test("G07: HeadERP does not default missing batch status to exported and ASABPrototype only stamps exported batches", () => {
  const headErp = read("_pages/head/HeadERP.tsx");
  assert.equal(/h\.status\s*\?\?\s*["']exported["']/.test(headErp), false, "missing status must not default to exported");
  assert.match(headErp, /h\.status\s*\?\?\s*["']unknown["']/);

  const proto = read("ASABPrototype.tsx");
  assert.match(proto, /exportedOpBatch/);
  assert.match(proto, /st !== "exported" && st !== "success" && st !== "completed"/);
});

test("G07: HeadERP displays actual batch IDs and statuses from API and surfaces partial failure per batch", async () => {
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
  const originalAdapter = api.defaults.adapter;
  let retryRequests = 0;
  api.defaults.adapter = async config => {
    const batchId = config.url?.match(/\/erp\/batches\/([^/]+)\/retry$/)?.[1];
    assert.ok(batchId, `Unexpected request while testing retry: ${config.url}`);
    retryRequests++;
    return {
      data: { id: "uuid-2", batchId, status: "exported", moduleKey: "purchases", operationCount: 1, totalAmount: 200000, createdAt: "2026-12-13T07:01:00Z" },
      status: 200,
      statusText: "OK",
      headers: {},
      config,
    };
  };

  client.setQueryData(queryKeys.platformErpPreflight, {
    checks: [{ ok: true, labelAr: "جاهز", labelEn: "Ready" }],
    canProceed: true,
    warningCount: 0,
  });
  const firstPage = [
    {
      id: "uuid-1",
      batchId: "EXP-2026-12-13-001",
      moduleKey: "sales",
      status: "exported",
      operationCount: 1,
      totalAmount: 10926,
      totalAmountHalalas: 10926,
      createdAt: "2026-12-13T07:00:00Z",
    },
    {
      id: "uuid-2",
      batchId: "EXP-2026-12-13-002",
      moduleKey: "purchases",
      status: "failed",
      operationCount: 1,
      totalAmount: -5025,
      totalAmountHalalas: -5025,
      createdAt: "2026-12-13T07:01:00Z",
    },
    {
      id: "uuid-3",
      batchId: "EXP-2026-12-13-003",
      moduleKey: "expenses",
      status: undefined,
      operationCount: 1,
      totalAmount: 1,
      totalAmountHalalas: 1,
      createdAt: "2026-12-13T07:02:00Z",
    },
    ...Array.from({ length: 17 }, (_, index) => ({
      id: `uuid-${index + 4}`,
      batchId: `EXP-2026-12-13-${String(index + 4).padStart(3, "0")}`,
      moduleKey: "sales",
      status: "exported",
      operationCount: 1,
      totalAmount: 10926,
      totalAmountHalalas: 10926,
      createdAt: `2026-12-13T07:${String(index + 3).padStart(2, "0")}:00Z`,
    })),
  ];
  client.setQueryData(queryKeys.platformErpBatches({ page: 1, pageSize: 20 }), {
    data: firstPage,
    meta: { page: 1, pageSize: 20, total: 21, totalPages: 2 },
  });
  client.setQueryData(queryKeys.platformErpBatches({ page: 2, pageSize: 20 }), {
    data: [{
      id: "uuid-21",
      batchId: "EXP-2026-12-13-021",
      moduleKey: "sales",
      status: "exported",
      operationCount: 1,
      totalAmount: -5025,
      totalAmountHalalas: -5025,
      createdAt: "2026-12-13T08:00:00Z",
    }],
    meta: { page: 2, pageSize: 20, total: 21, totalPages: 2 },
  });
  client.setQueryData(queryKeys.platformErpBatchStatus("EXP-2026-12-13-021"), {
    id: "uuid-21",
    batchId: "EXP-2026-12-13-021",
    moduleKey: "sales",
    status: "exported",
    operationCount: 1,
    totalAmount: -5025,
    totalAmountHalalas: -5025,
    operationIds: ["op-21"],
    createdAt: "2026-12-13T08:00:00Z",
  });

  const today = getLocalDateString();
  const salesOp: Op = {
    id: "op-sales-1",
    branch: "North",
    moduleKey: "sales",
    moduleLabel: "Sales",
    amount: 1000,
    operationDate: today,
    timeAgo: "",
    match: "exact",
    attachments: 0,
    status: "final-approved",
    origin: "mobile",
  };
  const purchaseOp: Op = {
    ...salesOp,
    id: "op-purch-1",
    moduleKey: "purchases",
    moduleLabel: "Purchases",
    amount: 2000,
  };

  const noop = () => {};
  const props: PageProps = {
    detailId: null,
    ops: [salesOp, purchaseOp],
    navigate: noop,
    setModal: noop,
    setDetailId: noop,
    approveOp: noop,
    rejectOp: noop,
    finalApproveOp: noop,
    bulkApprove: noop,
    markErpPosted: async () => ({
      batchId: "EXP-2026-12-13-001",
      batches: [
        {
          id: "uuid-1",
          batchId: "EXP-2026-12-13-001",
          moduleKey: "sales",
          status: "exported",
          operationCount: 1,
          operationIds: ["op-sales-1"],
          createdAt: "2026-12-13T07:00:00Z",
        },
        {
          id: "uuid-2",
          batchId: "EXP-2026-12-13-002",
          moduleKey: "purchases",
          status: "failed",
          operationCount: 1,
          operationIds: ["op-purch-1"],
          createdAt: "2026-12-13T07:01:00Z",
        },
      ],
    }),
  };

  try {
    await act(() => root.render(
      React.createElement(QueryClientProvider, { client }, React.createElement(HeadERP, props)),
    ));

    const text = container.textContent ?? "";
    assert.ok(text.includes("EXP-2026-12-13-001"));
    assert.ok(text.includes("EXP-2026-12-13-002"));
    assert.ok(text.includes("EXP-2026-12-13-003"));
    assert.ok(text.includes("حالة غير معروفة"), "Missing status must render as unknown, never exported");
    assert.ok(text.includes(fmtAmt(109.26, "ar")), "Batch totals must preserve halalas and display two decimals");
    assert.ok(text.includes(fmtAmt(-50.25, "ar")), "Negative batch totals must retain their sign");
    assert.ok(text.includes(fmtAmt(0.01, "ar")), "A single halala must remain visible");
    assert.ok([...container.querySelectorAll("button")].some(b => b.textContent?.includes("الأقدم")), "Older batch page must be reachable");

    const previewBtn = [...container.querySelectorAll("button")].find(b => b.textContent?.includes("معاينة البيانات"));
    assert.ok(previewBtn, "Preview button must be present");
    await act(async () => { previewBtn.click(); });

    const confirmBtn = [...container.querySelectorAll("button")].find(b => b.textContent?.includes("تأكيد وتسجيل الدفعة"));
    assert.ok(confirmBtn, "Confirm button must be present");
    await act(async () => { confirmBtn.click(); });

    const step2Text = container.textContent ?? "";
    assert.ok(step2Text.includes("تم تسجيل بعض الدفعات وفشل بعضها"), "Mixed success/failure must not claim full success");
    assert.ok(step2Text.includes("EXP-2026-12-13-001"));
    assert.ok(step2Text.includes("EXP-2026-12-13-002"));
    const retryButtons = [...container.querySelectorAll("button")].filter(b => b.textContent?.includes("إعادة المحاولة") || b.title === "إعادة المحاولة");
    assert.equal(retryButtons.length, 2, "Only failed batches (1 in log + 1 in step2 result) should have retry buttons");
    const stepTwoRetry = retryButtons.find(button => button.textContent?.trim() === "إعادة المحاولة");
    assert.ok(stepTwoRetry, "The failed result batch must be retryable");
    await act(async () => { stepTwoRetry.click(); await new Promise(resolve => setTimeout(resolve, 0)); });
    assert.equal(retryRequests, 1, "The retry action must call the persisted batch retry endpoint once");
    assert.ok((container.textContent ?? "").includes("تم التصدير"), "A successful retry must update its local status");
    assert.equal((container.textContent ?? "").includes("تم تسجيل بعض الدفعات وفشل بعضها"), false, "The stale partial-failure summary must clear after success");
    assert.equal([...container.querySelectorAll("button")].filter(button => button.textContent?.trim() === "إعادة المحاولة").length, 0, "A successful batch must lose its retry action");

    const olderButton = [...container.querySelectorAll("button")].find(b => b.textContent?.includes("الأقدم"));
    assert.ok(olderButton);
    await act(async () => { olderButton.click(); });
    assert.ok((container.textContent ?? "").includes("EXP-2026-12-13-021"), "The 21st batch must appear on the older page");

    const openBatch = [...container.querySelectorAll("button")].find(b => b.textContent?.includes("فتح"));
    assert.ok(openBatch, "A historical batch must be openable");
    await act(async () => { openBatch.click(); });
    for (let attempt = 0; attempt < 100 && !container.textContent?.includes("op-21"); attempt++) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    }
    assert.ok((container.textContent ?? "").includes("op-21"), "Batch details must expose the operation membership");
    const backToList = [...container.querySelectorAll("button")].find(b => b.textContent?.includes("العودة إلى قائمة الدفعات"));
    assert.ok(backToList, "Batch details must provide return navigation");
    await act(async () => { backToList.click(); });
    assert.ok((container.textContent ?? "").includes("EXP-2026-12-13-021"));
  } finally {
    api.defaults.adapter = originalAdapter;
    await act(() => root.unmount());
    client.clear();
    await win.happyDOM.close();
    Reflect.deleteProperty(installedGlobals, "window");
    Reflect.deleteProperty(installedGlobals, "document");
    Reflect.deleteProperty(installedGlobals, "IS_REACT_ACT_ENVIRONMENT");
  }
});

test("G09: HeadERP sends page filters and opens details through the implemented batch status route", async () => {
  const win = new GlobalWindow({ url: "http://localhost:3000" });
  const installedGlobals = Object.assign(globalThis, {
    window: win,
    document: win.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const container = win.document.createElement("div");
  win.document.body.append(container);
  const root = createRoot(container as unknown as HTMLElement);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const originalAdapter = api.defaults.adapter;
  const requests: Array<{ url: string; params: Record<string, unknown> }> = [];
  const firstPage = Array.from({ length: 20 }, (_, index) => ({
    id: `uuid-${String(index + 1).padStart(2, "0")}`,
    batchId: `G09-${String(index + 1).padStart(3, "0")}`,
    moduleKey: "sales",
    status: "exported",
    operationCount: 1,
    totalAmount: 10926,
    totalAmountHalalas: 10926,
    operationIds: [`op-${index + 1}`],
    createdAt: "2026-12-13T07:00:00Z",
  }));
  const secondPage = [{
    id: "uuid-21",
    batchId: "G09-021",
    moduleKey: "sales",
    status: "exported",
    operationCount: 1,
    totalAmount: -5025,
    totalAmountHalalas: -5025,
    operationIds: ["op-21"],
    createdAt: "2026-12-13T07:00:00Z",
  }];
  api.defaults.adapter = async config => {
    const url = config.url ?? "";
    const params = (config.params ?? {}) as Record<string, unknown>;
    requests.push({ url, params });
    let data: unknown = {};
    if (url === "/head/erp/eligible-operations") data = { data: [] };
    if (url === "/head/erp/preflight") data = { checks: [], canProceed: false, warningCount: 0 };
    if (url === "/head/erp/batches") {
      const page = Number(params.page ?? 1);
      data = {
        data: page === 1 ? firstPage : secondPage,
        meta: { page, pageSize: 20, total: 21, totalPages: 2 },
      };
    }
    if (url === "/erp/batches/G09-021/status") data = { ...secondPage[0] };
    return { data, status: 200, statusText: "OK", headers: {}, config };
  };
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
    markErpPosted: async () => ({}),
  };
  const flush = async () => {
    for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 0));
  };

  try {
    await act(async () => { root.render(React.createElement(QueryClientProvider, { client }, React.createElement(HeadERP, props))); await flush(); });
    const changeFilter = async (selector: string, value: string) => {
      const control = container.querySelector(selector) as HTMLInputElement | HTMLSelectElement | null;
      assert.ok(control, `Expected filter control ${selector}`);
      await act(async () => {
        const prototype = control.tagName === "SELECT" ? win.HTMLSelectElement.prototype : win.HTMLInputElement.prototype;
        const setValue = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
        assert.ok(setValue, `Expected a native value setter for ${selector}`);
        setValue.call(control, value);
        control.dispatchEvent(new win.Event("input", { bubbles: true }));
        control.dispatchEvent(new win.Event("change", { bubbles: true }));
        await flush();
      });
    };
    const waitForFilteredPage = async (page: number) => {
      for (let attempt = 0; attempt < 100; attempt++) {
        const matching = [...requests].reverse().find(request =>
          request.url === "/head/erp/batches"
          && Number(request.params.page) === page
          && Number(request.params.pageSize) === 20
          && request.params.moduleKey === "sales"
          && request.params.status === "exported"
          && request.params.dateFrom === "2026-12-13"
          && request.params.dateTo === "2026-12-13",
        );
        if (matching) return matching;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.fail(`Timed out waiting for filtered ERP batch page ${page} request`);
    };
    await changeFilter('select[aria-label="موديول الدفعة"]', "sales");
    await changeFilter('select[aria-label="حالة الدفعة"]', "exported");
    await changeFilter('input[aria-label="تاريخ البداية"]', "2026-12-13");
    await changeFilter('input[aria-label="تاريخ النهاية"]', "2026-12-13");
    const filteredPageOne = await waitForFilteredPage(1);
    assert.deepEqual(filteredPageOne.params, {
      page: 1, pageSize: 20, moduleKey: "sales", status: "exported", dateFrom: "2026-12-13", dateTo: "2026-12-13",
    }, "The first page request must carry all selected filters");
    const olderButton = [...container.querySelectorAll("button")].find(button => button.textContent?.includes("الأقدم"));
    assert.ok(olderButton);
    await act(async () => { olderButton.click(); await flush(); });
    assert.ok((container.textContent ?? "").includes("G09-021"));
    const filteredPageTwo = await waitForFilteredPage(2);
    assert.deepEqual(filteredPageTwo.params, {
      page: 2, pageSize: 20, moduleKey: "sales", status: "exported", dateFrom: "2026-12-13", dateTo: "2026-12-13",
    }, "Changing pages must preserve the selected filters");
    const openButton = [...container.querySelectorAll("button")].find(button => button.textContent?.includes("فتح"));
    assert.ok(openButton);
    await act(async () => { openButton.click(); await flush(); });
    assert.ok(requests.some(request => request.url === "/erp/batches/G09-021/status"), "Details must use the real shared status route");
    assert.ok((container.textContent ?? "").includes("op-21"));
    const returnButton = [...container.querySelectorAll("button")].find(button => button.textContent?.includes("العودة إلى قائمة الدفعات"));
    assert.ok(returnButton);
    await act(async () => { returnButton.click(); });
    assert.ok((container.textContent ?? "").includes("G09-021"), "Returning from details must preserve the current page and filters");
    const moduleFilter = container.querySelector('select[aria-label="موديول الدفعة"]') as HTMLSelectElement | null;
    assert.equal(moduleFilter?.value, "sales");
  } finally {
    api.defaults.adapter = originalAdapter;
    await act(() => root.unmount());
    client.clear();
    await win.happyDOM.close();
    Reflect.deleteProperty(installedGlobals, "window");
    Reflect.deleteProperty(installedGlobals, "document");
    Reflect.deleteProperty(installedGlobals, "IS_REACT_ACT_ENVIRONMENT");
  }
});
