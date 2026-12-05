import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const candidate = JSON.parse(readFileSync('release/candidate.json', 'utf8'));

test('release gate records no device as outstanding and refuses evidence from a different source commit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'assab-release-gate-'));
  try {
    const native = join(dir, 'native.json');
    const output = join(dir, 'output.json');
    writeFileSync(native, JSON.stringify({
      schemaVersion: 1, layer: 'native-device', runner: 'adb-uiautomator',
      flutterSha: '0'.repeat(40), packageName: candidate.packageName, versionCode: candidate.versionCode,
      apkSha256: candidate.apkSha256, results: [{ scenarioId: 'NATIVE-BUILD-41', status: 'PASS' }],
    }));
    const run = spawnSync(process.execPath, ['scripts/release-readiness.mjs', '-', native, output], { encoding: 'utf8' });
    expect(run.status).toBe(2);
    const result = JSON.parse(readFileSync(output, 'utf8'));
    expect(result.status).toBe('NOT_READY');
    expect(result.isCurrentNative).toBe(false);
    expect(result.cases.find((row: { id: string }) => row.id === 'NATIVE-BUILD-41').status).toBe('AWAITING_DEVICE');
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
