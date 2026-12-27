import { caseLabel, coverage, currentPasses, matchingCases, missingCases, selectableCases } from '../../shared/studio-checks.js';
import type { PriorCheck, Round, TestResult, Ticket } from '../../shared/studio.js';
import { field, list, requireThat, type Input } from './validation.js';
export { javaMarkers, testMarkers } from '../../shared/studio-checks.js';

// Freeze only test identities from the actual delivered report. Never carry
// a result, review, manual statement or user-supplied case name into a draft.
export function priorChecks(ticket: Ticket): PriorCheck[] {
  const round = ticket.rounds.at(-1)!;
  const rows = coverage(ticket, round);
  return rows.map(({ text, proof }) => {
    if (!proof?.names?.length || rows.filter(r => r.text === text).length !== 1) return { text };
    const test = round.tests[proof.run - 1];
    const byName = new Map(selectableCases(test).map(({ label, item }) => [label, item]));
    const cases = proof.names.flatMap(label => {
      const item = byName.get(label);
      return item ? [{ suite: item.suite, name: item.name }] : [];
    });
    return cases.length === proof.names.length ? { text, regression: { command: test.command, cases } } : { text };
  });
}

function selection(ticket: Ticket, data: Input) {
  const ids = list(data.checks, '验收标准', ticket.criteria.length, 1);
  requireThat(ids.every((id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0 &&
    id <= ticket.criteria.length) && new Set(ids).size === ids.length, 'INVALID_CHECKS', '请选择当前版本的验收标准。', 400);
  return ids;
}
export function checkTestSelection(issue: Ticket, data: Input) {
  if (data.checks !== undefined) {
    requireThat(data.runner === 'manual' && data.passed === true, 'INVALID_CHECKS', '只能为通过的手动验证指定验收标准。', 400);
  } else if (data.target === undefined) return; // Older clients pin the round via expectedVersion only.
  requireThat(issue.rounds.at(-1)?.target === data.target, 'WRONG_TARGET', '请核对测试版本。');
  if (data.checks === undefined) return;
  const checks = selection(issue, data);
  requireThat(!coverage(issue).some(row => row.regression && checks.includes(row.criterion)),
    'REGRESSION_REQUIRED', '沿用的回归用例需要在当前提交重新运行。');
}
export function recordTest(ticket: Ticket, test: TestResult, data: Input) {
  const round = ticket.rounds.at(-1)!;
  const run = round.tests.push(test);
  if (!test.passed) return;
  const at = test.at;
  if (test.source === 'manual') {
    if (data.checks) for (const criterion of selection(ticket, data)) {
      (round.evidence ??= []).push({ criterion, run, at, via: 'manual' });
    }
    return;
  }
  const rows = coverage(ticket, round);
  ticket.criteria.forEach((_, index) => {
    const criterion = index + 1;
    const matches = matchingCases(ticket, test, criterion);
    if (matches.some(c => c.status !== 'passed')) return;
    const names = matches.map(caseLabel);
    if (names.length !== new Set(names).size) return;
    const prior = rows[index]?.regression;
    if (prior) {
      if (test.command !== prior.command || missingCases(prior.cases, test).length) return;
      const confirmed = [...new Set([...prior.cases.map(caseLabel), ...names])];
      (round.evidence ??= []).push({ criterion, run, at, via: 'case', regression: true, names: confirmed });
    } else if (names.length) {
      (round.evidence ??= []).push({ criterion, run, at, via: 'case', names });
    }
  });
}
export function linkEvidence(ticket: Ticket, round: Round, data: Input) {
  const run = data.run;
  requireThat(round.target && round.target === data.target && round.revision === ticket.revision &&
    typeof run === 'number' && currentPasses(round).includes(run), 'WRONG_TEST', '请核对当前版本的最新通过结果。');
  requireThat(!round.review || round.review.state === 'approved', 'REVIEW_STARTED', '评审进行中，请等待核对结束。');
  const checks = selection(ticket, data);
  const picked = data.caseNumbers === undefined ? undefined : list(data.caseNumbers, '回归用例', checks.length, checks.length);
  const reason = picked ? '负责人从本次报告中选定通过的用例' : field(data.reason, '核对依据', 1000);
  const available = picked && selectableCases(round.tests[run - 1]);
  const rows = coverage(ticket);
  const evidence = checks.map((criterion, index) => {
    requireThat(!rows[criterion - 1].regression, 'REGRESSION_REQUIRED', '请先运行原回归用例。');
    requireThat(!rows[criterion - 1].proof, 'ALREADY_LINKED', '这条标准已经有测试依据。');
    const cases = matchingCases(ticket, round.tests[run - 1], criterion);
    requireThat(!cases.some(c => c.status !== 'passed'), 'SKIPPED_CHECK', '对应的用例没有通过，请补测后再核对。');
    const selected = available?.find(item => item.number === picked?.[index]);
    requireThat(!picked || selected, 'INVALID_CASE', '请选择本次报告中唯一且通过的用例。', 400);
    return { run, criterion, via: 'owner' as const, reason, at: new Date().toISOString(),
      ...(selected && { names: [selected.label] }) };
  });
  (round.evidence ??= []).push(...evidence);
  return checks;
}
