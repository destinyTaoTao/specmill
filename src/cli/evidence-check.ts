import { gapActions, type ReviewGap } from '../shared/review-gate.js';
import { linkedTests } from '../shared/test-links.js';
import { assertionIssueText, assertionSpec, validIssue, type AssertionFinding } from '../shared/assertions.js';
import { renderTestSuggestion, withTestAdvice } from '../shared/test-advice.js';

type Run = { executionId: string; baselineId: string; claimedCommit: string; claimedClean: boolean; result: string };
const statuses = ['passed', 'failed', 'skipped', 'missing', 'inconclusive'] as const;
type Status = typeof statuses[number];
function invalid(): never { throw new Error('Invalid review or collection response'); }

function fields(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

function rows(value: unknown) {
  if (!Array.isArray(value)) invalid();
  return value.map(fields);
}

function id(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) invalid();
  return value;
}

// The collection is immutable. The subsequent review is a fresh snapshot and can refer to a different baseline.
export function summarizeCheck(run: Run, outcomes: unknown[], review: Record<string, unknown>) {
  const counts = { passed: 0, failed: 0, skipped: 0, missing: 0, inconclusive: 0 };
  const reported = new Map<string, Status>();
  for (const outcome of rows(outcomes)) {
    const key = id(outcome.criterionId);
    const status = outcome.result as Status;
    if (reported.has(key) || !statuses.includes(status)) invalid();
    reported.set(key, status);
    counts[status]++;
  }
  const context = fields(review.context);
  const snapshot = fields(review.snapshot);
  const gate = fields(review.gate);
  const phase = id(context.phase);
  const baselineId = id(context.baselineId);
  const baselineMatches = run.baselineId === baselineId;
  const target = context.target === null ? null : fields(context.target);
  const targetCommit = target ? id(target.commitSha) : null;
  if (snapshot.baselineId !== baselineId || snapshot.cycle !== context.cycle || !Number.isInteger(snapshot.cycle) ||
      snapshot.targetId !== (target ? id(target.id) : null) || typeof context.targetOrderUncertain !== 'boolean' ||
      (target && (target.status !== 'confirmed' || context.targetOrderUncertain || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(targetCommit!)))) invalid();
  const targetStatus = context.targetOrderUncertain ? 'ambiguous' : !target ? 'missing'
    : targetCommit === run.claimedCommit ? 'matched' : 'different';
  let currentPasses = 0;
  let blockingFailures = 0;
  const decided = new Set<string>();
  const assertions: (AssertionFinding & { index: number })[] = [];
  const criteria = new Map<string, { index: number; text: string; failures: number }>();
  for (const [i, criterion] of rows(review.criteria).entries()) {
    const key = id(criterion.criterionId);
    const failures = rows(criterion.blockingFailures).length;
    blockingFailures += failures;
    if (criteria.has(key) || criterion.index !== i + 1) invalid();
    if (criterion.decision !== null) {
      const decision = fields(criterion.decision);
      if (decision.valid === true && (decision.result === 'passed' || decision.result === 'waived')) decided.add(key);
    }
    criteria.set(key, { index: i + 1, text: id(criterion.text), failures });
    const spec = assertionSpec(id(criterion.text));
    if (spec) {
      const findings = criterion.assertions === undefined ? [] : rows(criterion.assertions);
      if (findings.length && findings.length !== spec.fields.length) invalid();
      for (const [n, field] of spec.fields.entries()) {
        const item = findings[n];
        if (item && (item.key !== spec.key || item.field !== field ||
            !['direct', 'missing', 'unknown', 'unchecked'].includes(id(item.status)) || !validIssue(item) ||
            (item.file !== undefined && !/^[^/\\:\x00-\x1f]{1,255}$/.test(id(item.file))) ||
            (item.line !== undefined && (!Number.isSafeInteger(item.line) || Number(item.line) < 1)))) invalid();
        assertions.push({ index: i + 1, ...withTestAdvice({ key: spec.key, field, status: (item?.status ?? 'unchecked') as AssertionFinding['status'],
          issue: item?.issue as AssertionFinding['issue'], file: item?.file as string | undefined, line: item?.line as number | undefined }) });
      }
    }
    const evidence = rows(criterion.evidence);
    if (evidence.some(item => typeof item.executionId !== 'string')) invalid();
    if (baselineMatches && targetStatus === 'matched' && run.claimedClean && run.result === 'passed' &&
        reported.get(key) === 'passed' && evidence.some(item => item.executionId === run.executionId &&
          item.formal === true && item.healthy === true && item.matchesCycle !== false && item.matchesBaseline === true && item.matchesTarget === true &&
          item.actualCommit === targetCommit && item.baselineId === baselineId)) currentPasses++;
  }
  if (baselineMatches && [...reported.keys()].some(key => !criteria.has(key))) invalid();
  const seen = new Set<string>();
  const gaps = rows(gate.gaps).map(gap => {
    const key = id(gap.criterionId);
    const criterion = criteria.get(key);
    const reason = id(gap.reason) as ReviewGap['reason'];
    if (seen.has(key) || !criterion || criterion.index !== gap.index || criterion.text !== gap.text || !Object.hasOwn(gapActions, reason)) invalid();
    seen.add(key);
    const reportResult = baselineMatches ? reported.get(key) ?? null : null;
    return { criterionId: key, ...criterion, reportResult, reason, action: gapActions[reason], testKeys: linkedTests(criterion.text) ?? [] };
  });
  if (!criteria.size || [...criteria.keys()].some(key => !seen.has(key) && !decided.has(key)) ||
      gate.canComplete !== (phase === 'Reviewing' && target !== null && !gaps.length) ||
      (!target && gaps.length !== criteria.size) || gaps.reduce((sum, gap) => sum + gap.failures, 0) !== blockingFailures) invalid();
  return { ...run, counts, phase, cycle: context.cycle, activeBaselineId: baselineId, baselineMatches, targetCommit, targetStatus,
    currentPasses, blockingFailures, gapCount: gaps.length, gaps, assertions, canComplete: gate.canComplete } as const;
}

