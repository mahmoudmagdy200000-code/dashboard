import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(process.cwd(), "src/components/mockups/asab");

test("S5-04 & S5-05: HeadEmployeeLedger uses authoritative settlementId and sends rejectionReason", () => {
  const src = fs.readFileSync(path.join(root, "_pages/head/HeadEmployeeLedger.tsx"), "utf8");
  assert.doesNotMatch(src, /settlementIdInput|setSettlementIdInput/);
  assert.match(src, /statement as any\)\?\.settlementId/);
  assert.match(src, /rejectionReason:\s*rejectReason\.trim\(\)/);
  assert.doesNotMatch(src, /rejectSettlement\.mutate\(\{\s*settlementId[^}]*\breason:/);
});

test("S5-04: AccEmployees removes editable reviewSettlementId input and resets state on employee switch", () => {
  const src = fs.readFileSync(path.join(root, "_pages/accountant/AccEmployees.tsx"), "utf8");
  assert.doesNotMatch(src, /reviewSettlementId|setReviewSettlementId/);
  assert.match(src, /statement as any\)\?\.settlementId/);
  assert.match(src, /useEffect\(\(\) => \{[\s\S]*selectedId/);
});

test("S5-06: CompanyDashboard AccCompanyAssets delegates to shared AccAssets with LangContext and AssetDraftProvider", () => {
  const src = fs.readFileSync(path.join(root, "CompanyDashboard.tsx"), "utf8");
  assert.match(src, /import \{ AccAssets \} from "\.\/_pages\/accountant\/AccAssets"/);
  assert.match(src, /function AccCompanyAssets\(\)[\s\S]*<AssetDraftProvider>[\s\S]*<AccAssets[\s\S]*navigate=\{noop\}/);
});

test("Section 4 Responsive & EN: AccAssets main controls use t(ar, en) localization", () => {
  const src = fs.readFileSync(path.join(root, "_pages/accountant/AccAssets.tsx"), "utf8");
  assert.match(src, /t\("الأصول الثابتة",\s*"Fixed Assets"\)/);
  assert.match(src, /t\("الكل",\s*"All"\)/);
});
