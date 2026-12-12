import { createHash } from 'node:crypto';
import { win32 } from 'node:path';
import type { LocalCase as Case } from './test-mapping.js';

type TestReport = { framework: 'vitest' | 'playwright'; cases: Case[]; success: boolean };
type Fields = Record<string, unknown>;

function invalid(): never {
  throw new Error('测试报告为空、格式不支持或缺少有效的用例结果。');
}

function object(value: unknown): Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Fields;
}

function rows(value: unknown): Fields[] {
  if (!Array.isArray(value)) invalid();
  return value.map(object);
}

function label(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) invalid();
  return value;
}

function checkCounts(...values: unknown[]) {
  if (values.some(value => typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)) invalid();
}

// Hash the complete local scope once per suite. A basename alone can silently rebind a reviewed alias.
function digest(...scope: unknown[]) {
  return createHash('sha256').update(JSON.stringify(scope)).digest('hex');
}

function caseList() {
  const cases: Case[] = [];
  // One Playwright spec may expand to many projects sharing a long title.
  let remaining = 16 * 1024 * 1024;
  function add(file: string, title: string, result: Case['result'], ...scope: unknown[]) {
    remaining -= file.length + title.length;
    if (remaining < 0) invalid();
    cases.push({ file, title, result, id: file + '#' + title + '@' + digest(scope, title) });
  }
  return { cases, add };
}

function vitestResult(test: Fields): Case['result'] {
  switch (test.status) {
    case 'failed': return 'failed';
    case 'passed':
      if (!Array.isArray(test.failureMessages)) invalid();
      return test.failureMessages.length || test.retryCount ? 'failed' : 'passed';
    case 'pending':
    case 'skipped':
    case 'todo': return 'skipped';
    default: return invalid();
  }
}

function vitest(report: Fields, includeScope: boolean): TestReport {
  const { cases, add } = caseList();
  if (typeof report.success !== 'boolean') invalid();
  checkCounts(report.numTotalTests, report.numFailedTests, report.numFailedTestSuites);
  let success = report.success && report.numFailedTests === 0 && report.numFailedTestSuites === 0;
  if (report.errors !== undefined) success &&= rows(report.errors).length === 0;
  for (const suite of rows(report.testResults)) {
    const file = label(win32.basename(label(suite.name)));
    const scope = digest('vitest', suite.name, suite.projectName);
    if (suite.status !== 'passed' && suite.status !== 'failed') invalid();
    success &&= suite.status === 'passed';
    for (const test of rows(suite.assertionResults)) {
      add(file, label(test.title), vitestResult(test), scope, test.ancestorTitles, test.fullName);
      if (includeScope) {
        const item = cases.at(-1)!;
        item.path = label(suite.name);
        if (test.ancestorTitles !== undefined) {
          if (!Array.isArray(test.ancestorTitles) || test.ancestorTitles.some(value => typeof value !== 'string')) invalid();
          item.ancestors = test.ancestorTitles[0] === '' ? test.ancestorTitles.slice(1) : test.ancestorTitles;
        }
      }
    }
  }
  success &&= report.numTotalTests === cases.length;
  return { framework: 'vitest', cases, success };
}

function playwrightResult(test: Fields): Case['result'] {
  const attempts = rows(test.results);
  if (test.status === 'skipped' && attempts.every(item => item.status === 'skipped')) return 'skipped';
  if (!attempts.length) invalid();
  // Playwright 的 expected 也包含预期失败，重试成功的末次状态可能是 passed。
  if (test.status !== 'expected' || test.expectedStatus !== 'passed' || attempts.length !== 1) return 'failed';
  const attempt = attempts[0];
  if (attempt.status !== 'passed' || attempt.retry !== 0 || attempt.error) return 'failed';
  return rows(attempt.errors).length ? 'failed' : 'passed';
}

function playwright(report: Fields): TestReport {
  const { cases, add } = caseList();
  const stats = object(report.stats);
  checkCounts(stats.expected, stats.skipped, stats.unexpected, stats.flaky);
  let success = rows(report.errors).length === 0 && stats.unexpected === 0 && stats.flaky === 0;
  const suites = rows(report.suites).map(suite => ({ suite, parent: 'playwright' }));
  for (const { suite, parent } of suites) {
    const scope = digest(parent, suite.title, suite.file);
    if (suite.suites !== undefined) for (const child of rows(suite.suites)) suites.push({ suite: child, parent: scope });
    for (const spec of rows(suite.specs)) {
      const title = label(spec.title);
      const file = label(win32.basename(label(spec.file)));
      const tests = rows(spec.tests);
      if (!tests.length || typeof spec.ok !== 'boolean') invalid();
      success &&= spec.ok === true;
      const identity = digest(scope, spec.file, spec.id);
      for (const test of tests) add(file, title, playwrightResult(test), identity, test.projectId, test.projectName);
    }
  }
  const skipped = cases.filter(test => test.result === 'skipped').length;
  success &&= stats.skipped === skipped && stats.expected === cases.length - skipped;
  return { framework: 'playwright', cases, success };
}

export function readTestReport(report: unknown, includeScope = false): TestReport {
  const input = object(report);
  if (('testResults' in input) === ('suites' in input)) invalid();
  const parsed = 'testResults' in input ? vitest(input, includeScope) : playwright(input);
  if (!parsed.cases.length) invalid();
  parsed.success &&= parsed.cases.every(test => test.result !== 'failed');
  return parsed;
}
