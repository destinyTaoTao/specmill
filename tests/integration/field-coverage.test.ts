import { describe, expect, it } from 'vitest';
import { compareField, type CoverageSnapshot } from '../../src/shared/field-coverage.js';

const coverage: CoverageSnapshot = {
  changeId: 'change', version: 1, workspaceId: 'workspace', bindingVersion: 1, commit: 'a'.repeat(40),
  framework: 'vitest', reportSha256: 'b'.repeat(64), passed: true,
  tests: [{ key: 'quote', result: 'passed', file: 'quote.test.ts', sha256: 'f'.repeat(64), inventory: {
    line: 7, complete: true, fields: [{ field: 'start', status: 'direct', line: 12 }, { field: 'end', status: 'unknown', line: 13 }],
  } }],
};
describe('field comparison without adopting a suggestion', () => {
  it('distinguishes ineffective checks from partial checks without upgrading or adopting them', () => {
    for (const issue of ['self_comparison', 'fixture_only', 'presence_only', 'truthiness_only'] as const) {
      const snapshot = { ...coverage, tests: [{ ...coverage.tests[0], inventory: { line: 4, complete: true,
        fields: [{ field: 'role', status: 'unknown' as const, issue, line: 11 }] } }] };
      const field = compareField(snapshot, 'quote', 'role');
      expect(field).toMatchObject({ status: issue === 'self_comparison' || issue === 'fixture_only' ? 'missing' : 'unknown',
        issue, line: 11, suggestion: { example: 'expect(actual.role).toEqual(expected_role)' } });
      expect(field.reason).toContain(field.status === 'missing' ? '无效' : '仅');
      expect(compareField({ ...snapshot, passed: false }, 'quote', 'role').suggestion).toBeUndefined();
    }
  });
  it('suggests a field-specific independent check only for a located gap in the mapped passing test', () => {
    const role = compareField(coverage, 'quote', 'role');
    expect(role).toMatchObject({ status: 'missing', file: 'quote.test.ts', line: 7, suggestion: {
      expectedSource: expect.stringContaining('角色'), example: 'expect(actual.role).toEqual(expected_role)',
    } });
    const python = { ...coverage, framework: 'junit' as const, tests: [{ ...coverage.tests[0], file: 'test_quotes.py' }] };
    expect(compareField(python, 'quote', 'occurred_at').suggestion).toMatchObject({
      expectedSource: expect.stringContaining('时间'), example: 'self.assertEqual(actual["occurred_at"], expected_occurred_at)',
    });
    expect(compareField(python, 'quote', 'end_offset').suggestion?.expectedSource).toContain('独立');
    for (const result of [compareField(coverage, 'quote', 'start'), compareField(coverage, 'quote', 'end'),
      compareField({ ...coverage, passed: false }, 'quote', 'role'), compareField(coverage, 'other', 'role')]) {
      expect(result.suggestion).toBeUndefined();
    }
  });
  it('uses only the requested test and distinguishes direct, absent, indirect and unassessed', () => {
    expect(compareField(coverage, 'quote', 'start')).toMatchObject({ status: 'covered', line: 12, file: 'quote.test.ts' });
    expect(compareField(coverage, 'quote', 'role')).toMatchObject({ status: 'missing', line: 7 });
    expect(compareField(coverage, 'quote', 'end')).toMatchObject({ status: 'unknown', line: 13 });
    expect(compareField(coverage, 'other', 'start').status).toBe('unchecked');
    expect(compareField(undefined, 'quote', 'start').status).toBe('unchecked');
  });

  it('never declares coverage from a failed run, skipped test, missing file or an unresolved method', () => {
    const row = coverage.tests[0];
    for (const status of ['failed', 'skipped'] as const) {
      expect(compareField({ ...coverage, tests: [{ ...row, result: status }] }, 'quote', 'start').status).toBe('unchecked');
    }
    expect(compareField({ ...coverage, passed: false }, 'quote', 'start').status).toBe('unchecked');
    expect(compareField({ ...coverage, tests: [{ key: 'quote', result: 'passed' }] }, 'quote', 'role').status).toBe('unchecked');
    const partial = { ...coverage, tests: [{ ...row, inventory: { ...row.inventory!, complete: false } }] };
    expect(compareField(partial, 'quote', 'role').status).toBe('unknown');
    expect(compareField(partial, 'quote', 'start').status).toBe('covered');
  });
});
