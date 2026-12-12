import { describe, expect, it } from 'vitest';
import { readTestReport } from '../../src/cli/test-reports.js';

function vitestReport() {
  return {
    success: true, numTotalTests: 2, numFailedTests: 0, numFailedTestSuites: 0,
    testResults: [{
      name: 'C:\\private\\review.test.ts', status: 'passed',
      assertionResults: [
        { title: 'missing decision', ancestorTitles: ['[AC-1] suite'], status: 'passed', failureMessages: [] },
        { title: 'pending feature', status: 'todo', failureMessages: [] },
      ],
    }],
  };
}

function playwrightReport() {
  const test = { status: 'expected', expectedStatus: 'passed', results: [{ status: 'passed', errors: [], retry: 0 }] };
  return {
    errors: [], stats: { expected: 1, skipped: 1, unexpected: 0, flaky: 0 },
    suites: [{ specs: [], suites: [{ specs: [{
      file: 'private/review.spec.ts', title: '[AC-1] decision', ok: true,
      tests: [test, { status: 'skipped', expectedStatus: 'skipped', results: [] }],
    }] }] }],
  };
}

describe('test report collection', () => {
  it('reads individual Vitest results without inheriting suite tags, directories or logs', () => {
    expect(readTestReport(vitestReport())).toEqual({
      framework: 'vitest', success: true,
      cases: [
        { file: 'review.test.ts', title: 'missing decision', result: 'passed' },
        { file: 'review.test.ts', title: 'pending feature', result: 'skipped' },
      ],
    });
  });

  it('keeps failures and skips distinct even if the Vitest summary claims success', () => {
    const report = vitestReport();
    const [failed, pending] = report.testResults[0].assertionResults;
    failed.status = 'failed';
    pending.status = 'pending';
    const parsed = readTestReport(report);
    expect(parsed.success).toBe(false);
    expect(parsed.cases.map(item => item.result)).toEqual(['failed', 'skipped']);
    failed.status = 'passed';
    Object.assign(failed, { failureMessages: ['private stack trace'] });
    expect(readTestReport(report).cases[0].result).toBe('failed');
  });

  it('holds back runs with suite errors or incomplete Vitest totals', () => {
    for (const partial of [{ success: false }, { numFailedTestSuites: 1 }, { numTotalTests: 3 }, { errors: [{ message: 'unhandled' }] }]) {
      expect(readTestReport({ ...vitestReport(), ...partial }).success).toBe(false);
    }
    const report = vitestReport();
    report.testResults[0].status = 'failed';
    expect(readTestReport(report).success).toBe(false);
  });

  it('rejects empty, unknown and malformed reports without returning their contents', () => {
    for (const input of [null, {}, { testResults: [] }, { testResults: ['private'] },
      { ...vitestReport(), numTotalTests: null }, { ...playwrightReport(), stats: {} }, {
      ...vitestReport(), testResults: [{ name: 'private', assertionResults: [{ status: 'unknown' }] }],
    }]) {
      expect(() => readTestReport(input)).toThrow(/^测试报告/);
    }
  });

  it('collects each project in nested Playwright suites and keeps skips separate', () => {
    expect(readTestReport(playwrightReport())).toEqual({
      framework: 'playwright', success: true,
      cases: [
        { file: 'review.spec.ts', title: '[AC-1] decision', result: 'passed' },
        { file: 'review.spec.ts', title: '[AC-1] decision', result: 'skipped' },
      ],
    });
  });

  it('does not accept failed, flaky, interrupted or unexpected Playwright outcomes', () => {
    for (const override of [
      { status: 'flaky' },
      { status: 'unexpected', expectedStatus: 'failed' },
      { expectedStatus: 'failed', results: [{ status: 'failed', errors: [], retry: 0 }] },
      { results: [{ status: 'timedOut', errors: [], retry: 0 }] },
      { results: [{ status: 'interrupted', errors: [], retry: 0 }] },
      { results: [{ status: 'failed', retry: 0 }, { status: 'passed', errors: [], retry: 1 }] },
    ]) {
      const report = playwrightReport();
      Object.assign(report.suites[0].suites[0].specs[0].tests[0], override);
      const parsed = readTestReport(report);
      expect(parsed.success).toBe(false);
      expect(parsed.cases[0].result).toBe('failed');
    }
  });

  it('detects Playwright run errors, missing results and malformed tests', () => {
    const report = playwrightReport();
    expect(readTestReport({ ...report, errors: [{ message: 'private' }] }).success).toBe(false);
    expect(readTestReport({ ...report, stats: { ...report.stats, flaky: 1 } }).success).toBe(false);
    const spec = report.suites[0].suites[0].specs[0];
    spec.tests[0].results = [];
    expect(() => readTestReport(report)).toThrow(/^测试报告/);
    spec.tests = [];
    expect(() => readTestReport(report)).toThrow(/^测试报告/);
  });
});
