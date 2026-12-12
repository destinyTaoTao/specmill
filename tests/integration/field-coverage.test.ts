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
