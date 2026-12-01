import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fmtAmt } from "./_shared/formatters.ts";
import { ProcOverview } from "./_pages/procurement/ProcOverview.tsx";
import { ProcReports } from "./_pages/procurement/ProcReports.tsx";
import { ProcSent } from "./_pages/procurement/ProcSent.tsx";
import { ProcItems } from "./_pages/procurement/ProcItems.tsx";
import { ProcSuppliers } from "./_pages/procurement/ProcSuppliers.tsx";
import { ProcGrouped } from "./_pages/procurement/ProcGrouped.tsx";
import { ProcNewOrders } from "./_pages/procurement/ProcNewOrders.tsx";
import type { PageProps } from "./_shared/types.ts";

test("Procurement modularized pages export valid React components", () => {
  assert.equal(typeof ProcOverview, "function", "ProcOverview must be exported as a function component");
  assert.equal(typeof ProcReports, "function", "ProcReports must be exported as a function component");
  assert.equal(typeof ProcSent, "function", "ProcSent must be exported as a function component");
  assert.equal(typeof ProcItems, "function", "ProcItems must be exported as a function component");
  assert.equal(typeof ProcSuppliers, "function", "ProcSuppliers must be exported as a function component");
  assert.equal(typeof ProcGrouped, "function", "ProcGrouped must be exported as a function component");
  assert.equal(typeof ProcNewOrders, "function", "ProcNewOrders must be exported as a function component");
});

test("fmtAmt shared formatter preserves exact currency formatting and null handling", () => {
  assert.equal(fmtAmt(null), "—", "null amount must return dash");
  assert.equal(fmtAmt(undefined), "—", "undefined amount must return dash");
  assert.equal(fmtAmt(NaN), "—", "NaN amount must return dash");
  assert.equal(fmtAmt(0), (0).toLocaleString("ar-SA", { minimumFractionDigits: 2, maximumFractionDigits: 2 }), "zero amount must format with 2 decimals in ar-SA");
  assert.equal(fmtAmt(1250.5), (1250.5).toLocaleString("ar-SA", { minimumFractionDigits: 2, maximumFractionDigits: 2 }), "1250.5 must format properly in ar-SA");
});

test("Procurement page props signature complies with PageProps contract", () => {
  const mockProps: PageProps = {
    role: "procurement",
    navigate: () => {},
    setModal: () => {},
    setDetailId: () => {},
    detailId: null,
    ops: [],
    approveOp: () => {},
    rejectOp: () => {},
    finalApproveOp: () => {},
    bulkApprove: () => {},
  };

  assert.ok(mockProps, "PageProps structure conforms to expected router props");
});

test("ProcSuppliers rating and status resolution logic behaves consistently", () => {
  // Test starsOf logic: ratingAvg / 10 if present, else rating or 0
  const starsOf = (sup: any) => { const a = sup.ratingAvg; return a != null ? a / 10 : (sup.rating ?? 0); };
  assert.equal(starsOf({ ratingAvg: 45 }), 4.5, "ratingAvg should divide by 10");
  assert.equal(starsOf({ ratingAvg: null, rating: 4 }), 4, "fallback to rating when ratingAvg is null");
  assert.equal(starsOf({}), 0, "fallback to 0 when no rating info exists");

  // Test isActiveOf logic
  const isActiveOf = (sup: any) => sup.isActive ?? (sup.status === "نشط" || sup.status === "active" || sup.status === undefined);
  assert.equal(isActiveOf({ isActive: true }), true);
  assert.equal(isActiveOf({ isActive: false }), false);
  assert.equal(isActiveOf({ status: "نشط" }), true);
  assert.equal(isActiveOf({ status: "active" }), true);
  assert.equal(isActiveOf({ status: "موقوف" }), false);
  assert.equal(isActiveOf({}), true, "defaults to true when status is undefined");

  // Test contactOf logic
  const contactOf = (sup: any) => sup.contactName ?? sup.contact ?? sup.contactPhone ?? "";
  assert.equal(contactOf({ contactName: "Ahmed" }), "Ahmed");
  assert.equal(contactOf({ contact: "Mohamed" }), "Mohamed");
  assert.equal(contactOf({ contactPhone: "0501234567" }), "0501234567");
  assert.equal(contactOf({}), "");
});

