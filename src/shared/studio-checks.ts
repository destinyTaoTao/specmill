import type { Evidence, FailureResolution, Round, TestCase, TestReport, TestResult, Ticket } from './studio.js';

export const decisions = { retest: '补测已解决', irrelevant: '不适用', risk: '接受风险' } as const;

export function outcome(test: TestResult) {
  return test.passed ? '通过' : test.unverified ? '待核实' : '失败';
}
export function countLabel(report: TestReport) {
  return [report.passed + ' 通过', report.failed && report.failed + ' 失败', report.skipped && report.skipped + ' 跳过',
    report.expected && report.expected + ' 预期失败', report.todo && report.todo + ' 待实现'].filter(Boolean).join(' · ');
}
const testKey = (test: TestResult) => test.source + ':' + test.command;
export const isMaven = (test: TestResult) => test.source === 'runner' && test.command === 'mvn test';
export function latestTests(round: Round) {
  const latest = new Map<string, number>();
  round.tests.forEach((test, index) => {
    if (test.target === round.target) latest.set(testKey(test), index + 1);
  });
  return latest;
}
export function currentPasses(round: Round) {
  return [...latestTests(round).values()].filter(n => round.tests[n - 1].passed).sort((a, b) => b - a);
}
export const proofLabels = { case: '匹配用例', owner: '人工关联', manual: '手动验证' } as const;

// The criterion position belongs to a frozen requirement revision. Run numbers
// are scoped to one integration, so earlier rounds can only be read as history.
export function coverage(ticket: Ticket, round = ticket.rounds.at(-1)) {
  const frozen = ticket.revisions.find(r => r.revision === round?.revision);
  const proofs = new Map<number, Evidence>();
  if (round?.target && frozen) {
    const valid = new Set(currentPasses(round));
    for (const entry of round.evidence ?? []) {
      if (valid.has(entry.run)) proofs.set(entry.criterion, entry);
    }
  }
  return (frozen?.criteria ?? ticket.criteria).map((text, i) => ({ criterion: i + 1, text, proof: proofs.get(i + 1) }));
}
export const caseLabel = (item: TestCase) => item.suite ? item.suite + '#' + item.name : item.name;
const caseId = (item: TestCase) => JSON.stringify([item.suite, item.name]);
function uniqueCases(test: TestResult) {
  const seen = new Map<string, TestCase | null>();
  for (const item of test.report?.cases ?? []) {
    const key = caseId(item);
    seen.set(key, seen.has(key) ? null : item);
  }
  return seen;
}
function notRetested(before: TestResult, after: TestResult) {
  const known = uniqueCases(before);
  const rerun = uniqueCases(after);
  return (before.report?.cases ?? []).filter(c => c.status === 'failed' &&
    (!known.get(caseId(c)) || rerun.get(caseId(c))?.status !== 'passed')).map(caseLabel);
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
    // A Maven confirmation belongs to one run on one target. Even a green
    // supplement cannot silently revive an older human decision.
    const prior = closed.get(key);
    const expired = prior?.decision === 'retest' && (isMaven(test)
      ? !retest || prior.target !== current.target || prior.retest !== retest
      : next && !retest);
    const resolution = expired ? undefined : prior;
    return [{ key, test, round: r.number, resolution, retest, missing }];
  }));
}

export function pendingFailures(ticket: Ticket) {
  return failures(ticket).filter(f => !f.resolution);
}

// A failure from an earlier round is a reason to test the new code first.
// The board and the test page should point to the same action.
export function nextTestAction(ticket: Ticket) {
  const open = pendingFailures(ticket);
  if (!open.length) return 'run';
  if (open.every(f => isMaven(f.test))) {
    const last = ticket.rounds.at(-1)?.tests.at(-1);
    if (!last) return 'run';
    if (open.every(f => f.retest)) return 'confirm';
    if (last.report?.failed && open.some(f => f.test === last)) return 'repair';
  }
  return 'resolve';
}

export function repairHint(ticket: Ticket) {
  const names = new Map<string, TestCase>();
  for (const { test, retest } of pendingFailures(ticket)) {
    if (retest || !isMaven(test)) continue;
    for (const item of test.report?.cases ?? []) {
      if (item.status === 'failed' && item.suite) names.set(caseId(item), item);
    }
  }
  if (!names.size) return '';
  const heading = '请修复以下用例，保留原断言，用 mvn test 复测。';
  const more = names.size > 5 ? '共 ' + names.size + ' 项，以下是前 5 项。' : '';
  const examples = [...names.values()].slice(0, 5);
  const shared = examples.length > 1 && examples.every(c => c.suite === examples[0].suite);
  const rows = shared ? [examples[0].suite, ...examples.map(c => '- ' + c.name)] : examples.map(caseLabel);
  return [heading + more, ...rows].join('\n');
}

export function testsReady(ticket: Ticket) {
  const round = ticket.rounds.at(-1);
  const last = round?.tests.at(-1);
  return !!round?.target && !!last?.passed && last.target === round.target && !pendingFailures(ticket).length;
}
