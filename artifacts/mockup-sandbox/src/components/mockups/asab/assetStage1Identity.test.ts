import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const accAssetsSrc = readFileSync(
  resolve(import.meta.dirname, "_pages/accountant/AccAssets.tsx"),
  "utf8",
);
const accountantQuerySrc = readFileSync(
  resolve(import.meta.dirname, "../../../api/queries/platform/accountant.ts"),
  "utf8",
);

test("AUD-FA-S1-01: usePlatformAssets preserves pagination metadata and meta.branches", () => {
  assert.match(accountantQuerySrc, /return Array\.isArray\(d\) \? \{ data: d, meta: \{\} \} : d;/);
  assert.match(accAssetsSrc, /meta\?\.branches/);
  assert.doesNotMatch(accAssetsSrc, /ASSET_BRANCHES\.map/);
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
  assert.match(accAssetsSrc, /onClick=\{\(\) => setShowTransfer\(a\.serverId\)\}/);
  assert.match(accAssetsSrc, /setAssetAttach\(\{ assetId: a\.serverId, name: a\.name \}\)/);
  assert.match(accAssetsSrc, /a\.serverId === showTransfer \|\| a\.id === showTransfer/);
  assert.match(accAssetsSrc, /a\?\.caseType \?\? a\?\.case_/);
  assert.doesNotMatch(accAssetsSrc, /STATUSES\.includes\(a\?\.status\)\s*\?\s*a\.status\s*:\s*"pending_accountant"/);
});