export function renderCheck(summary: ReturnType<typeof summarizeCheck>, warning?: string) {
  const { counts, gapCount, targetStatus, targetCommit } = summary;
  const targetLabel = { ambiguous: '确认顺序不明', missing: '尚未确认', matched: '与验证提交一致', different: '与验证提交不同' };
  const labels = { passed: '通过', failed: '失败', skipped: '跳过', missing: '缺测', inconclusive: '无法判定' };
  const advice = { direct: '找到直接断言，请核对预期值', missing: '未找到直接断言，请检查并补测',
    unknown: '写法或定位不确定，请人工核对', unchecked: '尚未核对，请确认目标并带 --test-source 采集' };
  return [
    '执行记录 ' + summary.executionId + ' · ' + summary.phase,
    '本次执行' + (summary.result === 'passed' ? '通过' : '失败') + ' · 条件通过 ' + counts.passed + ' · 失败 ' + counts.failed + ' · 跳过 ' + counts.skipped +
      ' · 缺测 ' + counts.missing + ' · 无法判定 ' + counts.inconclusive,
    ...(warning ? [warning] : []),
    '验证提交 ' + summary.claimedCommit + (summary.claimedClean ? '' : ' · 测试时有未提交修改，仅供参考'),
    '冻结目标 ' + (targetCommit ?? '') + ' · ' + targetLabel[targetStatus],
    '当前基线 ' + summary.activeBaselineId + (summary.baselineMatches ? '' : ' · 采集基线已变化，旧报告不能证明当前条件'),
    '本次匹配当前版本的正式通过证据 ' + summary.currentPasses + ' 项 · 未处置失败 ' + summary.blockingFailures + ' 项',
    ...(summary.assertions.length ? ['当前目标最近合格证据的字段核对（仅提示，不替代验收）',
      ...summary.assertions.map(item => '  ' + item.index + '. [' + item.key + '] ' + item.field + ' · ' +
        (item.issue ? assertionIssueText(item.issue) : advice[item.status]) +
        (item.file ? ' · ' + item.file + (item.line ? ':' + item.line : '') : '') + renderTestSuggestion(item.suggestion))] : []),
    '当前验收缺口 ' + gapCount + ' 项',
    ...summary.gaps.map(gap => '  ' + gap.index + '. ' + gap.text.replace(/\s+/g, ' ') +
      (gap.reportResult ? ' · 本次' + labels[gap.reportResult] : '') +
      (gap.failures ? ' · 未处置失败 ' + gap.failures + ' 项' : '') + ' · ' + gap.action),
    ...(summary.canComplete ? ['请在 Web 核对预览并亲自确认最终验收。'] : []),
  ].join('\n');
}