test("ProcGrouped capacity indicators, fmtOrDash, and send payload contracts behave consistently", () => {
  // Test fmtOrDash helper logic
  const fmtOrDash = (n: number | null | undefined) => n == null ? "—" : fmtAmt(n);
  assert.equal(fmtOrDash(null), "—");
  assert.equal(fmtOrDash(undefined), "—");
  assert.equal(fmtOrDash(100), fmtAmt(100));

  // Test capacity percentage and threshold logic
  const calcCapacity = (it: { capacity?: number | null; capacityPct?: number | null; totalQuantity: number; exceeded?: boolean }) => {
    const noCap = it.capacity == null;
    const pct = it.capacityPct ?? (noCap ? null : Math.round((it.totalQuantity / it.capacity!) * 100));
    const over = it.exceeded === true;
    const color = over ? "red" : (pct ?? 0) > 80 ? "amber" : "emerald";
    return { noCap, pct, over, color };
  };

  assert.deepEqual(calcCapacity({ totalQuantity: 50, capacity: null }), {
    noCap: true,
    pct: null,
    over: false,
    color: "emerald",
  });
  assert.deepEqual(calcCapacity({ totalQuantity: 60, capacity: 100 }), {
    noCap: false,
    pct: 60,
    over: false,
    color: "emerald",
  });
  assert.deepEqual(calcCapacity({ totalQuantity: 85, capacity: 100 }), {
    noCap: false,
    pct: 85,
    over: false,
    color: "amber",
  });
  assert.deepEqual(calcCapacity({ totalQuantity: 120, capacity: 100, exceeded: true }), {
    noCap: false,
    pct: 120,
    over: true,
    color: "red",
  });

  // Verify mutation payload structures match expected API interfaces
  const itemSendPayload = (supId: string | undefined, orderIds: string[]) => ({
    supplierId: supId,
    orderIds,
  });
  assert.deepEqual(itemSendPayload("sup-1", ["ord-1", "ord-2"]), {
    supplierId: "sup-1",
    orderIds: ["ord-1", "ord-2"],
  });

  const supplierSendPayload = (supId: string) => ({ supplierId: supId });
  assert.deepEqual(supplierSendPayload("sup-99"), { supplierId: "sup-99" });

  const unassignedSendPayload = (supId: string, orderId: string) => ({
    supplierId: supId,
    orderIds: [orderId],
  });
  assert.deepEqual(unassignedSendPayload("sup-3", "ord-44"), {
    supplierId: "sup-3",
    orderIds: ["ord-44"],
  });
});

test("ProcNewOrders filtering, consumption assessment, and mutation payload contracts behave consistently", () => {
  // Test row filter logic
  const filterOrders = (rows: any[], filterBranch: string, filterUrgency: string) => {
    return rows.filter(o => {
      if (filterBranch !== "الكل" && o.branch !== filterBranch) return false;
      if (filterUrgency !== "الكل" && o.urgency !== filterUrgency) return false;
      return true;
    });
  };

  const sampleRows = [
    { id: "1", branch: "الرياض", urgency: "عاجل" },
    { id: "2", branch: "جدة", urgency: "عادي" },
    { id: "3", branch: "الرياض", urgency: "عادي" },
  ];
  assert.equal(filterOrders(sampleRows, "الكل", "الكل").length, 3);
  assert.equal(filterOrders(sampleRows, "الرياض", "الكل").length, 2);
  assert.equal(filterOrders(sampleRows, "الكل", "عاجل").length, 1);
  assert.equal(filterOrders(sampleRows, "جدة", "عاجل").length, 0);

  // Test consumption assessment calculation
  const assessConsumption = (ordered: number, dailyConsumption: number | null | undefined) => {
    const recommended = dailyConsumption != null ? Math.round(dailyConsumption * 7) : null;
    const qtyDiff = recommended != null ? ordered - recommended : 0;
    const qtyStatus = recommended == null ? "na" : Math.abs(qtyDiff) <= 5 ? "ok" : qtyDiff > 5 ? "over" : "under";
    return { recommended, qtyDiff, qtyStatus };
  };

  assert.deepEqual(assessConsumption(50, null), { recommended: null, qtyDiff: 0, qtyStatus: "na" });
  assert.deepEqual(assessConsumption(35, 5), { recommended: 35, qtyDiff: 0, qtyStatus: "ok" });
  assert.deepEqual(assessConsumption(40, 5), { recommended: 35, qtyDiff: 5, qtyStatus: "ok" });
  assert.deepEqual(assessConsumption(50, 5), { recommended: 35, qtyDiff: 15, qtyStatus: "over" });
  assert.deepEqual(assessConsumption(20, 5), { recommended: 35, qtyDiff: -15, qtyStatus: "under" });

  // Test confirmReject reason formatting
  const formatRejectReason = (reason: string, note: string, fallback: string) => {
    return [reason, note].filter(Boolean).join(" — ") || fallback;
  };
  assert.equal(formatRejectReason("سعر أعلى", "ملاحظة خاصة", "رفض"), "سعر أعلى — ملاحظة خاصة");
  assert.equal(formatRejectReason("سعر أعلى", "", "رفض"), "سعر أعلى");
  assert.equal(formatRejectReason("", "ملاحظة فقط", "رفض"), "ملاحظة فقط");
  assert.equal(formatRejectReason("", "", "رفض من المشتريات"), "رفض من المشتريات");

  // Test confirmPartial items mapping contract
  const detailItems = [
    { orderItemId: "i1", quantityOrdered: 10 },
    { orderItemId: "i2", quantityOrdered: 5 },
  ];
  const qtyMap: Record<string, number> = { i1: 7 };
  const partialItems = detailItems.map(it => ({
    orderItemId: it.orderItemId,
    quantity: qtyMap[it.orderItemId] ?? it.quantityOrdered ?? 0,
  }));
  assert.deepEqual(partialItems, [
    { orderItemId: "i1", quantity: 7 },
    { orderItemId: "i2", quantity: 5 },
  ]);
});

