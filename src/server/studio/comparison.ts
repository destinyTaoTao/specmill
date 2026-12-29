import { caseId, coverage, isMaven, latestTests, uniqueCases } from '../../shared/studio-checks.js';
import { comparisonPlan, comparisonState, type MavenComparison } from '../../shared/studio-comparison.js';
import type { Round, TestCase, TestResult, Ticket } from '../../shared/studio.js';
import { javaSource, safeClasses } from './maven.js';
import { field, requireThat, type Input } from './validation.js';

function request(issue: Ticket, data: Input): MavenComparison {
  const round = issue.rounds.at(-1)!;
  const { run, cases, criteria } = comparisonPlan(issue);
  requireThat(!round.review && round.target && data.target === round.target && issue.base === data.base && run === data.run,
    'WRONG_TEST', '请核对本次需求的起点、当前提交和测试结果。');
  return { target: round.target, base: issue.base, run, through: round.tests.length, at: new Date().toISOString(), criteria, cases };
}

export function startComparison(issue: Ticket, data: Input) {
  requireThat(data.trusted === true, 'NEED_TRUST', '请确认允许在本机执行旧版代码和当前测试。', 400);
  const attempt = request(issue, data);
  requireThat(attempt.cases.length, 'NO_COMPARISON', '评审开始前，请先关联本次新增标准的 Maven 用例。');
  (issue.rounds.at(-1)!.comparisons ??= []).push(attempt);
}

export function resolveComparison(issue: Ticket, data: Input) {
  const proposed = request(issue, data);
  const { pending, current } = comparisonState(issue);
  requireThat(pending && (current || !proposed.cases.length), 'NEED_COMPARISON', '请先用本轮测试结果重新验证旧版。');
  const reason = field(data.reason, '继续评审的原因', 1000);
  if (!current) (issue.rounds.at(-1)!.comparisons ??= []).push(proposed);
  (current ?? proposed).decision = { reason, at: new Date().toISOString() };
  return reason;
}

type Scope = { suites: string[]; expected: TestCase[] };

// Only optimize the counterfactual run. The old tree already passed an
// unfiltered run and the new one has to pass another before we get here.
export function comparisonScope(issue: Ticket, prior?: Round, baseTree?: string): Scope | undefined {
  const round = issue.rounds.at(-1)!;
  const attempt = round.comparisons?.at(-1);
  if (issue.job?.kind !== 'compare' || !issue.job.flow?.focusComparison || !prior || !baseTree ||
      prior.tree !== baseTree || prior.target !== issue.previous?.target || !attempt?.cases.length ||
      !round.files?.length || attempt.base !== issue.base || attempt.target !== round.target) return;
  const passed = prior.tests[(latestTests(prior).get('runner:mvn test') ?? 0) - 1];
  const test = round.tests[attempt.run - 1];
  if (!passed?.passed || !passed.report?.cases?.length || !test?.passed || !isMaven(test) || !test.report?.cases?.length ||
      test.target !== round.target || coverage(issue).some(row => row.proof?.run !== attempt.run ||
        (!row.regression && !attempt.cases.some(c => c.criterion === row.criterion)))) return;
  const sources = round.files.map(javaSource);
  if (sources.some(file => !file || file.module)) return;
  const suites = sources.flatMap(file => file?.test ? [file.suite] : []).sort();
  const cases = uniqueCases(test);
  const selected = attempt.cases.map(c => {
    const item = cases.get(caseId(c));
    return item?.outerSuite ?? item?.suite;
  });
  if (!safeClasses(suites) || suites.some(s => !selected.includes(s)) ||
      selected.some(s => !s || !suites.includes(s))) return;
  const expected = test.report.cases.filter(item => item.suite && suites.includes(item.outerSuite ?? item.suite));
  const known = new Set(expected.map(caseId));
  if (known.size !== expected.length || attempt.cases.some(c => !known.has(caseId(c)))) return;
  return { suites, expected };
}

export function finishComparison(attempt: MavenComparison, result: TestResult, scope?: Scope) {
  attempt.checkout = result.target;
  attempt.output = result.output;
  if (result.durationMs !== undefined) attempt.durationMs = result.durationMs;
  if (scope) attempt.suites = scope.suites;
  const report = result.report;
  if (!report?.cases || (!result.passed && !report.failed)) return;
  const { passed, failed, skipped, expected, todo } = report;
  attempt.totals = { passed, failed, skipped, expected, todo };
  const current = uniqueCases(result);
  if (scope && (scope.expected.length !== report.cases.length || scope.expected.some(c => {
    const prior = current.get(caseId(c));
    return !prior || prior.outerSuite !== c.outerSuite || (prior.status === 'skipped') !== (c.status === 'skipped');
  }))) attempt.scopeMismatch = true;
  const linked = new Set<string>();
  for (const item of attempt.cases) {
    const id = caseId(item);
    const old = current.get(id);
    if (old) linked.add(id);
    item.status = old === null ? 'duplicate' : !old ? 'missing' : old.status === 'passed' ? 'same' :
      old.status === 'skipped' ? 'skipped' : old.status === 'failed' ? old.failureKind ?? 'failure' : 'unknown';
  }
  attempt.otherFailures = report.cases.filter(c => c.status === 'failed' && !linked.has(caseId(c))).length;
}
