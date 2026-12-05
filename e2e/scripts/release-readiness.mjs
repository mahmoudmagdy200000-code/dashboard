import { readFileSync, writeFileSync } from 'node:fs';

const read = path => JSON.parse(readFileSync(path, 'utf8'));
const candidate = read(new URL('../release/candidate.json', import.meta.url));
const registry = read(new URL('../traceability/scenarios.json', import.meta.url));
const [stagingPath, nativePath, output = 'release-readiness.json'] = process.argv.slice(2);
const staging = stagingPath && stagingPath !== '-' ? read(stagingPath) : null;
const native = nativePath && nativePath !== '-' ? read(nativePath) : null;
const isCurrentStaging = staging?.complete === true &&
  staging.releaseVerifiedAtEnd === true &&
  staging.scope === 'all-automated' &&
  staging.release?.backend?.sha === candidate.backend &&
  staging.release?.dashboard?.sha === candidate.dashboard &&
  staging.release?.flutterSourceSha === candidate.flutter;
const isCurrentNative = native?.schemaVersion === 1 && native.layer === 'native-device' &&
  native.runner === 'adb-uiautomator' &&
  native.flutterSha === candidate.flutter && native.packageName === candidate.packageName &&
  native.versionCode === candidate.versionCode && native.apkSha256 === candidate.apkSha256;

function resultOf(records, scenarioId, key, statuses) {
  const matching = (records ?? []).filter(row => row[key] === scenarioId);
  if (matching.length > 1) return 'BLOCKED';
  const status = matching[0]?.status;
  return statuses.includes(status) ? status : 'NOT_RUN';
}

const cases = registry.map(row => {
  let status = row.status;
  if (row.family === 'device_checks') {
    if (isCurrentNative) status = resultOf(native.results, row.id, 'scenarioId', ['PASS', 'FAIL', 'BLOCKED', 'AWAITING_DEVICE']);
  } else if (row.family === 'staging_31' && isCurrentStaging && row.status !== 'AWAITING_DEVICE') {
    status = resultOf(staging.cases, row.id, 'id', ['PASS', 'FAIL', 'BLOCKED', 'NOT_RUN']);
  }
  return { id: row.id, family: row.family, rule: row.rule, layer: row.test_layer, status };
});

const families = Object.fromEntries([...new Set(cases.map(row => row.family))].map(family => {
  const rows = cases.filter(row => row.family === family && !registry.find(entry => entry.id === row.id).parent);
  return [family, { pass: rows.filter(row => row.status === 'PASS').length, total: rows.length }];
}));
const status = cases.every(row => row.status === 'PASS') ? 'READY' : 'NOT_READY';
writeFileSync(output, JSON.stringify({ schemaVersion: 1, candidate, status, isCurrentStaging, isCurrentNative, families, cases }, null, 2) + '\n');
console.log(status);
process.exitCode = status === 'READY' ? 0 : 2;
