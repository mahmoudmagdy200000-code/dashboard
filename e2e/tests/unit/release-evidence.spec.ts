import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const candidate = JSON.parse(readFileSync('release/candidate.json', 'utf8'));

test('release gate records no device as outstanding and rejects historical Build 41 evidence', () => {
  const dir = mkdtempSync(join(tmpdir(), 'assab-release-gate-'));
  try {
    const native = join(dir, 'native.json');
    const output = join(dir, 'output.json');
    writeFileSync(native, JSON.stringify({
      schemaVersion: 1, layer: 'native-device', runner: 'adb-uiautomator',
      flutterSha: '2337417af69c69f9f9f221263974b8f118b5ffb2', packageName: candidate.packageName, versionCode: 41,
      apkSha256: 'afaadb4156ef863c6f5bf129507baa66317f0b8aee6444e7ec3b6f0f9198cc76', completedAt: '2026-12-05T11:00:00Z',
      results: [{ scenarioId: 'NATIVE-BUILD-41', status: 'PASS' }],
    }));
    const run = spawnSync(process.execPath, ['scripts/release-readiness.mjs', '-', native, output], { encoding: 'utf8' });
    expect(run.status).toBe(2);
    const result = JSON.parse(readFileSync(output, 'utf8'));
    expect(result.status).toBe('NOT_READY');
    expect(result.isCurrentNative).toBe(false);
    expect(result.cases.find((row: { id: string }) => row.id === `NATIVE-BUILD-${candidate.versionCode}`).status).toBe('AWAITING_DEVICE');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('release gate leaves successful browser mocks out of release acceptance', () => {
  const dir = mkdtempSync(join(tmpdir(), 'assab-release-layer-'));
  try {
    const review = join(dir, 'review.json');
    const output = join(dir, 'output.json');
    writeFileSync(review, JSON.stringify({
      schemaVersion: 1, environment: 'staging', release: candidate, reviewedBy: 'synthetic test reviewer',
      cases: [{ id: 'WEB-01', status: 'PASS', coverage: 'complete',
        evidence: [{ layer: 'browser-mocked', reference: 'mocked-browser-report' }] }],
    }));
    const run = spawnSync(process.execPath, ['scripts/release-readiness.mjs', '-', '-', output, review], { encoding: 'utf8' });
    expect(run.status).toBe(2);
    const result = JSON.parse(readFileSync(output, 'utf8'));
    expect(result.cases.find((row: { id: string }) => row.id === 'WEB-01').status).toBe('BLOCKED');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('separate native runs retain the latest executed result per scenario', () => {
  const dir = mkdtempSync(join(tmpdir(), 'assab-native-results-'));
  try {
    const source = join(dir, 'native.json');
    const output = join(dir, 'output.json');
    const identity = {
      schemaVersion: 1, layer: 'native-device', runner: 'adb-uiautomator',
      flutterSha: candidate.flutter, packageName: candidate.packageName, versionCode: candidate.versionCode,
      apkSha256: candidate.apkSha256,
    };
    writeFileSync(source, JSON.stringify([
      { ...identity, completedAt: '2026-12-05T10:00:00Z', results: [
        { scenarioId: 'NATIVE-LOGIN-METHOD', status: 'PASS' },
        { scenarioId: 'NATIVE-PUR-12-D-ABOVE-BRANCH', status: 'PASS' },
      ] },
      { ...identity, completedAt: '2026-12-05T11:00:00Z', results: [
        { scenarioId: 'NATIVE-LOGIN-METHOD', status: 'NOT_RUN' },
        { scenarioId: 'NATIVE-PUR-12-D-ABOVE-BRANCH', status: 'FAIL' },
      ] },
    ]));
    const run = spawnSync(process.execPath, ['scripts/release-readiness.mjs', '-', source, output], { encoding: 'utf8' });
    expect(run.status).toBe(2);
    const result = JSON.parse(readFileSync(output, 'utf8'));
    const status = (id: string) => result.cases.find((row: { id: string }) => row.id === id).status;
    expect(status('NATIVE-LOGIN-METHOD')).toBe('PASS');
    expect(status('NATIVE-PUR-12-D-ABOVE-BRANCH')).toBe('FAIL');
    expect(status('NATIVE-PUR-12-D-ABOVE-OWNER')).toBe('AWAITING_DEVICE');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
