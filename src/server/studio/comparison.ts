import { caseId, uniqueCases } from '../../shared/studio-checks.js';
import { comparisonPlan, comparisonState, type MavenComparison } from '../../shared/studio-comparison.js';
import type { TestResult, Ticket } from '../../shared/studio.js';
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

export function finishComparison(attempt: MavenComparison, result: TestResult) {
  attempt.checkout = result.target;
  attempt.output = result.output;
  const report = result.report;
  if (!report?.cases || (!result.passed && !report.failed)) return;
  const { passed, failed, skipped, expected, todo } = report;
  attempt.totals = { passed, failed, skipped, expected, todo };
  const current = uniqueCases(result);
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
