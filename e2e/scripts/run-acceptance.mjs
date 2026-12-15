import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const doctor = process.argv.includes('--doctor');
const purchaseResume = process.argv.includes('--purchase-resume');
const shiftReviewCheck = process.argv.includes('--shift-review-check');
const readOnly = process.argv.includes('--read-only');
const reportDir = resolve('uat-reports', new Date().toISOString().replace(/[:.]/g, '-'));
const businessDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit',
}).format();
const allowedDash = 'https://assab-dashboard-staging.vercel.app';
const allowedApi = 'https://szkrjqiuo9s6d6nsy5fldc0j.62.72.19.141.sslip.io';
const sha = /^[0-9a-f]{40}$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
mkdirSync(reportDir, { recursive: true });

let release = {};
let config;
let mode = 'read';
function block(message) {
  throw new Error(message);
}

function validate(cfg) {
  if (cfg.apiOrigin !== allowedApi || cfg.dashboardOrigin !== allowedDash) {
    block('The configured URLs must be the ASSAB ERP staging origins pinned in the package.');
  }
  if (cfg.environment !== 'staging' || cfg.database !== 'assab_staging') {
    block('The config must identify ASSAB staging and assab_staging.');
  }
  if (!/^assab-(?:ui-qa|harness)-[a-z0-9][a-z0-9-]{2,31}$/.test(cfg.namespace)) {
    block('Use a dedicated assab-ui-qa-* or assab-harness-* namespace.');
  }
  if (!uuid.test(cfg.companyId) || !uuid.test(cfg.branchAId) || cfg.branchAId === cfg.branchBId ||
      (cfg.branchBId && !uuid.test(cfg.branchBId))) {
    block('Configure the synthetic company and branch UUIDs.');
  }
  if (!sha.test(cfg.backendSha) || !sha.test(cfg.dashboardSha) || !sha.test(cfg.flutterSourceSha)) {
    block('Use full release SHAs for all three source repositories.');
  }
  if (cfg.backendBranch !== 'review/v35-wave123-shiftsec-final-backend' ||
      cfg.dashboardBranch !== 'staging/dashboard-m9-candidate-20261016') {
    block('The release branches do not match the reviewed candidates.');
  }
}

async function jsonAt(url, token, label) {
  let res;
  try {
    res = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
  } catch {
    block(`${label} could not be reached.`);
  }
  if (!res.ok) block(`${label} returned HTTP ${res.status}.`);
  try {
    return await res.json();
  } catch {
    block(`${label} did not return deployment metadata.`);
  }
}

async function verifyBackend(cfg) {
  const token = process.env.ASSAB_UAT_COOLIFY_READ_TOKEN;
  if (!token) {
    const observed = process.env.ASSAB_UAT_BACKEND_ATTESTED_SHA;
    if (observed !== cfg.backendSha) block('Need a matching Coolify deployment record or operator-verified deployed backend SHA.');
    return { sha: observed, evidence: 'operator attestation' };
  }
  const { coolify } = cfg;
  if (!coolify || !/^[a-z0-9-]{8,64}$/.test(coolify.applicationUuid)) {
    block('Configure the Coolify backend application UUID.');
  }
  let origin;
  try { origin = new URL(coolify.origin); } catch { block('Configure a trusted Coolify origin.'); }
  const tunnel = origin.protocol === 'http:' && origin.hostname === '127.0.0.1';
  if ((!tunnel && origin.protocol !== 'https:') || origin.href !== origin.origin + '/') {
    block('Use HTTPS for Coolify or an existing loopback tunnel.');
  }
  const root = origin.origin + '/api/v1';
  const app = await jsonAt(`${root}/applications/${coolify.applicationUuid}`, token, 'Coolify application');
  if (app.uuid !== coolify.applicationUuid || app.git_branch !== cfg.backendBranch ||
      !String(app.fqdn ?? '').split(',').map(x => x.trim().replace(/\/$/, '')).includes(cfg.apiOrigin) ||
      !/^running/.test(String(app.status ?? ''))) {
    block('Coolify does not identify the expected running staging backend.');
  }
  const body = await jsonAt(`${root}/deployments/applications/${coolify.applicationUuid}?take=20`, token, 'Coolify deployments');
  const deployments = Array.isArray(body.deployments) ? body.deployments : Array.isArray(body) ? body : [];
  const current = deployments.find(row => Number(row.pull_request_id ?? 0) === 0);
  if (current?.status !== 'finished' || current?.commit !== cfg.backendSha) {
    block('The newest backend deployment must be finished and match the expected SHA.');
  }
  return { sha: current.commit, evidence: 'Coolify finished deployment' };
}

