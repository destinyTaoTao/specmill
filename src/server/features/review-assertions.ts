import type Database from 'better-sqlite3';
import { assertionSpec, requestedAssertions, validChecks, type AssertionFinding, type SourceChecks } from '../../shared/assertions.js';
import type { Report } from './test-collection.js';
import { withTestAdvice } from '../../shared/test-advice.js';

type Candidate = { executionId: string; formal: boolean; healthy: boolean; matchesBaseline: boolean };

// The immutable original run command is exported with its receipt. Never infer checks from free-form notes.
// Owner and writer commands share the first three entries. Old or unreadable receipts give no coverage.
function sourceChecks(fingerprint: string, changeId: string, baselineId: string, requested: Map<string, Set<string>>) {
  const checks = new Map<string, SourceChecks>();
  let command;
  try { command = JSON.parse(fingerprint); } catch { return checks; }
  if (!Array.isArray(command) || command[0] !== 'run' || command[1] !== changeId) return checks;
  const report = command[2]?.report as Report | undefined;
  if (report?.baselineId !== baselineId || !Array.isArray(report.tests) ||
      !['vitest', 'junit'].includes(report.framework) || new Set(report.tests.map(test => test?.key)).size !== report.tests.length) return checks;
  for (const test of report.tests) {
    const source = test?.assertions;
    const expected = requested.get(test?.key);
    if (!source || !expected || test.result !== 'passed' || !validChecks(source.checks, expected) || typeof source.file !== 'string' ||
        (report.framework === 'junit' && !source.file.endsWith('.py')) ||
        (test.file !== source.file && !(report.framework === 'junit' && test.file === 'junit.xml')) ||
        !/^[^/\\:\x00-\x1f]{1,255}$/.test(source.file) || !/^[a-f0-9]{64}$/.test(source.sha256)) continue;
    checks.set(test.key, source);
  }
  return checks;
}

export function reviewAssertions(db: Database.Database, changeId: string, baselineId: string, criteria: { text: string; evidence: Candidate[] }[]) {
  const requested = requestedAssertions(criteria);
  const cache = new Map<string, Map<string, SourceChecks>>();
  const ids = new Set<string>();
  for (const criterion of criteria) {
    if (!assertionSpec(criterion.text)) continue;
    for (const item of criterion.evidence) {
      if (item.formal && item.healthy && item.matchesBaseline) ids.add(item.executionId);
    }
  }
  // Receipts are keyed by request ID. Scan them once for the executions referenced by this review.
  if (ids.size) {
    const receipts = db.prepare(`SELECT execution_id AS id, fingerprint FROM execution_requests
      WHERE execution_id IN (SELECT value FROM json_each(?))`).iterate(JSON.stringify([...ids])) as Iterable<{ id: string; fingerprint: string }>;
    for (const row of receipts) cache.set(row.id, sourceChecks(row.fingerprint, changeId, baselineId, requested));
  }
  return (text: string, evidence?: Candidate): AssertionFinding[] | undefined => {
    const spec = assertionSpec(text);
    if (!spec) return;
    // Only the selected execution can describe its own checks. A previous baseline may declare different fields.
    const executionId = evidence?.formal && evidence.healthy && evidence.matchesBaseline ? evidence.executionId : undefined;
    const source = executionId ? cache.get(executionId)?.get(spec.key) : undefined;
    return spec.fields.map(field => {
      const check = source?.checks.find(item => item.field === field);
      return source && check ? withTestAdvice({ key: spec.key, field, status: check.status, issue: check.issue, file: source.file, line: check.line })
        : { key: spec.key, field, status: 'unchecked' };
    });
  };
}
