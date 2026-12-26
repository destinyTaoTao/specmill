import { stripVTControlCharacters } from 'node:util';
import type { CaseStatus, TestCase, TestReport } from '../../shared/studio.js';

const empty = (): TestReport => ({ passed: 0, failed: 0, skipped: 0, todo: 0, expected: 0 });
function counts(report: TestReport) {
  return report.passed + report.failed + report.skipped + report.todo + report.expected;
}
// Keep counts when individual rows are absent. Never infer case associations
// from an incomplete list, including truncated reports and suite headings.
function attach(report: TestReport, cases: TestCase[]) {
  if (counts(report) > 1000 || cases.length !== counts(report) || cases.some(c => !c.name || c.name.length > 300)) return report;
  const check = empty();
  for (const item of cases) check[item.status]++;
  if (Object.entries(check).some(([k, n]) => n !== report[k as CaseStatus])) return report;
  report.cases = cases;
  return report;
}
function python(text: string) {
  const match = /^Ran (\d+) tests? in [^\n]+\n\n(OK|FAILED)(?: \(([^)]*)\))?$/m.exec(text);
  if (!match || (text.match(/^Ran \d+ tests? in /gm)?.length ?? 0) !== 1) return;
  const report = empty();
  for (const pair of match[3]?.split(', ') ?? []) {
    const [key, raw] = pair.split('=');
    if (!/^\d+$/.test(raw)) return;
    if (key === 'skipped') report.skipped = Number(raw);
    else if (key === 'expected failures') report.expected = Number(raw);
    else if (['failures', 'errors', 'unexpected successes'].includes(key)) report.failed += Number(raw);
    else return;
  }
  report.passed = Number(match[1]) - counts(report);
  if (report.passed < 0 || (match[2] === 'FAILED') !== (report.failed > 0)) return;
  const cases: TestCase[] = [];
  for (const item of text.matchAll(/^([^\n]+) \.\.\. (ok|FAIL|ERROR|expected failure|unexpected success|skipped .*)$/gm)) {
    const status = item[2] === 'ok' ? 'passed' : item[2].startsWith('skipped ') ? 'skipped' :
      item[2] === 'expected failure' ? 'expected' : 'failed';
    cases.push({ name: item[1], status });
  }
  return attach(report, cases);
}
function node(text: string) {
  const summaries = [...text.matchAll(/^(#|ℹ) tests (\d+)\n\1 suites \d+\n\1 pass (\d+)\n\1 fail (\d+)\n\1 cancelled (\d+)\n\1 skipped (\d+)\n\1 todo (\d+)$/gm)];
  if (summaries.length !== 1) return;
  const [, prefix, total, pass, fail, cancel, skip, todo] = summaries[0];
  const report = { ...empty(), passed: Number(pass), failed: Number(fail) + Number(cancel), skipped: Number(skip), todo: Number(todo) };
  if (counts(report) !== Number(total)) return;
  const cases: TestCase[] = [];
  if (prefix === '#') {
    for (const m of text.matchAll(/^ *(not )?ok \d+ - (.+)$/gm)) {
      const [name, directive] = m[2].split(/ # (SKIP|TODO)\b/);
      cases.push({ name, status: directive === 'SKIP' ? 'skipped' : directive === 'TODO' ? 'todo' : m[1] ? 'failed' : 'passed' });
    }
  } else {
    for (const m of text.matchAll(/^ *([✔✖﹣]) (.+) \([\d.]+ms\)(?: # (SKIP|TODO).*)?$/gm)) {
      cases.push({ name: m[2], status: m[3] === 'TODO' ? 'todo' : m[1] === '﹣' ? 'skipped' : m[1] === '✖' ? 'failed' : 'passed' });
    }
  }
  // Node treats loading an empty test file as a passing anonymous file test.
  // A filename alone cannot attest that even one case actually ran.
  const fileOnly = (c: TestCase) => c.status === 'passed' && /\.[cm]?[jt]sx?$/i.test(c.name);
  report.passed -= cases.filter(fileOnly).length;
  if (report.passed < 0) return;
  return attach(report, cases.filter(c => !fileOnly(c)));
}
function npm(text: string) {
  if (/\bno tests? (?:found|specified)\b/i.test(text)) return;
  const lines = text.split('\n').map(s => s.trim()).filter(s => /^Tests:?\s+\d+ /.test(s));
  if (lines.length === 1) {
    // Jest and Vitest distinguish the number of files/suites from the number of tests.
    const m = /^Tests:?\s+(.+?)(?: \((\d+)\)|, (\d+) total)$/.exec(lines[0]);
    if (!m) return;
    const report = empty();
    for (const part of m[1].split(/, | \| /)) {
      const count = /^(\d+) (passed|failed|skipped|todo|pending)$/.exec(part);
      if (!count) return;
      const status = count[2] === 'pending' ? 'todo' : count[2] as CaseStatus;
      report[status] += Number(count[1]);
    }
    return counts(report) === Number(m[2] ?? m[3]) ? report : undefined;
  }
  const mocha = [...text.matchAll(/^ *(\d+) passing \([\d.]+(?:ms|s|m)\) *$/gm)];
  if (!lines.length && mocha.length === 1) return {
    ...empty(), passed: Number(mocha[0][1]), failed: Number(/^ *(\d+) failing *$/m.exec(text)?.[1] ?? 0),
    todo: Number(/^ *(\d+) pending *$/m.exec(text)?.[1] ?? 0),
  };
}
export function testReport(runner: string, output: string) {
  const text = stripVTControlCharacters(output).replaceAll('\r', '');
  if (runner === 'python') return python(text);
  if (runner === 'node' || /^(?:#|ℹ) tests \d+$/m.test(text)) return node(text);
  return npm(text);
}