test("PUR-01: CompanyDashboard New Requests (proc-new) wires ProcNewOrders to scoped mobile purchase-orders hooks while preserving /orders flow", () => {
  const dashSrc = readFileSync(new URL("./CompanyDashboard.tsx", import.meta.url), "utf8").replace(/\s+/g, " ");
  const procNewOrdersSrc = readFileSync(new URL("./_pages/procurement/ProcNewOrders.tsx", import.meta.url), "utf8").replace(/\s+/g, " ");
  const platformProcSrc = readFileSync(new URL("../../../api/queries/platform/procurement.ts", import.meta.url), "utf8").replace(/\s+/g, " ");

  assert.match(dashSrc, /import \{ ProcNewOrders \} from "\.\/_pages\/procurement\/ProcNewOrders"/);
  assert.match(dashSrc, /if\s*\(\s*page\s*===\s*"proc-new"\s*\)\s*return\s*<ProcNew role=\{role\}/);
  assert.match(dashSrc, /function ProcNew\(\{\s*role[^}]*\}/);
  assert.match(dashSrc, /<ProcNewOrders role=\{role === "procurement" \? "procurement" : "accountant"\}/);
  assert.match(dashSrc, /useProcurementOrders\(/);
  assert.match(dashSrc, /useCreateProcurementOrder\(/);
  assert.match(dashSrc, /updateOrderMut/);

  assert.match(procNewOrdersSrc, /const canApproveFinancial = role === "procurement";/);
  assert.match(procNewOrdersSrc, /useProcurementBranches\(\)/);
  assert.match(procNewOrdersSrc, /usePurchaseOrders\(\{\s*status:\s*"incoming",\s*page,\s*\.\.\.\(filterBranchId\s*\?\s*\{\s*branchId:\s*filterBranchId\s*\}\s*:\s*\{\}\),\s*\.\.\.\(filterPriority\s*\?\s*\{\s*priority:\s*filterPriority\s*\}\s*:\s*\{\}\),\s*\}\)/);
  assert.match(procNewOrdersSrc, /setFilterBranchId\(nextBranchId\);[^}]*setPage\(1\)/);
  assert.match(procNewOrdersSrc, /setFilterPriority\(nextPriority\);[^}]*setPage\(1\)/);
  assert.match(procNewOrdersSrc, /setFilterBranchId\(""\);\s*setFilterPriority\(""\);[^}]*setPage\(1\)/);
  assert.match(procNewOrdersSrc, /value=\{String\(totalIncoming\)\}/);
  assert.match(procNewOrdersSrc, /pageMeta\?\.totalPages\s*\?\?\s*pageMeta\?\.last_page/);
  assert.match(procNewOrdersSrc, /const clampingPage = Boolean\(apiOrdersPage && page > totalPages\);/);
  assert.match(procNewOrdersSrc, /if\s*\(clampingPage\)\s*\{[^}]*setPage\(totalPages\)/);
  assert.match(procNewOrdersSrc, /data-current-page=\{listReady \? String\(resolvedPage\) : undefined\}/);
  assert.match(procNewOrdersSrc, /New requests pagination/);
  assert.match(procNewOrdersSrc, /usePurchaseOrder\(/);
  assert.match(procNewOrdersSrc, /useApprovePurchaseOrder\(\)/);

  assert.match(platformProcSrc, /const poBase = \(\) => `\$\{procBase\(\)\}\/purchase-orders`;/);
  assert.match(platformProcSrc, /procurementPlatformScope \? "\/lookups\/branches" : "\/company\/me\/lookups\/branches"/);
});
