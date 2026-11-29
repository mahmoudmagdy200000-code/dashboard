import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const accAssetsSrc = readFileSync(
  resolve(import.meta.dirname, "_pages/accountant/AccAssets.tsx"),
  "utf8",
);

test("FA-01: AccAssets preserves serverId (UUID) for confirm, transfer, and attachments", () => {
  assert.match(accAssetsSrc, /serverId:\s*string;/);
  assert.match(accAssetsSrc, /const serverId = String\(a\?\.id \?\? a\?\.publicId/);
  assert.match(accAssetsSrc, /onClick=\{\(\) => confirmAsset\(a\.serverId\)\}/);
  assert.match(accAssetsSrc, /onClick=\{\(\) => setShowTransfer\(a\.serverId\)\}/);
  assert.match(accAssetsSrc, /setAssetAttach\(\{ assetId: a\.serverId, name: a\.name \}\)/);
});

test("FA-01: AccAssets populates branch options from server meta.branches for empty assigned branches", () => {
  assert.match(accAssetsSrc, /meta\?\.branches/);
  assert.match(accAssetsSrc, /apiBranches\.find\(/);
  assert.match(accAssetsSrc, /apiBranches\.map\(\(b\) => \(/);
});