async function verifyDashboard(cfg) {
  const token = process.env.ASSAB_UAT_VERCEL_READ_TOKEN;
  if (!token) {
    const observed = process.env.ASSAB_UAT_DASHBOARD_ATTESTED_SHA;
    if (observed !== cfg.dashboardSha) block('Need a matching Vercel alias deployment record or operator-verified alias SHA.');
    return { sha: observed, evidence: 'operator attestation' };
  }
  const target = new URL(cfg.dashboardOrigin).hostname;
  const url = new URL(`https://api.vercel.com/v13/deployments/${target}`);
  if (cfg.vercelTeamId) url.searchParams.set('teamId', cfg.vercelTeamId);
  const data = await jsonAt(url, token, 'Vercel staging alias');
  const observed = data.gitSource?.sha ?? data.meta?.githubCommitSha;
  const ref = data.gitSource?.ref ?? data.meta?.githubCommitRef;
  if (data.readyState !== 'READY' || observed !== cfg.dashboardSha || ref !== cfg.dashboardBranch) {
    block('The main Vercel staging alias does not serve the expected READY commit and branch.');
  }
  return { sha: observed, evidence: 'Vercel READY alias' };
}

async function checkHealth(origin, path, label) {
  let response;
  try {
    response = await fetch(origin + path, { redirect: 'error', signal: AbortSignal.timeout(12_000) });
  } catch {
    block(`${label} was unreachable without redirects.`);
  }
  if (response.status !== 200) block(`${label} returned HTTP ${response.status}.`);
  await response.body?.cancel();
}

async function verifyAndroidChannel(cfg) {
  const candidate = JSON.parse(readFileSync(new URL('../release/candidate.json', import.meta.url), 'utf8'));
  if (candidate.flutter !== cfg.flutterSourceSha || candidate.versionCode !== cfg.apkBuild) {
    block('Pin Flutter source and Android build in release/candidate.json before preflight.');
  }
  const origin = 'https://updates-staging.62.72.19.141.sslip.io';
  const url = origin + '/android/staging/manifest.json';
  let manifest;
  try {
    const response = await fetch(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(12_000) });
    if (!response.ok) block('Android staging manifest returned a non-success status.');
    manifest = await response.json();
  } catch {
    block('Could not verify the Android staging manifest without redirects.');
  }
  if (manifest.versionCode !== candidate.versionCode || manifest.packageName !== candidate.packageName ||
      manifest.sha256 !== candidate.apkSha256) {
    block('Published Android build, package or SHA-256 differs from the pinned candidate.');
  }
  return { expected: candidate.versionCode, packageName: candidate.packageName, apkSha256: candidate.apkSha256,
    evidence: 'published manifest verified; installed device awaiting verification' };
}

async function verifyRelease(cfg) {
  const [backend, dashboard, appBuild] = await Promise.all([verifyBackend(cfg), verifyDashboard(cfg),
    verifyAndroidChannel(cfg), checkHealth(cfg.apiOrigin, '/up', 'Backend health'),
    checkHealth(cfg.dashboardOrigin, '/', 'Dashboard health')]);
  return { backend, dashboard, flutterSourceSha: cfg.flutterSourceSha, databaseConfigured: cfg.database, appBuild };
}

function writeGate(cfg) {
  if (process.env.ASSAB_UAT_ALLOW_WRITES !== cfg.namespace) {
    if (process.env.ASSAB_UAT_ALLOW_WRITES) block('Write permission must match this synthetic namespace.');
    return 'read';
  }
  return 'write';
}

