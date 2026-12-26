import { caseLabel, coverage, currentPasses } from '../../shared/studio-checks.js';
import { ticketKey, type Round, type TestResult, type Ticket } from '../../shared/studio.js';
import { field, list, requireThat, type Input } from './validation.js';

export function testMarkers(ticket: Ticket) {
  return ticket.criteria.map((_, i) => '[' + ticketKey(ticket.number) + '.V' + ticket.revision + '.C' + (i + 1) + ']');
}
// The default Surefire reporter normally writes method identifiers, even
// when JUnit exposes a different @DisplayName in an IDE.
const javaPrefix = (ticket: Ticket, criterion: number) =>
  's' + ticketKey(ticket.number).slice(2) + 'v' + ticket.revision + 'c' + criterion + '_';
export function javaMarkers(ticket: Ticket) {
  return ticket.criteria.map((_, i) => javaPrefix(ticket, i + 1));
}
function selection(ticket: Ticket, data: Input) {
  const ids = list(data.checks, '验收标准', ticket.criteria.length, 1);
  requireThat(ids.every((id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0 &&
    id <= ticket.criteria.length) && new Set(ids).size === ids.length, 'INVALID_CHECKS', '请选择当前版本的验收标准。', 400);
  return ids;
}
export function checkTestSelection(issue: Ticket, data: Input) {
  if (data.checks === undefined) return;
  requireThat(data.runner === 'manual' && data.passed === true, 'INVALID_CHECKS', '只能为通过的手动验证指定验收标准。', 400);
  requireThat(issue.rounds.at(-1)?.target === data.target, 'WRONG_TARGET', '请核对测试版本。');
  selection(issue, data);
}
function matching(ticket: Ticket, test: TestResult, criterion: number, marker: string) {
  const text = ticket.criteria[criterion - 1];
  const unique = ticket.criteria.filter(t => t === text).length === 1;
  const prefix = javaPrefix(ticket, criterion);
  return (test.report?.cases ?? []).filter(c => c.name === marker || c.name.startsWith(marker + ' ') ||
    (test.source === 'runner' && test.command === 'mvn test' && c.suite && c.name.startsWith(prefix) &&
      c.name.slice(prefix.length).trim().length > 0) ||
    (unique && c.name === text));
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
  testMarkers(ticket).forEach((marker, index) => {
    const criterion = index + 1;
    const matches = matching(ticket, test, criterion, marker);
    if (!matches.length || matches.some(c => c.status !== 'passed')) return;
    const names = matches.map(caseLabel);
    if (names.length === new Set(names).size) {
      (round.evidence ??= []).push({ criterion, run, at, via: 'case', names });
    }
  });
}
export function linkEvidence(ticket: Ticket, round: Round, data: Input) {
  const run = data.run;
  requireThat(round.target && round.target === data.target && round.revision === ticket.revision &&
    typeof run === 'number' && currentPasses(round).includes(run), 'WRONG_TEST', '请核对当前版本的最新通过结果。');
  requireThat(!round.review || round.review.state === 'approved', 'REVIEW_STARTED', '评审进行中，请等待核对结束。');
  const reason = field(data.reason, '核对依据', 1000);
  const checks = selection(ticket, data);
  const rows = coverage(ticket);
  const markers = testMarkers(ticket);
  for (const criterion of checks) {
    requireThat(!rows[criterion - 1].proof, 'ALREADY_LINKED', '这条标准已经有测试依据。');
    const cases = matching(ticket, round.tests[run - 1], criterion, markers[criterion - 1]);
    requireThat(!cases.some(c => c.status !== 'passed'), 'SKIPPED_CHECK', '对应的用例没有通过，请补测后再核对。');
    (round.evidence ??= []).push({ run, criterion, via: 'owner', reason, at: new Date().toISOString() });
  }
  return checks;
}
