import type { FailureResolution, Round, TestReport, TestResult, Ticket } from './studio.js';

export const decisions = { retest: '补测已解决', irrelevant: '不适用', risk: '接受风险' } as const;

export function outcome(test: TestResult) {
  return test.passed ? '通过' : test.unverified ? '待核实' : '失败';
}
export function countLabel(report: TestReport) {
  return [report.passed + ' 通过', report.failed && report.failed + ' 失败', report.skipped && report.skipped + ' 跳过',
    report.expected && report.expected + ' 预期失败', report.todo && report.todo + ' 待实现'].filter(Boolean).join(' · ');
}
const testKey = (test: TestResult) => test.source + ':' + test.command;
export function latestTests(round: Round) {
  const latest = new Map<string, number>();
  round.tests.forEach((test, index) => {
    if (test.target === round.target) latest.set(testKey(test), index + 1);
  });
  return latest;
}
function notRetested(before: TestResult, after: TestResult) {
  const known = before.report?.cases ?? [];
  const rerun = after.report?.cases ?? [];
  return known.filter(c => c.status === 'failed' && (
    known.filter(k => k.name === c.name).length !== 1 || rerun.filter(k => k.name === c.name).length !== 1 ||
    !rerun.some(k => k.name === c.name && k.status === 'passed')
  )).map(c => c.name);
}

// Tests are append-only. Their positions survive restart, clock skew and repeated commands.
export function failures(ticket: Ticket) {
  const current = ticket.rounds.at(-1);
  if (!current) return [];
  const latest = latestTests(current);
  const closed = new Map<string, FailureResolution>();
  for (const round of ticket.rounds) {
    for (const item of round.resolutions ?? []) {
      if (item.target === round.target && (round === current || item.decision === 'retest')) closed.set(item.failure, item);
    }
  }
  return ticket.rounds.flatMap(r => r.tests.flatMap((test, i) => {
    if (test.passed) return [];
    const key = r.number + '/' + (i + 1);
    const match = latest.get(testKey(test));
    const next = match && (r !== current || match > i + 1) ? current.tests[match - 1] : undefined;
    const missing = next?.passed ? notRetested(test, next) : [];
    const retest = next?.passed && !missing.length ? match : undefined;
    return [{ key, test, round: r.number, resolution: closed.get(key), retest, missing }];
  }));
}

export function pendingFailures(ticket: Ticket) {
  return failures(ticket).filter(f => !f.resolution);
}

export function testsReady(ticket: Ticket) {
  const round = ticket.rounds.at(-1);
  const last = round?.tests.at(-1);
  return !!round?.target && !!last?.passed && last.target === round.target && !pendingFailures(ticket).length;
}
