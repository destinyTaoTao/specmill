import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { suggestMutationPlan } from '../../src/cli/mutation-plan.js';
import type { CoverageSnapshot } from '../../src/shared/field-coverage.js';

const python = process.env.SPECMILL_TEST_PYTHON;
const hash = (input: string | Buffer) => createHash('sha256').update(input).digest('hex');

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'specmill-plan-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com',
    '-c', 'core.autocrlf=false', ...args], { cwd: root, encoding: 'utf8', env: {
      ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, '.git/test-config'),
    } }).trim();
  git('init', '-q');
  mkdirSync(join(root, 'src'));
  const source = `from data import Store
from external import Client
import unittest
open("imported", "x")
class Tests(unittest.TestCase):
    def setUp(self):
        self.store = Store()
    def test_items(self):
        bundle = self.store.read()
        item, = bundle["items"]
        self.assertEqual(item["id"], 1)
        self.assertTrue(item["role"])
    def test_empty(self):
        self.assertEqual(self.store.read()["items"], [])
    def test_ambiguous(self):
        self.assertTrue(Store().read()["first"]["role"])
        self.assertTrue(Store().read()["second"]["id"])
    def test_external(self):
        self.assertTrue(Client().get()["role"])
    def test_unresolved(self):
        self.assertTrue(Store().other()["role"])
    def test_dynamic(self):
        result = self.store.read()
        idx = 0
        self.assertTrue(result["rows"][idx]["role"])
        self.assertEqual(result["meta"]["id"], 1)
`;
  const fixture = 'open("imported", "x")\nclass Store:\n    def read(self): pass\n    async def other(self): pass\n';
  writeFileSync(join(root, 'src/data.py'), fixture);
  writeFileSync(join(root, 'test_rows.py'), source);
  git('add', '.');
  git('commit', '-qm', 'fixture');
  const commit = git('rev-parse', 'HEAD');
  const keys = ['items', 'empty', 'ambiguous', 'external', 'unresolved', 'dynamic'];
  const map = Buffer.from(JSON.stringify(keys.map(key => ({ key, test: 'test_rows.Tests.test_' + key }))));
  const coverage: CoverageSnapshot = {
    changeId: 'c', version: 1, workspaceId: 'w', bindingVersion: 2, framework: 'junit', passed: true, commit,
    mappingSha256: hash(map), reportSha256: 'a'.repeat(64),
    tests: keys.map(key => ({ key, result: 'passed', file: 'test_rows.py', sha256: hash(source),
      inventory: { line: 1, complete: true, fields: key === 'items'
        ? [{ field: 'id', status: 'direct', line: 10 }, { field: 'role', status: 'unknown', line: 11, issue: 'truthiness_only' }]
        : [] } })),
  };
  function generate(gaps: {key: string; field: string; index?: number}[], snapshot = coverage, mapping = map) {
    const cwd = process.cwd();
    try {
      process.chdir(root);
      return suggestMutationPlan(snapshot, gaps, mapping, python!);
    } finally { process.chdir(cwd); }
  }
  return { root, generate, coverage, git, fixture };
}

it.runIf(python)('suggests only distinct mapped gaps using committed code, avoiding imports and guessed targets', () => {
  const { root, generate } = fixture();
  writeFileSync(join(root, 'test_rows.py'), 'not the submitted test file');
  writeFileSync(join(root, 'src/data.py'), 'not the submitted code');
  const { plan, skipped } = generate([
    ...['id', 'role', 'role', 'occurred_at'].map(field => ({ key: 'items', field })),
    { key: 'empty', field: 'start' }, { key: 'ambiguous', field: 'role' },
    ...['ambiguous', 'external', 'unresolved', 'unchecked'].map(key => ({ key, field: 'empty' })),
  ]);
  expect(plan).toEqual([
    { key: 'items', test: 'test_rows.Tests.test_items', target: 'data:Store.read', path: ['items', '*'], fields: ['role', 'occurred_at'] },
    { key: 'empty', test: 'test_rows.Tests.test_empty', target: 'data:Store.read', path: ['items', '*'], fields: ['start'] },
    { key: 'ambiguous', test: 'test_rows.Tests.test_ambiguous', target: 'data:Store.read', path: ['first'], fields: ['role'] },
  ]);
  expect(skipped.map(item => item.key)).toEqual(['ambiguous', 'external', 'unresolved']);
  expect(skipped.every(item => item.reason.length > 0)).toBe(true);
  expect(existsSync(join(root, 'imported'))).toBe(false);
});

it.runIf(python)('does not relocate a field read through a dynamic path to an unrelated known dictionary', () => {
  const { generate, coverage } = fixture();
  const key = 'dynamic';
  const row = coverage.tests.find(test => test.key === key)!;
  row.inventory = { line: 22, complete: false, fields: [
    { field: 'role', line: 25, status: 'unknown', issue: 'truthiness_only' },
    { field: 'id', line: 26, status: 'direct' },
  ] };
  const result = generate([{ key, field: 'role', index: 1 }, { key, field: 'id', index: 1 }]);
  expect(result.plan).toEqual([]);
  expect(result.skipped).toEqual([{ key, field: 'role', reason: expect.any(String) }]);
});

it.runIf(python)('only disambiguates by a unique sibling field from the same criterion and test key', () => {
  const { generate, coverage } = fixture();
  const key = 'ambiguous';
  const row = coverage.tests.find(test => test.key === key)!;
  row.inventory!.fields = ['id', 'role'].map(field => ({ field, status: 'direct', line: 15 }));
  const missing = { key, index: 1, field: 'rank' };
  const sibling = { key, index: 1, field: 'id' };
  expect(generate([missing, sibling]).plan).toMatchObject([{ key, path: ['second'], fields: ['rank'] }]);
  for (const fields of [
    [missing, { ...sibling, index: 2 }],
    [missing, { ...sibling, key: 'items' }],
    [missing, sibling, { ...sibling, field: 'role' }],
    [missing, sibling, { ...missing, index: 2 }, { ...sibling, field: 'role', index: 2 }],
  ]) {
    const result = generate(fields);
    expect(result.plan).toEqual([]);
    expect(result.skipped).toEqual([{ key, field: 'rank', reason: expect.any(String) }]);
  }
}, 15000);

it.runIf(python)('rejects mismatched input and cannot propose a duplicate module or more than 64 mutations', () => {
  const { root, generate, coverage, git, fixture: source } = fixture();
  const gaps = Array.from({ length: 65 }, (_, i) => ({ key: 'items', field: 'q' + i }));
  expect(generate(gaps)).toMatchObject({
    plan: [{ fields: gaps.slice(0, 64).map(gap => gap.field) }],
    skipped: [{ field: 'q64', reason: expect.stringContaining('64') }],
  });
  expect(generate(gaps, { ...coverage, passed: false }).plan).toEqual([]);
  expect(() => generate(gaps, { ...coverage, mappingSha256: '1'.repeat(64) })).toThrow();
  expect(() => generate(gaps, { ...coverage, tests: [{ ...coverage.tests[0], sha256: '1'.repeat(64) }] })).toThrow();
  writeFileSync(join(root, 'data.py'), source);
  git('add', 'data.py');
  git('commit', '-qm', 'duplicate module');
  const second = generate(gaps, { ...coverage, commit: git('rev-parse', 'HEAD') });
  expect(second.plan).toEqual([]);
  expect(second.skipped).toHaveLength(65);
});
