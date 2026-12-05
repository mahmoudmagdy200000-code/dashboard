import { readFileSync, writeFileSync } from 'node:fs';

const read = path => JSON.parse(readFileSync(path, 'utf8'));
const candidate = read(new URL('../release/candidate.json', import.meta.url));
const registry = read(new URL('../traceability/scenarios.json', import.meta.url));
const [stagingPath, nativePath, output = 'release-readiness.json', reviewPath] = process.argv.slice(2);
const report = path => path && path !== '-' ? read(path) : null;
const staging = report(stagingPath);
const nativeInput = report(nativePath);
const nativeReports = Array.isArray(nativeInput) ? nativeInput : nativeInput ? [nativeInput] : [];
const reviewed = report(reviewPath);
const isCurrentStaging = staging?.complete === true &&
  staging.releaseVerifiedAtEnd === true &&
  staging.scope === 'all-automated' &&
  staging.release?.backend?.sha === candidate.backend &&
  staging.release?.dashboard?.sha === candidate.dashboard &&
  staging.release?.flutterSourceSha === candidate.flutter;
const matchesCandidate = release => release?.backend === candidate.backend &&
  release?.dashboard === candidate.dashboard && release?.flutter === candidate.flutter;
const verifiedNativeReports = nativeReports.filter(native => native?.schemaVersion === 1 && native.layer === 'native-device' &&
  native.runner === 'adb-uiautomator' &&
  native.flutterSha === candidate.flutter && native.packageName === candidate.packageName &&
  native.versionCode === candidate.versionCode && native.apkSha256 === candidate.apkSha256 &&
  Number.isFinite(Date.parse(native.completedAt)));
const isCurrentNative = verifiedNativeReports.length > 0;

function nativeResult(id) {
  const observations = verifiedNativeReports
    .map(native => ({
      time: Date.parse(native.completedAt),
      status: resultOf(native.results, id, 'scenarioId', ['PASS', 'FAIL', 'BLOCKED']),
    }))
    .filter(row => row.status !== 'NOT_RUN');
  if (!observations.length) return 'AWAITING_DEVICE';
  const latest = Math.max(...observations.map(row => row.time));
  const outcomes = new Set(observations.filter(row => row.time === latest).map(row => row.status));
  return outcomes.size === 1 ? [...outcomes][0] : 'BLOCKED';
}
const isCurrentReview = reviewed?.schemaVersion === 1 && reviewed.environment === 'staging' &&
  matchesCandidate(reviewed.release) && Boolean(reviewed.reviewedBy?.trim());

function resultOf(records, scenarioId, key, statuses) {
  const matching = (records ?? []).filter(row => row[key] === scenarioId);
  if (matching.length > 1) return 'BLOCKED';
  const status = matching[0]?.status;
  return statuses.includes(status) ? status : 'NOT_RUN';
}
const statuses = ['PASS', 'FAIL', 'BLOCKED', 'NOT_RUN', 'AWAITING_DEVICE'];
const layers = new Set(['staging-browser', 'staging-backend', 'native-device', 'manual-witnessed']);

function reviewedResult(row) {
  if (!isCurrentReview) return row.status;
  const matches = (reviewed.cases ?? []).filter(entry => entry.id === row.id);
  if (matches.length > 1) return 'BLOCKED';
  const entry = matches[0];
  if (!entry) return row.status;
  if (entry.status === 'PASS') {
    if (entry.coverage !== 'complete' || !Array.isArray(entry.evidence) || !entry.evidence.length ||
        entry.evidence.some(item => !layers.has(item.layer) || typeof item.reference !== 'string' || !item.reference.trim())) {
      return 'BLOCKED';
    }
    if (row.status === 'AWAITING_DEVICE' && (!isCurrentNative || !entry.evidence.some(item => item.layer === 'native-device'))) {
      return 'AWAITING_DEVICE';
    }
  }
  return statuses.includes(entry.status) ? entry.status : 'BLOCKED';
}

const cases = registry.map(row => {
  const stagingStatus = row.family === 'staging_31' && isCurrentStaging
    ? resultOf(staging.cases, row.id, 'id', statuses)
    : 'NOT_RUN';
  let status = reviewedResult(row);
  if (row.family === 'device_checks') {
    status = nativeResult(row.id);
  }
  if (stagingStatus === 'FAIL') status = 'FAIL';
  return { id: row.id, family: row.family, parent: row.parent, rule: row.rule, layer: row.test_layer, status, stagingStatus };
});

const families = Object.fromEntries([...new Set(cases.map(row => row.family))].map(family => {
  const rows = cases.filter(row => row.family === family && !row.parent);
  return [family, { pass: rows.filter(row => row.status === 'PASS').length, total: rows.length }];
}));
const status = isCurrentStaging && isCurrentNative && isCurrentReview &&
  cases.every(row => row.status === 'PASS') ? 'READY' : 'NOT_READY';
writeFileSync(output, JSON.stringify({ schemaVersion: 1, candidate, status, isCurrentStaging, isCurrentNative, isCurrentReview, families, cases }, null, 2) + '\n');
console.log(status);
process.exitCode = status === 'READY' ? 0 : 2;
