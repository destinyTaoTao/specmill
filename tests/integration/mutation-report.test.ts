import { expect, it } from 'vitest';
import { readMutations } from '../../src/cli/impact-report.js';
import { summarizeImpact } from '../../src/shared/impact.js';

const commit = 'a'.repeat(40);
const criteria = ['[test:quote,render] 核对原文', '[test:quote] 核对引文', '手工检查'];
const key = 'quote';
const test = 'tests.test_quote.Quotes.test_bounds_' + 'long_description_'.repeat(4);
const row = { key, test, target: 'quote:Doc.read', path: ['items', '*'], field: 'end', hits: 1, status: 'survived', reason: 'passed' };
const report = { format: 'specmill-mutations-v1', commit, results: [row] };
const bytes = (obj: unknown) => Buffer.from(JSON.stringify(obj));
const map = bytes([{ key, test }]);

it('recommends the other linked tests of affected criteria, preserving shared keys and manual review', () => {
  const files = [{ status: 'M' as const, path: 'src/a', keys: [key], spec: false }];
  const summary = summarizeImpact({ base: 'b'.repeat(40), commit, files }, criteria);
  expect(summary.rerunKeys).toEqual(['quote', 'render']);
  expect(summary.affected.map(row => row.index)).toEqual([1, 2]);
  expect(summary.unmapped).toEqual([]);
});

it('keeps survived, killed and unknown distinct even when no changed file was mapped', () => {
  const results = [row, { ...row, field: 'start', status: 'killed', reason: 'assertion_failed' },
    { ...row, field: 'role', hits: 0, status: 'inconclusive', reason: 'not_hit' }];
  expect(readMutations(bytes({ ...report, results }), commit, criteria, map)).toEqual(results);
});

it('rejects stale commits, unknown formats, mismatched cases, keys, missing maps and duplicates', () => {
  for (const invalid of [{ ...report, commit: 'f'.repeat(40) }, { ...report, format: 'older' }, { ...report, extra: true },
    { ...report, results: [row, row] }, { ...report, results: [] }, { ...report, results: Array(65).fill(row) }]) {
    expect(() => readMutations(bytes(invalid), commit, criteria, map)).toThrow();
  }
  expect(() => readMutations(bytes(report), commit, criteria)).toThrow();
  expect(() => readMutations(bytes(report), commit, criteria, bytes([{ key, test: test + '2' }]))).toThrow();
  expect(() => readMutations(bytes(report), commit, ['[test:other] 其他'], map)).toThrow();
});

it('never treats missing hits, invalid data or runtime failures as caught faults', () => {
  for (const partial of [{ hits: 0 }, { hits: -1 }, { hits: 0.2 }, { status: 'killed' }, { status: 'inconclusive' },
    { status: 'killed', reason: 'error' }, { status: 'killed', reason: 'assertion_failed', hits: 0 }, { reason: 'timeout' },
    { status: 'inconclusive', reason: 'not_hit' }, { status: 'inconclusive', reason: 'other' },
    { target: 'bad' }, { field: 'a.b' }, { test: 'unknown' }, { path: ['a/b'] }, { path: undefined }, { before: 'sensitive' }]) {
    const invalid = { ...report, results: [{ ...row, ...partial }] };
    expect(() => readMutations(bytes(invalid), commit, criteria, map)).toThrow();
  }
});
