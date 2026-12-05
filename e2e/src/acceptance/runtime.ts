import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import { loginAdmin, loginMobile, logoutAdmin, logoutMobile, type AdminSession, type MobileSession } from '../api/auth';
import type { ApiClient, ApiResult } from '../api/client';
import { type E2EEnv } from '../env';
import { evaluateMutationGuard } from '../guards';

type Admin = 'accountant' | 'head' | 'procurement';
type Mobile = 'managerA' | 'managerB' | 'cashier' | 'owner';
type Role = Admin | Mobile;
export type ConsumptionFixture = { id: string; consumed: number };
export type StockFixture = ConsumptionFixture & { name: string; code?: string; unitCode: string; count: number };
export type UatConfig = {
  environment: 'staging';
  database: 'assab_staging';
  namespace: string;
  apiOrigin: string;
  dashboardOrigin: string;
  companyId: string;
  branchAId: string;
  branchBId?: string;
  backendSha: string;
  dashboardSha: string;
  apkBuild?: number;
  accounts: Partial<Record<Role, string>>;
  shiftTemplateId?: string;
  aggregatorId?: string;
  employeeId?: string;
  employeeName?: string;
  inventory?: {
    branchCode?: string;
    items: StockFixture[];
    additionalConsumption?: ConsumptionFixture[];
    wasteUnitCostHalalas: number;
    transferSenderUnitCostHalalas: number;
  };
  expenseInvoice?: { supplierId: string; expenseCategoryId: string };
  purchase?: {
    pendingOrderId?: string;
    catalogReport?: string;
    setupEvidence?: string;
    catalogRelease?: { backendSha: string; dashboardSha: string };
  };
};

export class Blocked extends Error {}
export function need(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Blocked(message);
}

export function passHttp(result: ApiResult, label: string, statuses = [200]): any {
  const code = typeof result.code === 'string' && /^[A-Z0-9_]{1,70}$/.test(result.code) ? ` ${result.code}` : '';
  expect(statuses.includes(result.status), `${label} returned HTTP ${result.status}${code}`).toBe(true);
  expect(typeof result.body, `${label} response is JSON`).toBe('object');
  expect(result.body?.success, `${label} succeeded`).not.toBe(false);
  return result.body;
}

export function rows(value: any): any[] {
  const body = value?.data ?? value;
  if (Array.isArray(body)) return body;
  if (Array.isArray(body?.data)) return body.data;
  throw new Error('The endpoint did not return a list.');
}

export function id(value: unknown): string {
  expect(typeof value === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(value), 'A valid synthetic record ID exists.').toBe(true);
  return value as string;
}

export function amount(value: unknown): number {
  const n = typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN;
  expect(Number.isFinite(n), 'A numeric amount is present.').toBe(true);
  return Math.round(n * 100);
}

const surfaces = { managerA: 'branch-manager', managerB: 'branch-manager', cashier: 'cashier', owner: 'brand-owner' } as const;
const passwords: Record<Role, string> = {
  accountant: 'ACCOUNTANT', head: 'HEAD', procurement: 'PROCUREMENT', managerA: 'MANAGER_A',
  managerB: 'MANAGER_B', cashier: 'CASHIER', owner: 'OWNER',
};
export function mobileProfileBranch(body: { data?: unknown; message?: unknown }): string | undefined {
  const profile = typeof body.data === 'string' && typeof body.message === 'object' ? body.message : body.data;
  const branch = (profile as { branch?: { id?: unknown } } | null | undefined)?.branch?.id;
  return typeof branch === 'string' ? branch : undefined;
}

export class Runtime {
  readonly cfg: UatConfig;
  readonly output: string;
  readonly date: string;
  readonly write: boolean;
  readonly label: string;
  readonly release: { backend: { sha: string }; dashboard: { sha: string } };
  readonly refs: Record<string, string> = {};
  private admins = new Map<Admin, AdminSession>();
  private mobiles = new Map<Mobile, MobileSession>();
  private readonly runKey = randomUUID().slice(0, 8);
  private writesStarted = false;

  constructor() {
    const path = process.env.ASSAB_UAT_CONFIG;
    const output = process.env.ASSAB_UAT_OUTPUT;
    const date = process.env.ASSAB_UAT_DATE;
    const release = process.env.ASSAB_UAT_RELEASE;
    need(path && output && date && release, 'Launch through npm run acceptance.');
    this.cfg = JSON.parse(readFileSync(path, 'utf8'));
    this.date = date;
    this.output = output;
    this.write = process.env.ASSAB_UAT_MODE === 'write';
    this.release = JSON.parse(release);
    this.label = `UAT-${this.date.replace(/-/g, '')}-${this.runKey}`;
  }

  private credentials(role: Role) {
    const email = this.cfg.accounts[role]?.trim().toLowerCase();
    need(email, `Configure the ${role} synthetic account.`);
    const allowedHarness = email.startsWith(this.cfg.namespace + '.') && email.endsWith('@fixture.invalid');
    need(allowedHarness, `The ${role} email does not belong to the configured fixture.`);
    const password = process.env[`ASSAB_UAT_${passwords[role]}_PASSWORD`] ?? process.env.ASSAB_E2E_FIXTURE_PASSWORD;
    need(password, `Missing fixture password for ${role}.`);
    return { email, password };
  }

