import type Database from 'better-sqlite3';
import { startRequestId, testRunners, type TestRunStart } from '../../shared/test-run.js';
import type { WriterGrant } from './writer-guard.js';

const id = { type: 'string', minLength: 1, maxLength: 128 };
export const testRunSchema = {
  type: 'object', additionalProperties: false,
  required: ['changeId', 'baselineId', 'requestId', 'runner', 'commandSha256', 'nodeVersion', 'platform'],
  properties: {
    changeId: id, baselineId: id, requestId: id, runner: { type: 'string', enum: testRunners },
    commandSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    nodeVersion: { type: 'string', pattern: '^v[0-9.]{1,32}$' }, platform: { type: 'string', pattern: '^[a-z0-9-]{1,32}$' },
  },
};

export function lastFailure(db: Database.Database, changeId: string, cycle: number) {
  const row = db.prepare("SELECT id FROM evidence_records WHERE change_id = ? AND cycle = ? AND result = 'failed' ORDER BY rowid DESC LIMIT 1")
    .get(changeId, cycle) as { id: string } | undefined;
  return row?.id;
}

// A new request ID or a different test mapping cannot make an already imported report newer.
// Use the earliest known failure boundary, including before any failure, even across restore.
export function reportBoundary(db: Database.Database, changeId: string, cycle: number, sha256: string, priorFailureId: string) {
  return db.prepare(`SELECT f.id AS failureId FROM executions e
    JOIN execution_requests r ON r.execution_id = e.id
    LEFT JOIN evidence_records f ON f.id = json_extract(e.upload_context_json, '$.priorFailureId')
      AND f.change_id = e.change_id AND f.cycle = ? AND f.result = 'failed'
    WHERE e.change_id = ? AND json_valid(r.fingerprint) AND json_extract(r.fingerprint, '$[2].report.sha256') = ?
      AND (f.id IS NULL OR f.rowid < (SELECT rowid FROM evidence_records WHERE id = ?))
    ORDER BY f.rowid ASC LIMIT 1`).get(cycle, changeId, sha256, priorFailureId) as { failureId: string | null } | undefined;
}

type Start = TestRunStart & WriterGrant & { cycle: number; priorFailureId?: string };

// A completed run must reference its own, clean, server-observed start in the same writer session.
export function readTestStart(db: Database.Database, id: string, grant: WriterGrant, changeId: string, cycle: number,
  workspaceId: string, bindingVersion: number, requestId: string, baselineId: string, commit: string) {
  const row = db.prepare(`SELECT o.data_json AS data, o.created_at AS observedAt FROM workspace_observations o
    JOIN observation_requests r ON r.observation_id = o.id
    WHERE o.id = ? AND o.workspace_id = ? AND o.binding_version = ? AND r.request_id = ?`)
    .get(id, workspaceId, bindingVersion, startRequestId(requestId)) as { data: string; observedAt: string } | undefined;
  if (!row) return;
  const { testRun, head, dirty, stable } = JSON.parse(row.data) as { testRun?: Start; head: string; dirty: boolean; stable: boolean };
  if (!testRun || testRun.changeId !== changeId || testRun.baselineId !== baselineId || testRun.requestId !== requestId ||
    testRun.cycle !== cycle || !grant.writerSessionId || testRun.writerSessionId !== grant.writerSessionId ||
    testRun.generation !== grant.generation || head !== commit || dirty !== false || stable !== true) return;
  const { runner, commandSha256, nodeVersion, platform, priorFailureId } = testRun;
  return { priorFailureId, metadata: { runner, commandSha256, nodeVersion, platform, observationId: id, observedAt: row.observedAt, beforeHead: head } };
}
