import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { parseUsersResponse } from "../../../api/responseContracts.ts";

const ASAB_DIR = path.resolve(
  "artifacts/mockup-sandbox/src/components/mockups/asab",
);

test("P13 CA-26: parseUsersResponse preserves userId and extracts nested role.key", () => {
  const users = parseUsersResponse({
    data: [
      {
        id: "membership-uuid-1111",
        userId: "user-uuid-2222",
        name: "Tariq Manager",
        email: "tariq@test.invalid",
        role: { key: "branch", nameAr: "مدير الفرع", nameEn: "branch" },
        status: "active",
      },
      {
        id: "membership-uuid-3333",
        userId: "user-uuid-4444",
        name: "Noura Accountant",
        email: "noura@test.invalid",
        role: { key: "accountant", nameAr: "محاسب", nameEn: "accountant" },
        status: "active",
      },
    ],
  });

  assert.equal(users.length, 2);
  assert.equal(users[0].id, "membership-uuid-1111");
  assert.equal(users[0].userId, "user-uuid-2222");
  assert.equal(users[0].roleKey, "branch");
  assert.equal(users[0].roleLabel, "مدير الفرع");
  assert.equal(users[1].roleKey, "accountant");
});

test("P13 CA-11/CA-26: CompanyDashboard transfer-manager modal filters active branch managers and binds userId", () => {
  const dash = fs.readFileSync(path.join(ASAB_DIR, "CompanyDashboard.tsx"), "utf8");
  assert.match(
    dash,
    /\.filter\(m=>m\.status==="active"&&\(m\.roleKey\?\?m\.role\?\.key\)==="branch"\)/,
    "Transfer manager dropdown must filter to active branch-manager members only",
  );
  assert.match(
    dash,
    /const uid = m\.userId \?\? m\.id; return <option key=\{uid\} value=\{uid\}>/,
    "Transfer manager dropdown must bind value to userId (never membership id when userId is present)",
  );
});

test("P13 A2-SUB-019: AdminBranchRequests handles loading, error retry, and approve/reject actions", () => {
  const page = fs.readFileSync(
    path.join(ASAB_DIR, "_pages/admin/AdminBranchRequests.tsx"),
    "utf8",
  );
  assert.ok(page.includes("isLoading"), "AdminBranchRequests must handle loading state");
  assert.ok(page.includes("isError"), "AdminBranchRequests must handle error state");
  assert.ok(page.includes("refetch()"), "AdminBranchRequests must expose retry action");
  assert.ok(page.includes("approveMut.mutate(r.id)"), "AdminBranchRequests must wire approve action");
  assert.ok(page.includes("rejectMut.mutate("), "AdminBranchRequests must wire reject action");
});