  async admin(role: Admin) {
    const cached = this.admins.get(role);
    if (cached) return cached;
    const { email, password } = this.credentials(role);
    const { result, session } = await loginAdmin(this.cfg.apiOrigin, email, password);
    need(session, `${role} login failed with HTTP ${result.status}. Check activation and temporary password state.`);
    try {
      need(session.user?.email?.toLowerCase() === email, `${role} session identity differs from the fixture.`);
      need(String(session.user?.companyId) === this.cfg.companyId, `${role} session is outside the fixture company.`);
      const keys = session.user?.roles?.map(x => x.key);
      need(keys?.some(key => key === role || (role === 'head' && key === 'head_accountant')), `Missing the expected ${role} role.`);
      need(result.body?.mustChangePassword !== true && result.body?.user?.mustChangePassword !== true, `${role} needs first-login password change.`);
    } catch (error) {
      await logoutAdmin(session);
      throw error;
    }
    this.admins.set(role, session);
    return session;
  }

  async mobile(role: Mobile) {
    const cached = this.mobiles.get(role);
    if (cached) return cached;
    const { email, password } = this.credentials(role);
    const surface = surfaces[role];
    const { result, session } = await loginMobile(this.cfg.apiOrigin, surface, email, password);
    need(session, `${role} login failed with HTTP ${result.status}. Check that this account is active.`);
    try {
      need(session.user?.email?.toLowerCase() === email, `${role} session identity differs from the fixture.`);
      if (role !== 'owner') {
        const profile = passHttp(await session.api.get(`${surface}/profile`), `${role} profile`);
        const branchId = role === 'managerB' ? this.cfg.branchBId : this.cfg.branchAId;
        need(branchId && mobileProfileBranch(profile) === branchId, `${role} is outside the configured fixture branch or the profile did not identify it.`);
      }
    } catch (error) {
      await logoutMobile(session, surface);
      throw error;
    }
    this.mobiles.set(role, session);
    return session;
  }

  async checkBranch(branchId = this.cfg.branchAId) {
    const a = await this.admin('accountant');
    const lookup = passHttp(await a.api.get('company/me/lookups/branches'), 'Accountant branch lookup');
    need(rows(lookup).some(row => String(row.id) === branchId), 'The fixture branch is absent from the accountant company.');
  }

  async allowWrites() {
    if (this.writesStarted) return;
    need(this.write && process.env.ASSAB_UAT_ALLOW_WRITES === this.cfg.namespace, 'Synthetic writes are disabled.');
    await this.mobile('managerA');
    await this.checkBranch();
    need(this.release.dashboard.sha === this.cfg.dashboardSha, 'Dashboard release verification failed.');
    const e: E2EEnv = {
      mode: 'staging-financial',
      apiOrigin: this.cfg.apiOrigin,
      frontendUrl: this.cfg.dashboardOrigin,
      namespace: this.cfg.namespace,
      companyId: this.cfg.companyId,
      branchId: this.cfg.branchAId,
      password: this.credentials('managerA').password,
      expectedBackendSha: this.cfg.backendSha,
      attestedBackendSha: this.release.backend.sha,
      financialAck: process.env.ASSAB_E2E_FINANCIAL_ACK,
      businessDate: this.date,
      openingScenario: 'zero',
      ui: true,
    };
    const guard = evaluateMutationGuard(e);
    need(guard.allowed, 'The existing financial mutation guard refused this run.');
    const dir = '.uat-runs';
    mkdirSync(dir, { recursive: true });
    const purchase = process.env.ASSAB_UAT_PURCHASE_RESUME === 'true' ? this.cfg.purchase?.pendingOrderId : undefined;
    const shiftCheck = process.env.ASSAB_UAT_SHIFT_REVIEW_CHECK === 'true';
    const scopeKey = purchase
      ? (this.cfg.purchase?.catalogRelease ? `${purchase}/${this.cfg.backendSha.slice(0, 8)}-${this.cfg.dashboardSha.slice(0, 8)}` : purchase)
      : shiftCheck
        ? `${this.date}/shift-review/${this.cfg.backendSha.slice(0, 8)}-${this.cfg.dashboardSha.slice(0, 8)}`
        : this.date;
    const key = createHash('sha256').update(`${this.cfg.companyId}/${this.cfg.branchAId}/${scopeKey}`).digest('hex').slice(0, 20);
    const file = join(dir, `${key}.json`);
    need(!existsSync(file), 'A write run was already started on this branch and business date. Inspect its report.');
    try {
      writeFileSync(file, JSON.stringify({ date: this.date, namespace: this.cfg.namespace, output: this.output }), { flag: 'wx' });
    } catch {
      throw new Blocked('Could not acquire the local write-run journal.');
    }
    this.writesStarted = true;
  }

  record(name: string, value: unknown) {
    this.refs[name] = id(value);
    writeFileSync(join(this.output, 'references.json'), JSON.stringify(this.refs, null, 2) + '\n');
    return this.refs[name]!;
  }

  async close() {
    const sessions = [
      ...[...this.admins.values()].map(s => logoutAdmin(s)),
      ...[...this.mobiles.entries()].map(([role, s]) => logoutMobile(s, surfaces[role])),
    ];
    await Promise.allSettled(sessions);
  }
}

export async function get(api: ApiClient, path: string, label: string, params?: Record<string, string | number>) {
  return passHttp(await api.get(path, params), label);
}

export async function post(api: ApiClient, path: string, label: string, data?: unknown, statuses = [200]) {
  return passHttp(await api.post(path, data, randomUUID()), label, statuses);
}