function fallback(status, reason) {
  const file = join(reportDir, 'summary.json');
  if (existsSync(file)) return;
  const coverage = JSON.parse(readFileSync('references/cases.json', 'utf8'));
  const cases = coverage.map(row => ({ ...row, status: 'NOT_RUN', notes: 'Preflight did not complete.' }));
  writeFileSync(file, JSON.stringify({ status, reason, businessDate, mode, release, cases }, null, 2) + '\n');
  writeFileSync(join(reportDir, 'summary.md'), `# ASSAB Staging UAT\n\n${status} — ${reason}\n\nشوف summary.json لحالة كل سيناريو.\n`);
}

async function main() {
  const configPath = resolve(process.env.ASSAB_UAT_CONFIG ?? 'uat.config.json');
  if (!existsSync(configPath)) block('Copy uat.config.example.json to uat.config.json and fill the synthetic fixture values.');
  try { config = JSON.parse(readFileSync(configPath, 'utf8')); } catch { block('Invalid JSON in the UAT config.'); }
  validate(config);
  mode = doctor ? 'doctor' : readOnly ? 'read' : writeGate(config);
  if (purchaseResume && shiftReviewCheck) block('Choose either --purchase-resume or --shift-review-check, not both.');
  if (purchaseResume && mode !== 'write') block('Purchase continuation requires the same synthetic write permission.');
  if (shiftReviewCheck && mode !== 'write') block('Shift review check requires the same synthetic write permission.');
  const cli = doctor ? undefined : require.resolve('@playwright/test/cli');
  release = await verifyRelease(config);
  if (doctor) {
    fallback('PREFLIGHT_READY', 'Deployment and availability checks succeeded. Business cases have not run.');
    return;
  }
  const child = spawnSync(process.execPath, [cli, 'test', '--config=playwright.acceptance.config.ts'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      ASSAB_UAT_MODE: mode,
      ASSAB_UAT_CONFIG: configPath,
      ASSAB_UAT_OUTPUT: reportDir,
      ASSAB_UAT_DATE: businessDate,
      ASSAB_UAT_RELEASE: JSON.stringify(release),
      ASSAB_UAT_PURCHASE_RESUME: String(purchaseResume),
      ASSAB_UAT_SHIFT_REVIEW_CHECK: String(shiftReviewCheck),
    },
  });
  if (child.error || child.status === null) block('The Playwright runner did not exit cleanly.');
  fallback('BLOCKED', 'Playwright exited before writing a business report.');
  const finished = JSON.parse(readFileSync(join(reportDir, 'summary.json'), 'utf8'));
  if (mode === 'write') {
    try {
      await verifyRelease(config);
    } catch {
      const path = join(reportDir, 'summary.json');
      const report = JSON.parse(readFileSync(path, 'utf8'));
      report.releaseVerifiedAtEnd = false;
      report.status = 'INCONCLUSIVE';
      writeFileSync(path, JSON.stringify(report, null, 2) + '\n');
      writeFileSync(join(reportDir, 'summary.md'), '\nDeployment identity could not be reverified after the run.\n', { flag: 'a' });
      process.exitCode = 2;
      return;
    }
    finished.releaseVerifiedAtEnd = true;
    writeFileSync(join(reportDir, 'summary.json'), JSON.stringify(finished, null, 2) + '\n');
  }
  process.exitCode = finished.status === 'AUTOMATED_SCOPE_PASSED' ? child.status :
    finished.status === 'AUTOMATION_FAILED' ? 1 : 2;
}

try {
  if (existsSync('.env.uat')) process.loadEnvFile('.env.uat');
  await main();
} catch (error) {
  const reason = error.code === 'MODULE_NOT_FOUND' ? 'Install the pinned Playwright dependencies with npm install.' :
    error.code ? 'The runner could not load its inputs or start.' : error.message;
  fallback('BLOCKED', reason);
  console.error(`ASSAB UAT BLOCKED — ${reason}`);
  process.exitCode = 2;
} finally {
  console.log(`ASSAB UAT report ${join(reportDir, 'summary.md')}`);
}
