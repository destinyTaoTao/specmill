import { Fragment } from 'react';
import { assertionIssueText, type AssertionFinding } from '../shared/assertions';
import type { ReviewGate } from '../shared/review-gate';
import { withTestAdvice } from '../shared/test-advice';
import { linkedTests } from '../shared/test-links';
import { TestAdvice } from './TestAdvice';

type Criterion = {
  criterionId: string;
  index: number;
  text: string;
  assertions?: AssertionFinding[];
};

const blockers = {
  blocking_failure: ['有未处置失败', '核对原失败和补测结果，再记录处置。通过的补测不会自动解除阻塞。'],
  missing_evidence: ['缺少有效证据', '未关联自动测试，请人工核对当前提交。用 run add 记录结果，再用 evidence add 关联此条件。'],
  historical_only: ['只有历史证据', '在当前提交补测。若旧结果仍适用，请选择历史证据并写明复用理由。'],
  invalid_decision: ['原决定已失效', '核对原证据及附件，选择有效证据后重新确认。'],
};

export function openEvidence(changeId: string, kind: 'runs' | 'targets') {
  const panel = document.getElementById(`${kind}-${changeId}`);
  if (panel instanceof HTMLDetailsElement) panel.open = true;
  // 面板尚在加载或读取失败时，跳到加载状态或重试入口。
  const destination = panel?.querySelector('summary') ?? document.getElementById(`evidence-${changeId}`);
  destination?.focus();
  destination?.scrollIntoView({ block: 'start' });
}

const assertionStatus = {
  direct: '已发现直接断言',
  missing: '未发现直接断言，请补测或核对间接检查',
  unknown: '无法判断，请人工核对间接断言',
  unchecked: '未检查，请核对目标并带 --test-source 重新采集',
};

// Keep the full frozen wording in the detailed review. Lead with the requirement in the overview.
function requirement(text: string) {
  if (!linkedTests(text)?.length) return text;
  return text.replace(/^\s*\[test:[^\]]+\]\s*(?:\[assert:[^\]]+\]\s*)?/, '') || text;
}

export function AssertionList({ findings, compact = false, source }: { findings?: AssertionFinding[]; compact?: boolean; source?: string }) {
  if (!findings?.length) return null;
  const rows = new Map<string, AssertionFinding[]>();
  for (const item of findings) {
    const group = [item.key, item.file, item.line, item.status, item.issue].join(':');
    const groupItems = rows.get(group) ?? [];
    groupItems.push(item);
    rows.set(group, groupItems);
  }
  return <div className="review-assertions">
    {!compact && <p>{source ?? '当前提交最近的合格通过证据'} · 仅提示字段覆盖</p>}
    {[...rows].map(([group, items]) => {
      const { key, status, file, line, issue } = items[0];
      return <Fragment key={group}>
        <p className={status === 'direct' ? undefined : 'review-hint'}>
          <code>{items.map(item => item.field).join('、')}</code> · {issue ? assertionIssueText(issue) : assertionStatus[status]}
          {!compact && <> · <code>{key}</code></>}
          {file && <> · <code>{file}{line && `:${line}`}</code></>}
        </p>
        {items.map(item => <TestAdvice key={item.field} testKey={key} field={item.field} file={file} line={line}
          suggestion={item.suggestion ?? withTestAdvice(item).suggestion} />)}
      </Fragment>;
    })}
  </div>;
}

type Props = {
  criteria: Criterion[];
  changeId: string;
  gate: ReviewGate;
  target: { commitSha: string } | null;
  preview: boolean;
  locked: boolean;
  focus: (id: string) => void;
  focusPreview: () => void;
};

export function ReviewOverview({ criteria, changeId, gate, target, preview, locked, focus, focusPreview }: Props) {
  if (!target) return <section className="review-overview" aria-label="验收下一步">
    <h6>先确认实现目标</h6>
    <p>核对仓库和完整提交号，确认后才能判断哪些证据适用于本次验收。</p>
    <button disabled={locked} onClick={() => openEvidence(changeId, 'targets')}>查看目标候选</button>
  </section>;
  const blocked = gate.gaps.flatMap(gap => {
    if (gap.reason === 'unselected' || gap.reason === 'target_required') return [];
    const [label, guidance] = blockers[gap.reason];
    const tests = linkedTests(gap.text);
    const action = gap.reason === 'missing_evidence' && tests?.length
      ? `检查 ${tests.join('、')} 是否漏测或跳过。在当前提交补测后，用 evidence check 采集报告。`
      : guidance;
    return [{ ...gap, label, action }];
  });
  const pending = gate.gaps.filter(gap => gap.reason === 'unselected');
  // 断言检查独立于验收门禁。即使已生成预览或该条件已有决定，也保留提示。
  const findings = criteria.filter(row => row.assertions?.length);
  const concerns = findings.filter(row => row.assertions?.some(item => item.status !== 'direct'));
  const direct = findings.filter(row => row.assertions?.every(item => item.status === 'direct'));
  const title = blocked.length ? `先处理 ${blocked.length} 项阻塞`
    : concerns.length ? '建议先核对字段断言'
    : pending.length ? '请核对通过证据，再生成预览'
    : preview ? '请核对预览并决定是否验收' : '可以生成确认预览';
  return <section className="review-overview" aria-label="验收下一步">
    <h6>{title}</h6>
    <p>{preview ? '本次预览' : '当前记录'} · 提交 <code>{target.commitSha.slice(0, 12)}</code> · 共 {criteria.length} 项条件</p>
    {blocked.map(row => <div className="review-issue" key={row.criterionId}>
      <div><strong>条件 {row.index} · {row.label}</strong><p>{requirement(row.text)}</p><p>{row.action}</p></div>
      {row.reason === 'missing_evidence'
        ? <button disabled={locked} onClick={() => openEvidence(changeId, 'runs')}>查看条件 {row.index} 的执行记录</button>
        : <button disabled={locked} onClick={() => focus(row.criterionId)}>{row.reason === 'blocking_failure' ? `查看条件 ${row.index} 的失败` : `去核对条件 ${row.index}`}</button>}
    </div>)}
    {findings.length > 0 && <div className="review-findings">
      {!!concerns.length && <strong>字段断言 · {concerns.length} 项条件需人工核对</strong>}
      <p>请核对测试是否比较了正确的值。这里只检查当前提交最近的合格通过证据，提醒不会阻止验收。</p>
      {concerns.map(row => <div className="review-issue" key={row.criterionId}>
        <div><strong>条件 {row.index}</strong> · {requirement(row.text)}<AssertionList findings={row.assertions} compact /></div>
        <button disabled={locked} onClick={() => focus(row.criterionId)}>核对条件 {row.index} 的断言</button>
      </div>)}
      {!!direct.length && <details><summary>已发现全部指定字段的直接断言（{direct.length} 项条件）</summary>
        {direct.map(row => <div key={row.criterionId}><strong>条件 {row.index}</strong> · {requirement(row.text)}<AssertionList findings={row.assertions} compact /></div>)}
      </details>}
    </div>}
    {!!pending.length && <details className="review-pending">
      <summary>当前版本有通过证据，待确认 {pending.length} 项</summary>
      <p>请逐项核对并选择证据，生成预览后再确认。</p>
      {pending.map(row => <div key={row.criterionId}>
        <button disabled={locked} onClick={() => focus(row.criterionId)}>去核对条件 {row.index}</button> {requirement(row.text)}
      </div>)}
    </details>}
    {(gate.canComplete || preview) && <button disabled={locked} onClick={focusPreview}>{preview ? '查看本次预览' : '前往预览入口'}</button>}
  </section>;
}
