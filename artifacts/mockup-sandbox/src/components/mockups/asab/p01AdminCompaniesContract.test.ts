import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const norm = (s: string) => s.replace(/\r\n/g, "\n");

test("P01 CA-34: AdminCompanies separates adminEmail from optional contactEmail", () => {
  const uiCode = norm(readFileSync(new URL("./_pages/admin/AdminCompanies.tsx", import.meta.url), "utf8"));
  assert.ok(!uiCode.includes("contactEmail: coForm.adminEmail"), "must not duplicate adminEmail into contactEmail");
  assert.ok(uiCode.includes("adminEmail: coForm.adminEmail.trim()"), "must send trimmed adminEmail");
  assert.ok(uiCode.includes("contactEmail: \"\""), "coForm must manage contactEmail independently");
});

test("P01 SA-02-B: useCreateAdminCompany warns when emailSent is false", () => {
  const apiCode = norm(readFileSync(new URL("../../../api/queries/platform/admin.ts", import.meta.url), "utf8"));
  assert.ok(apiCode.includes("emailSent === false"), "must inspect emailSent boolean from POST /admin/companies");
  assert.ok(apiCode.includes("toast.warning("), "must warn admin when welcome email was not sent");
});
