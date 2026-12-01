import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  ASSET_CATEGORY_OPTIONS,
  buildPlatformAssetsQueryParams,
  canConfirmAssetRegistration,
  findBranchReportSummaryById,
  groupAssetsByBranchId,
  resolveAssetOriginalValueDisplay,
  resolveAssetBranchIdentity,
  resolveAssetStatusBadge,
  resolveCategoryQueryValue,
  selectAssetsByBranchId,
} from "./assetPresentation.ts";

const accAssetsSrc = readFileSync(
  resolve(import.meta.dirname, "_pages/accountant/AccAssets.tsx"),
  "utf8",
);
const accountantQuerySrc = readFileSync(
  resolve(import.meta.dirname, "../../../api/queries/platform/accountant.ts"),
  "utf8",
);

test("AUD-FA-S1-01 / Blocker E: usePlatformAssets preserves meta and receives page/filters", () => {
  assert.match(accountantQuerySrc, /return Array\.isArray\(d\) \? \{ data: d, meta: \{\} \} : d;/);
  assert.match(accAssetsSrc, /buildPlatformAssetsQueryParams\(/);
  assert.match(accAssetsSrc, /meta\?\.branches/);
  assert.doesNotMatch(accAssetsSrc, /new Set\(assets\.map\(\(a\) => a\.branch\)\)/);

  const page2Params = buildPlatformAssetsQueryParams({
    page: 2,
    pageSize: 20,
    search: "Espresso",
    status: "pending_accountant",
    category: "kitchen",
    branchId: "branch-uuid-a",
  });
  assert.deepEqual(page2Params, {
    page: 2,
    pageSize: 20,
    search: "Espresso",
    status: "pending_accountant",
    category: "kitchen",
    branchId: "branch-uuid-a",
  });
});

test("Blocker B: resolveAssetStatusBadge handles all backend statuses and unknown future statuses without crashing", () => {
  for (const s of [
    "pending_branch",
    "pending_accountant",
    "confirmed",
    "active",
    "maintenance",
    "retired",
    "future_custom_status",
    "",
  ]) {
    const cfg = resolveAssetStatusBadge(s);
    assert.ok(cfg.label.length > 0, `label missing for ${s}`);
    assert.ok(cfg.cls.length > 0, `cls missing for ${s}`);
  }
  assert.equal(canConfirmAssetRegistration("pending_accountant"), true);
  assert.equal(canConfirmAssetRegistration("pending_branch"), false);
  assert.equal(canConfirmAssetRegistration("confirmed"), false);
  assert.equal(canConfirmAssetRegistration("active"), false);
  assert.equal(canConfirmAssetRegistration("maintenance"), false);
  assert.equal(canConfirmAssetRegistration("retired"), false);
  assert.equal(canConfirmAssetRegistration("future_custom_status"), false);
});

test("Blocker E6: resolveAssetOriginalValueDisplay distinguishes 12345 halalas, documented zero, and undocumented", () => {
  const doc = resolveAssetOriginalValueDisplay({
    originalValueDocumented: true,
    originalValueHalalas: 12345,
  });
  assert.equal(doc.documented, true);
  assert.equal(doc.sar, 123.45);
  assert.match(doc.formatted, /123\.45/);

  const zero = resolveAssetOriginalValueDisplay({
    originalValueDocumented: true,
    originalValueHalalas: 0,
  });
  assert.equal(zero.documented, true);
  assert.equal(zero.sar, 0);

  const undoc = resolveAssetOriginalValueDisplay({
    originalValueDocumented: false,
    originalValueHalalas: null,
  });
  assert.equal(undoc.documented, false);
  assert.equal(undoc.sar, null);
  assert.equal(undoc.formatted, "القيمة الأصلية غير موثقة");
});

test("AUD-FA-S1-04: AccAssets uses persisted server attachments instead of hardcoded placeholders", () => {
  assert.match(accountantQuerySrc, /usePlatformAssetAttachments/);
  assert.match(accAssetsSrc, /usePlatformAssetAttachments\(assetAttach\?\.assetId\)/);
  assert.match(accAssetsSrc, /openAuthorizedAttachment\(att\.downloadUrl\)/);
  assert.doesNotMatch(accAssetsSrc, /صورة_الأصل_/);
});

test("AUD-FA-S1-07: AccAssets uses serverId, caseType, real status, and no optimistic confirm", () => {
  assert.match(accAssetsSrc, /serverId:\s*string;/);
  assert.match(accAssetsSrc, /const serverId = String\(a\?\.id \?\? a\?\.publicId/);
  assert.match(accAssetsSrc, /onClick=\{\(\) => confirmAsset\(a\.serverId\)\}/);
  assert.match(accAssetsSrc, /onClick=\{\(\) => openTransfer\(a\.serverId\)\}/);
  assert.match(accAssetsSrc, /setAssetAttach\(\{ assetId: a\.serverId, name: a\.name \}\)/);
  assert.match(accAssetsSrc, /a\.serverId === showTransfer \|\| a\.id === showTransfer/);
  assert.match(accAssetsSrc, /a\?\.caseType \?\? a\?\.case_/);
  assert.doesNotMatch(accAssetsSrc, /STATUSES\.includes\(a\?\.status\)\s*\?\s*a\.status\s*:\s*"pending_accountant"/);
});

test("R4 Query Contract: canonical categories, brand/year server params, page reset, branchReport, and original value", () => {
  assert.equal(resolveCategoryQueryValue("kitchen"), "kitchen");
  assert.equal(resolveCategoryQueryValue("معدات مطبخ"), "kitchen");
  assert.equal(resolveCategoryQueryValue("الكل"), undefined);
  assert.ok(ASSET_CATEGORY_OPTIONS.some((c) => c.value === "kitchen" && c.labelAr === "معدات مطبخ"));

  const combo = buildPlatformAssetsQueryParams({
    page: 1,
    pageSize: 20,
    search: "",
    status: "pending_accountant",
    category: "معدات مطبخ",
    branchId: "branch-uuid-b",
    brandId: "brand-uuid-2",
    year: "2025",
  });
  assert.deepEqual(combo, {
    page: 1,
    pageSize: 20,
    status: "pending_accountant",
    category: "kitchen",
    branchId: "branch-uuid-b",
    brandId: "brand-uuid-2",
    year: "2025",
  });

  // AccAssets uses canonical options, brand/year filters, server branchReport, and a.costFormatted in branch report
  assert.match(accAssetsSrc, /ASSET_CATEGORY_OPTIONS\.map/);
  assert.match(accAssetsSrc, /meta\?\.brands/);
  assert.match(accAssetsSrc, /meta\?\.branchReport/);
  assert.match(accAssetsSrc, /const documentedAssets = brAssets\.filter/);
  assert.match(accAssetsSrc, /brAssets\.filter\(\(a\) => !a\.originalValueDocumented\)\.length/);
  assert.match(accAssetsSrc, /reportRow\.undocumentedCount/);
  assert.match(accAssetsSrc, /documented original value total/);
  assert.match(accAssetsSrc, /displayed page preview only/);
  assert.match(accAssetsSrc, /const displayedAssets = assets;/);
  assert.doesNotMatch(accAssetsSrc, /fmtAmt\(a\.cost\)/);
  assert.match(accAssetsSrc, /\{a\.costFormatted\}/);
});

test("R5 branch identity: same-name branches group, total, report, and select independently by UUID", () => {
  const assets = [
    {
      ...resolveAssetBranchIdentity({ branchId: "branch-uuid-a", branchName: "Central" }),
      id: "asset-a1",
      originalValue: 100,
    },
    {
      ...resolveAssetBranchIdentity({ branch: { id: "branch-uuid-a", name: "Central" } }),
      id: "asset-a2",
      originalValue: 25,
    },
    {
      ...resolveAssetBranchIdentity({ branchId: "branch-uuid-b", branchName: "Central" }),
      id: "asset-b1",
      originalValue: 250,
    },
  ];
  const groups = groupAssetsByBranchId(assets);
  assert.equal(groups.length, 2);
  assert.deepEqual(
    groups.map((group) => ({
      branchId: group.branchId,
      branchName: group.branchName,
      count: group.assets.length,
      total: group.assets.reduce((sum, asset) => sum + asset.originalValue, 0),
    })),
    [
      { branchId: "branch-uuid-a", branchName: "Central", count: 2, total: 125 },
      { branchId: "branch-uuid-b", branchName: "Central", count: 1, total: 250 },
    ],
  );

  const summaries = [
    {
      branchId: "branch-uuid-a",
      branchName: "Central",
      count: 2,
      totalCostHalalas: 12_500,
      totalBookHalalas: 10_000,
      undocumentedCount: 0,
    },
    {
      branchId: "branch-uuid-b",
      branchName: "Central",
      count: 1,
      totalCostHalalas: 25_000,
      totalBookHalalas: 20_000,
      undocumentedCount: 0,
    },
  ];
  assert.equal(findBranchReportSummaryById(summaries, "branch-uuid-a")?.totalCostHalalas, 12_500);
  assert.equal(findBranchReportSummaryById(summaries, "branch-uuid-b")?.totalCostHalalas, 25_000);
  assert.deepEqual(
    selectAssetsByBranchId(assets, "branch-uuid-a").map((asset) => asset.id),
    ["asset-a1", "asset-a2"],
  );
  assert.deepEqual(
    selectAssetsByBranchId(assets, "branch-uuid-b").map((asset) => asset.id),
    ["asset-b1"],
  );

  assert.match(accAssetsSrc, /branchId:\s*string \| null;/);
  assert.match(accAssetsSrc, /resolveAssetBranchIdentity\(a \?\? \{\}\)/);
  assert.match(accAssetsSrc, /groupAssetsByBranchId\(assets\)/);
  assert.match(accAssetsSrc, /findBranchReportSummaryById\(/);
  assert.match(accAssetsSrc, /selectAssetsByBranchId\(/);
});

test("Stage 2 FA-17: custody transfer uses employee UUIDs and the authorized persisted endpoint", () => {
  assert.match(accountantQuerySrc, /api\.post<unknown>\(\s*`\/accountant\/assets\/\$\{encodeURIComponent\(assetId\)\}\/custody-transfer`/);
  assert.match(accountantQuerySrc, /qc\.invalidateQueries\(\{ queryKey: \["platform", "accountant", "assets"\] \}\)/);
  assert.match(accAssetsSrc, /assetId: asset\.serverId,[\s\S]{0,180}fromEmployeeId: asset\.custodianId,[\s\S]{0,120}employeeId: transferForm\.employeeId/);
  assert.match(accAssetsSrc, /requestKey: transferRequestKey/);
  assert.match(accAssetsSrc, /employee\.name\} — \{employee\.empNumber \|\| employee\.id\.slice\(0, 8\)\}/);
  assert.doesNotMatch(accAssetsSrc, /usePatchAsset\([^)]*\)[\s\S]{0,300}custodian/);
});
