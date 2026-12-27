import type { Evidence, FailureResolution, Round, TestCase, TestReport, TestResult, Ticket } from './studio.js';

export const decisions = { retest: '补测已解决', irrelevant: '不适用', risk: '接受风险' } as const;
export const testCommands = { node: 'node --test', npm: 'npm test', maven: 'mvn test', python: 'python -B -m unittest discover' } as const;
export type TestRunner = keyof typeof testCommands;

// Recognition affects the button label only. Every execution still needs a
// fresh affirmative request tied to the version the owner is looking at.
export function repeatCommand(ticket: Ticket, runner: string) {
  if (!Object.hasOwn(testCommands, runner)) return;
  const command = testCommands[runner as TestRunner];
  const used = ticket.rounds.some(r => r.revision === ticket.revision && r.target &&
    r.tests.some(t => t.source === 'runner' && t.target === r.target && t.command === command));
  if (used || coverage(ticket).some(row => row.regression?.command === command)) return command;
}

// Only recommend built-in runners. A manual record can have an identical title.
export function recommendedTest(ticket: Ticket) {
  const runnerFor = (command?: string) => (Object.keys(testCommands) as TestRunner[]).find(key => testCommands[key] === command);
  const failure = pendingFailures(ticket).find(f => !f.retest && f.test.source === 'runner');
  const rerun = runnerFor(failure?.test.command);
  if (rerun) return { runner: rerun, reason: '复测上次失败的命令' };
  const gaps = regressionGaps(ticket);
  const regression = runnerFor((gaps.find(gap => !gap.run) ?? gaps[0])?.command);
  if (regression) return { runner: regression, reason: '沿用标准需要重跑原用例' };
  const runner = ticket.rounds.at(-1)?.suggestedRunner;
  const source = { maven: '根目录 pom.xml', npm: 'package.json 的 test 脚本', node: 'Node.js 测试文件', python: 'unittest 测试文件' };
  if (runner) return { runner, reason: '已识别' + source[runner] };
}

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
export const ticketKey = (n: number) => 'S-' + String(n).padStart(3, '0');
const marker = (ticket: Ticket, criterion: number) =>
  '[' + ticketKey(ticket.number) + '.V' + ticket.revision + '.C' + criterion + ']';
// Surefire usually writes method identifiers even when the IDE shows @DisplayName.
const javaPrefix = (ticket: Ticket, criterion: number) =>
  's' + ticketKey(ticket.number).slice(2) + 'v' + ticket.revision + 'c' + criterion + '_';
export const testMarkers = (ticket: Ticket) => ticket.criteria.map((_, i) => marker(ticket, i + 1));
export const javaMarkers = (ticket: Ticket) => ticket.criteria.map((_, i) => javaPrefix(ticket, i + 1));

// Use the same matches to grant proof and to explain why proof was withheld.
export function matchingCases(ticket: Ticket, test: TestResult, criterion: number) {
  const text = ticket.criteria[criterion - 1];
  const unique = ticket.criteria.filter(t => t === text).length === 1;
  const cases = test.report?.cases ?? [];
  // Imported projects may use numbers assigned by a different workbench.
  if (ticket.rounds.at(-1)?.baseline) return cases.filter(c => unique && c.name === text);
  const tag = marker(ticket, criterion);
  const prefix = javaPrefix(ticket, criterion);
  const existing = new Set(test.preexisting);
  return cases.filter(c => c.name === tag || c.name.startsWith(tag + ' ') ||
    (isMaven(test) && c.suite && !existing.has(c.name) && c.name.startsWith(prefix) && c.name.slice(prefix.length).trim().length > 0) ||
    (unique && c.name === text));
}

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
  return (frozen?.criteria ?? ticket.criteria).map((text, i) => {
    const regression = ticket.previous?.checks?.find(check => check.text === text)?.regression;
    const proof = proofs.get(i + 1);
    return { criterion: i + 1, text, regression, proof: !regression || proof?.regression ? proof : undefined };
  });
}
export const caseLabel = (item: Pick<TestCase, 'suite' | 'name'>) => item.suite ? item.suite + '#' + item.name : item.name;
// Numbers are one-based positions in this run, never stable IDs. Require
// an unambiguous label as it is also the human-readable evidence on disk.
export function selectableCases(test: TestResult) {
  const cases = test.source === 'runner' && test.passed ? test.report?.cases ?? [] : [];
  const seen = new Map<string, number>();
  for (const item of cases) seen.set(caseLabel(item), (seen.get(caseLabel(item)) ?? 0) + 1);
  return cases.flatMap((item, index) => item.status === 'passed' && seen.get(caseLabel(item)) === 1
    ? [{ number: index + 1, label: caseLabel(item), item }] : []);
}

