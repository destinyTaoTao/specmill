import { caseId, coverage, isMaven, matchingCases, uniqueCases } from './studio-checks.js';
import type { TestCase, TestResult, Ticket } from './studio.js';

const failureKinds = { assertion: '断言失败', error: '运行异常', failure: '原因待核实' };

export function duration(ms: number) {
  if (ms < 1000) return Math.round(ms) + ' 毫秒';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return (ms / 1000).toFixed(1) + ' 秒';
  return Math.floor(seconds / 60) + ' 分 ' + seconds % 60 + ' 秒';
}

export function frame(item: TestCase) {
  const name = item.suite?.split(':').at(-1)?.split('.').at(-1);
  const position = item.line && name && /^[\p{L}_][\p{L}\p{N}_]*$/u.test(name) ? name + '.java:' + item.line : '';
  return [item.failureKind && failureKinds[item.failureKind], position].filter(Boolean).join(' · ');
}

// Explain only what the pinned run identifies. A line is in the test, not
// necessarily in the implementation that should change.
export function failureLocation(ticket: Ticket, test: TestResult, item: TestCase) {
  const round = ticket.rounds.find(r => r.tests.includes(test));
  const id = caseId(item);
  let check = '';
  if (round && !round.baseline && round.target === test.target && round.revision === ticket.revision &&
      isMaven(test) && uniqueCases(test).get(id) === item) {
    const single = { ...test, report: { ...test.report!, cases: [item] } };
    const rows = coverage(ticket, round).filter(({ criterion, regression }) =>
      (regression?.command === test.command && regression.cases.some(c => caseId(c) === id)) ||
      matchingCases(ticket, single, criterion).length);
    if (rows.length === 1) check = (rows[0].regression ? '回归标准 ' : '标准 ') + rows[0].criterion;
  }
  return [check, frame(item)].filter(Boolean).join(' · ');
}
