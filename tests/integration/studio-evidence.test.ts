import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { testCode } from '../../src/server/studio/testing.js';
import { testReport } from '../../src/server/studio/test-reports.js';

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'specmill-report-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true, maxRetries: 3 }); });
const run = (runner: string) => testCode(root, 'fixed', { runner, trusted: true }, new AbortController().signal);

it('checks coherent case totals rather than file counts or a fraction of a mixed npm report', () => {
  expect(testReport('npm', 'Test Files  1 passed (1)\n   Tests  2 passed | 1 skipped (3)')).toMatchObject({ passed: 2, skipped: 1 });
  expect(testReport('npm', 'Tests:       1 failed, 8 passed, 9 total')).toMatchObject({ passed: 8, failed: 1 });
  expect(testReport('npm', '  3 passing (12ms)\n  2 pending')).toMatchObject({ passed: 3, todo: 2 });
  for (const line of ['Test Files  10 passed (10)', 'Tests 1 passed (3)', 'Tests 2 passed (2)\nTests 1 failed (1)']) {
    expect(testReport('npm', line)).toBeUndefined();
  }
});

it('separates executed Node cases from skipped, pending and file-only results before shortening logs', async () => {
  const file = join(root, 'sum.test.cjs');
  await writeFile(file, "console.log('42 tests passed');\n");
  expect((await run('node')).passed).toBe(false);
  await writeFile(file, [
    "const { test } = require('node:test');",
    "test('[S-001.V2.C1] 加法', () => require('node:assert/strict').equal(1 + 2, 3));",
    "test.skip('unavailable', () => {});",
    "test.todo('future');",
    "test('log', () => console.log('x'.repeat(19000)));",
  ].join('\n'));
  const ok = await run('node');
  expect(ok.passed).toBe(true);
  expect(ok.output.length).toBeLessThan(16500);
  expect(ok.report).toMatchObject({ passed: 2, failed: 0, skipped: 1, todo: 1, expected: 0 });
  expect(ok.report?.cases).toEqual(expect.arrayContaining([
    { name: '[S-001.V2.C1] 加法', status: 'passed' }, { name: 'future', status: 'todo' },
    { name: 'unavailable', status: 'skipped' },
  ]));
  await writeFile(file, "require('node:test')('negative', () => { throw Error('broken'); });\n");
  expect((await run('node')).report).toMatchObject({ passed: 0, failed: 1, cases: [{ name: 'negative', status: 'failed' }] });
});

it('does not mistake arbitrary npm output for a test report and reads the Node summary through npm', async () => {
  const script = (test: string) => writeFile(join(root, 'package.json'), JSON.stringify({ scripts: { test } }));
  await script('node -e "console.log(\'documentation: 8 tests passed last Friday\')"');
  const ambiguous = await run('npm');
  expect(ambiguous.passed).toBe(false);
  expect(ambiguous.unverified).toBe(true);
  await script('node --test');
  await writeFile(join(root, 'sum.test.cjs'), "require('node:test')('real', () => {});\n");
  expect(await run('npm')).toMatchObject({ passed: true, report: { passed: 1, failed: 0 } });
}, 15000);
