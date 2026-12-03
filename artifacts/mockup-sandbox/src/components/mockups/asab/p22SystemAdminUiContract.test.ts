import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const norm = (s: string) => s.replace(/\s+/g, " ");

test("P22 CA-37: AdminCompanies keeps Login as Them disabled under impersonation policy hold", () => {
  const code = norm(
    readFileSync(new URL("./_pages/admin/AdminCompanies.tsx", import.meta.url), "utf8"),
  );
  assert.match(
    code,
    /<button[^>]*disabled[^>]*>\{t\("تسجيل الدخول باسمهم", "Login as Them"\)\}<\/button>/,
    "Login as Them must remain disabled rather than silently dead or enabling impersonation",
  );
});

test("P22 SA-04-F: AdminRestaurants branch edit is explicitly disabled and branch users navigates to admin-users", () => {
  const code = norm(
    readFileSync(new URL("./_pages/admin/AdminRestaurants.tsx", import.meta.url), "utf8"),
  );
  assert.match(
    code,
    /<button[^>]*disabled[^>]*><Edit2 size=\{10\} \/><\/button>/,
    "Unwired branch Edit2 button must be explicitly disabled with accessible label",
  );
  assert.match(
    code,
    /<button[^>]*onClick=\{\(\) => navigate\("admin-users"\)\}[^>]*><Users size=\{10\} \/><\/button>/,
    "Branch Users button must navigate to admin-users",
  );
});
