import { describe, expect, it } from 'vitest';
import { renderCheck, summarizeCheck } from '../../src/cli/evidence-check.js';

const run = { executionId: 'run', baselineId: 'base', claimedCommit: 'a'.repeat(40), claimedClean: true, result: 'passed' };
const outcome = { criterionId: 'limit', result: 'passed' };
function review() {
  const criterion = { criterionId: 'limit', index: 1, text: '[test:recent] 最近 40 条' };
  const evidence = { executionId: run.executionId, actualCommit: run.claimedCommit, baselineId: 'base',
    formal: true, healthy: true, matchesBaseline: true, matchesTarget: true };
  return {
    context: { cycle: 1, phase: 'Reviewing', baselineId: 'base', targetOrderUncertain: false,
      target: { id: 'target', status: 'confirmed', commitSha: run.claimedCommit } },
    snapshot: { cycle: 1, baselineId: 'base', targetId: 'target' },
    criteria: [{ ...criterion, blockingFailures: [], decision: null, evidence: [evidence] }],
    gate: { canComplete: false, gaps: [{ ...criterion, reason: 'unselected' }] },
  };
}

describe('collection and current review summary', () => {
  it('distinguishes a formal pass from an outstanding human selection', () => {
    const summary = summarizeCheck(run, [outcome], review());
    expect(summary).toMatchObject({ currentPasses: 1, counts: { passed: 1 }, gapCount: 1, canComplete: false,
      gaps: [{ reason: 'unselected', testKeys: ['recent'] }] });
    expect(renderCheck(summary)).toContain('请选择通过证据');
    expect(renderCheck(summary)).toContain('正式通过证据 1 项');
  });

  it('does not attribute old, dirty, failed or unrelated runs to current formal passes', () => {
    for (const difference of [{ executionId: 'other' }, { claimedClean: false }, { result: 'failed' },
      { claimedCommit: 'f'.repeat(40) }, { baselineId: 'old' }]) {
      const summary = summarizeCheck({ ...run, ...difference }, [outcome], review());
      expect(summary.currentPasses).toBe(0);
      expect(summary.gapCount).toBe(1);
    }
    const broken = review();
    broken.criteria[0].evidence[0].healthy = false;
    expect(summarizeCheck(run, [outcome], broken).currentPasses).toBe(0);
  });

  it('shows which gap has a failure even when target confirmation is the next step', () => {
    const pending = review();
    Object.assign(pending.context, { target: null });
    Object.assign(pending.snapshot, { targetId: null });
    Object.assign(pending.criteria[0], { blockingFailures: [{ id: 'failed' }] });
    pending.gate.gaps[0].reason = 'target_required';
    const summary = summarizeCheck({ ...run, result: 'failed' }, [{ ...outcome, result: 'failed' }], pending);
    expect(summary.gaps[0]).toMatchObject({ reportResult: 'failed', failures: 1, reason: 'target_required' });
    expect(renderCheck(summary)).toContain('最近 40 条 · 本次失败 · 未处置失败 1 项 · 请先确认实现目标');
    expect(renderCheck(summarizeCheck({ ...run, baselineId: 'old' }, [outcome], pending))).not.toContain('本次通过');
  });

  it('rejects an empty gate that contradicts the absence of an effective decision', () => {
    const inconsistent = review();
    inconsistent.gate = { canComplete: true, gaps: [] };
    expect(() => summarizeCheck(run, [outcome], inconsistent)).toThrow();
    Object.assign(inconsistent.criteria[0], { decision: { result: 'passed', valid: false } });
    expect(() => summarizeCheck(run, [outcome], inconsistent)).toThrow();
    Object.assign(inconsistent.criteria[0], { decision: { result: 'passed', valid: true } });
    expect(summarizeCheck(run, [outcome], inconsistent).canComplete).toBe(true);
  });
});
