import { coverage, latestTests, selectableCases } from './studio-checks.js';
import type { TestReport, Ticket } from './studio.js';

export const comparisonLabels = {
  assertion: '旧版断言失败', same: '两版都通过', skipped: '旧版跳过', missing: '旧版未找到',
  duplicate: '旧版重名', error: '旧版运行异常', failure: '失败原因不明', unknown: '无法核实',
};
export type ComparisonCase = {
  criterion: number; suite: string; name: string; status: keyof typeof comparisonLabels;
};
export type MavenComparison = {
  base: string; target: string; run: number; through: number; at: string;
  criteria: number[]; cases: ComparisonCase[];
  durationMs?: number; suites?: string[]; scopeMismatch?: true;
  checkout?: string; output?: string; totals?: Omit<TestReport, 'cases' | 'slowest'>; otherFailures?: number;
  decision?: { reason: string; at: string };
};

export function comparisonFiles(files: string[]) {
  return files.filter(file => /(^|\/)src\/test\/java\/.+\.java$/.test(file));
}

export function comparisonComplete(attempt: MavenComparison) {
  return !!attempt.totals && !attempt.scopeMismatch && attempt.otherFailures === 0 && attempt.criteria.length > 0 &&
    attempt.criteria.every(id => attempt.cases.some(c => c.criterion === id)) &&
    attempt.cases.every(c => c.status === 'assertion');
}

// Shared with both review waves. Omit names, paths, logs and decision text.
export function comparisonSummary(attempt: MavenComparison) {
  const checks = attempt.criteria.map(criterion => {
    const cases = attempt.cases.filter(c => c.criterion === criterion);
    const assertions = cases.filter(c => c.status === 'assertion').length;
    const bothPassed = cases.filter(c => c.status === 'same').length;
    return { criterion, assertions, bothPassed, inconclusive: cases.length - assertions - bothPassed,
      missing: !cases.length };
  });
  return { run: attempt.run, base: attempt.base, checks, otherFailures: attempt.otherFailures,
    ...(attempt.suites && { focusedClasses: attempt.suites.length, scopeMismatch: attempt.scopeMismatch }),
    acknowledged: !!attempt.decision, complete: comparisonComplete(attempt) };
}

// Choosing to compare is optional. Once requested, a repair or supplement
// cannot silently drop the selected criteria or inherit an old decision.
export function comparisonState(ticket: Ticket) {
  const round = ticket.rounds.at(-1);
  const previous = ticket.rounds.filter(r => r.revision === ticket.revision && r.comparisons?.length).at(-1)?.comparisons?.at(-1);
  const last = round?.comparisons?.at(-1);
  const current = last && last === previous && last.through === round!.tests.length &&
    last.base === ticket.base && last.target === round!.target ? last : undefined;
  const pending = !!previous && !current?.decision && (!current || !comparisonComplete(current));
  return { current, pending, required: previous?.criteria ?? [] };
}

// Only identifiers from the latest green report are eligible. Inherited
// checks are supposed to pass on both versions and have their own gate.
export function comparisonPlan(ticket: Ticket) {
  const round = ticket.rounds.at(-1)!;
  const run = latestTests(round).get('runner:mvn test') ?? 0;
  const test = round.tests[run - 1];
  const files = comparisonFiles(round.files ?? []);
  const cases: ComparisonCase[] = [];
  if (!round.baseline && round.target && ticket.base && round.target !== ticket.base && test?.passed && files.length &&
      round.files?.some(file => /(^|\/)src\/main\/java\/.+\.java$/.test(file))) {
    const available = new Map(selectableCases(test).map(c => [c.label, c.item]));
    for (const { proof, regression, criterion } of coverage(ticket)) {
      if (regression || proof?.run !== run || !proof.names?.length) continue;
      const selected = proof.names.map(name => available.get(name));
      if (selected.every(c => c?.suite)) {
        for (const item of selected) cases.push({ criterion, suite: item!.suite!, name: item!.name, status: 'unknown' });
      }
    }
  }
  const { required } = comparisonState(ticket);
  return { run, files, cases, criteria: [...new Set([...required, ...cases.map(c => c.criterion)])] };
}
