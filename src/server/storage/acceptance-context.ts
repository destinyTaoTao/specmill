import type Database from 'better-sqlite3';

export function confirmedTarget(db: Database.Database, changeId: string) {
  const target = db.prepare(`SELECT id, commit_sha AS commitSha, workspace_id AS workspaceId, status, confirmed_at AS confirmedAt
    FROM acceptance_targets WHERE change_id = ? AND status = 'confirmed' AND confirmation_order IS NOT NULL
    ORDER BY confirmation_order DESC LIMIT 1`).get(changeId) as
    { id: string; commitSha: string; workspaceId: string; status: string; confirmedAt: string } | undefined;
  const targetOrderUncertain = !target && Boolean(db.prepare("SELECT 1 FROM acceptance_targets WHERE change_id = ? AND status = 'confirmed' LIMIT 1").get(changeId));
  return { target: target ?? null, targetOrderUncertain };
}

export function blockingFailures(db: Database.Database, changeId: string, cycle: number, baselineId: string, criterionId: string | null, targetId: string | null) {
  // 失败沿同周期的条件 ID 追踪。修订内容改变时适用性仍待判断，不能因重冻而解除。
  // 处置和豁免则只对作出决定时的基线与目标生效。已移除的条件只保留历史。
  return db.prepare(`SELECT e.id, e.rowid AS registrationOrder, e.actual_commit AS actualCommit, e.notes, e.baseline_id AS baselineId,
      e.criterion_id AS criterionId, e.execution_id AS executionId FROM evidence_records e
    WHERE e.change_id = @changeId AND e.cycle = @cycle AND e.baseline_id IS NOT NULL
      AND e.criterion_id IN (SELECT json_extract(item.value, '$.id') FROM baselines b, json_each(b.criteria_json) item
        WHERE b.id = @baselineId AND b.change_id = @changeId)
      AND (@criterionId IS NULL OR e.criterion_id = @criterionId) AND e.result = 'failed'
      AND NOT EXISTS (SELECT 1 FROM failure_dispositions d WHERE d.failure_evidence_id = e.id AND d.change_id = @changeId
        AND d.cycle = @cycle AND d.baseline_id = @baselineId AND d.criterion_id = e.criterion_id AND d.target_id = @targetId)
      AND NOT EXISTS (SELECT 1 FROM decisions w WHERE w.change_id = e.change_id AND w.cycle = e.cycle AND w.baseline_id = @baselineId
        AND w.criterion_id = e.criterion_id AND w.target_id = @targetId AND w.result = 'waived' AND w.superseded_by IS NULL
        AND EXISTS (SELECT 1 FROM json_each(w.evidence_ids_json) WHERE value = e.id))
    ORDER BY e.created_at, e.id`).all({ changeId, cycle, baselineId, criterionId, targetId }) as {
    id: string; registrationOrder: number; actualCommit: string | null; notes: string; baselineId: string; criterionId: string; executionId: string;
  }[];
}

// Only compare positions within the same live snapshot. The stored reference is an evidence ID,
// so an export/import can renumber SQLite rows without changing the relation.
export function retestThrough(db: Database.Database, changeId: string, cycle: number, executionId: string) {
  const row = db.prepare(`SELECT f.rowid AS registrationOrder FROM executions r
    JOIN evidence_records f ON f.id = json_extract(r.upload_context_json, '$.priorFailureId')
    WHERE r.id = ? AND r.change_id = ? AND r.cycle = ? AND r.result = 'passed'
      AND f.change_id = r.change_id AND f.cycle = r.cycle AND f.result = 'failed'`)
    .get(executionId, changeId, cycle) as { registrationOrder: number } | undefined;
  return row?.registrationOrder ?? 0;
}