// Imported JUnit identifiers can belong to a different workbench. Only offer
// a complete, unambiguous draft. This never participates in matchingCases.
export function numberedDraft(round: Round, run: number, criteria: string[]) {
  if (!round.baseline || criteria.length < 2 || new Set(criteria).size !== criteria.length ||
    !currentPasses(round).includes(run)) return;
  const test = round.tests[run - 1];
  if (!isMaven(test)) return;
  const options = new Set(selectableCases(test).map(c => c.number));
  const numbers: Record<number, number> = {};
  for (const [index, item] of (test.report?.cases ?? []).entries()) {
    const marker = /^s\d{3,}v[1-9]\d*c([1-9]\d*)_.+/.exec(item.name);
    if (!marker) continue;
    const key = Number(marker[1]);
    if (!item.suite || key > criteria.length || numbers[key] || !options.has(index + 1)) return;
    numbers[key] = index + 1;
  }
  if (Object.keys(numbers).length === criteria.length) return numbers;
}
export const caseId = (item: Pick<TestCase, 'suite' | 'name'>) => JSON.stringify([item.suite, item.name]);
export function uniqueCases(test: TestResult) {
  const seen = new Map<string, TestCase | null>();
  for (const item of test.report?.cases ?? []) {
    const key = caseId(item);
    seen.set(key, seen.has(key) ? null : item);
  }
  return seen;
}
export function missingCases(required: Pick<TestCase, 'suite' | 'name'>[], test?: TestResult) {
  const current = test && uniqueCases(test);
  return required.flatMap(item => {
    const match = current?.get(caseId(item));
    if (match?.status === 'passed') return [];
    const reason = !test ? '未运行' : match === null ? '重名' : !match ? '未找到' :
      match.status === 'skipped' ? '已跳过' : '未通过';
    return [{ name: caseLabel(item), reason }];
  });
}
export function regressionGaps(ticket: Ticket) {
  if (!ticket.previous?.checks?.length) return [];
  const round = ticket.rounds.at(-1);
  if (!round?.target) return [];
  const latest = latestTests(round);
  return coverage(ticket, round).flatMap(({ criterion, text, regression, proof }) => {
    if (!regression || proof) return [];
    const run = latest.get('runner:' + regression.command);
    const result = run ? round.tests[run - 1] : undefined;
    const extra = result ? matchingCases(ticket, result, criterion) : [];
    const all = new Map([...regression.cases, ...extra].map(c => [caseId(c), c]));
    return [{ criterion, text, command: regression.command, run, missing: missingCases([...all.values()], result) }];
  });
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

// An offer for owner review, never a resolution. All failures in this
// sequence must have a complete retest on the current integration.
export function flowRetests(ticket: Ticket, flow = ticket.pausedFlow) {
  const round = ticket.rounds.at(-1);
  const last = round?.tests.at(-1);
  if (ticket.stage !== 'test' || !flow || flow.runner !== 'maven' || !round?.target || !last?.passed ||
    !isMaven(last) || last.target !== round.target || coverage(ticket).some(row => !row.proof) ||
    regressionGaps(ticket).length) return [];
  const pending = pendingFailures(ticket);
  return pending.every(p => p.round >= flow.startRound && p.round < round.number && isMaven(p.test) &&
    p.retest === round.tests.length) ? pending : [];
}

// A failure from an earlier round is a reason to test the new code first.
// The board and the test page should point to the same action.
export function nextTestAction(ticket: Ticket) {
  const open = pendingFailures(ticket);
  if (!open.length) return ticket.rounds.at(-1)?.tests.at(-1)?.passed && regressionGaps(ticket).length ? 'regression' : 'run';
  if (open.every(f => isMaven(f.test))) {
    const last = ticket.rounds.at(-1)?.tests.at(-1);
    if (!last) return 'run';
    if (open.every(f => f.retest)) return 'confirm';
    if (last.report?.failed && open.some(f => f.test === last)) return 'repair';
  }
  return 'resolve';
}

export function repairHint(ticket: Ticket) {
  if (nextTestAction(ticket) === 'regression') {
    const names = regressionGaps(ticket).flatMap(g => g.missing.map(item => item.reason + ' · ' + item.name)).slice(0, 5);
    return ['请恢复以下回归用例，保留原有名称和断言，重新运行原测试。', ...names].join('\n');
  }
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
  return !!round?.target && !!last?.passed && last.target === round.target && !pendingFailures(ticket).length && !regressionGaps(ticket).length;
}
