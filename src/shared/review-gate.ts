export const gapActions = {
  target_required: '请先确认实现目标',
  blocking_failure: '请先处置失败或明确豁免风险',
  invalid_decision: '原决定已失效，请重新核对证据并确认',
  missing_evidence: '请补充合格的通过证据',
  historical_only: '只有历史证据，请在当前版本补测或说明复用理由',
  unselected: '请选择通过证据并重新生成预览',
};

/** The exact review state a person saw before preparing a decision. */
export type ReviewSnapshot = {
  version: number; cycle: number; baselineId: string; criterionRevisionId: string;
  targetId: string | null; observationId: string | null;
  evidenceCount: number; decisionCount: number; dispositionCount: number;
};

export function sameSnapshot(left: ReviewSnapshot, right: ReviewSnapshot) {
  return (Object.keys(left) as (keyof ReviewSnapshot)[]).every(key => left[key] === right[key]);
}

export type ReviewGap = { criterionId: string; index: number; text: string; reason: keyof typeof gapActions };
export type ReviewGate = { canComplete: boolean; gaps: ReviewGap[] };

export type EvidenceRecheck = {
  criterionId: string;
  index: number;
  status: 'required' | 'current' | 'reused';
  testKeys: string[];
  previousText: string | null;
  previousCycle?: number;
  evidenceId: string;
  actualCommit: string | null;
  targetCommit: string;
  baselineId: string | null;
  targetBaselineId: string;
};
