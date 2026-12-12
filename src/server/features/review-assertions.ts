import type Database from 'better-sqlite3';
import { assertionSpec, requestedAssertions, validChecks, type AssertionFinding, type SourceChecks } from '../../shared/assertions.js';
import type { Report } from './test-collection.js';

type Candidate = { executionId: string; formal: boolean; healthy: boolean; matchesBaseline: boolean; matchesTarget: boolean };

// The immutable original run command is exported with its receipt. Never infer checks from free-form notes.
// Owner and writer commands share the first three entries. Old or unreadable receipts give no coverage.
function sourceChecks(fingerprint: string, changeId: string, baselineId: string, requested: Map<string, Set<string>>) {
  const checks = new Map<string, SourceChecks>();
  let command;
  try { command = JSON.parse(fingerprint); } catch { return checks; }
  if (!Array.isArray(command) || command[0] !== 'run' || command[1] !== changeId) return checks;
  const report = command[2]?.report as Report | undefined;
  if (report?.baselineId !== baselineId || !Array.isArray(report.tests)) return checks;
  for (const test of report.tests) {
    const source = test?.assertions;
    const expected = requested.get(test?.key);
    if (!source || !expected || !validChecks(source.checks, expected) || typeof source.file !== 'string' ||
        !/^[^/\\:\x00-\x1f]{1,255}$/.test(source.file) || !/^[a-f0-9]{64}$/.test(source.sha256)) continue;
    checks.set(test.key, source);
  }
  return checks;
}

export function reviewAssertions(db: Database.Database, changeId: string, baselineId: string, criteria: { text: string }[]) {
  const requested = requestedAssertions(criteria);
  const cache = new Map<string, Map<string, SourceChecks>>();
  return (criterion: { text: string; evidence: Candidate[] }): AssertionFinding[] | undefined => {
    const spec = assertionSpec(criterion.text);
    if (!spec) return;
    const latest = criterion.evidence.find(item => item.formal && item.healthy && item.matchesBaseline && item.matchesTarget);
    if (latest && !cache.has(latest.executionId)) {
      const row = db.prepare('SELECT fingerprint FROM execution_requests WHERE execution_id = ?').get(latest.executionId) as { fingerprint: string } | undefined;
      cache.set(latest.executionId, sourceChecks(row?.fingerprint ?? '', changeId, baselineId, requested));
    }
    const source = latest && cache.get(latest.executionId)?.get(spec.key);
    return spec.fields.map(field => {
      const check = source?.checks.find(item => item.field === field);
      return source && check ? { key: spec.key, field, status: check.status, file: source.file, line: check.line }
        : { key: spec.key, field, status: 'unchecked' };
    });
  };
}
