import { useState } from 'react';
import { caseId, caseLabel, countLabel } from '../../shared/studio-checks';
import { comparisonComplete, comparisonLabels, comparisonPlan, comparisonState,
  type MavenComparison } from '../../shared/studio-comparison';
import type { Ticket } from '../../shared/studio';
import { duration } from '../../shared/studio-diagnostics';
import { Btn, Dialog, useStudio } from './ui';
const countCases = (cases: MavenComparison['cases']) => new Set(cases.map(caseId)).size;

export function comparisonHint(ticket: Ticket) {
  const { current, pending } = comparisonState(ticket);
  if (!pending || !current) return '';
  const rows = current.cases.filter(c => c.status !== 'assertion');
  if (!rows.length) return '';
  return ['请核对以下测试，保留原断言，补上能区分新旧行为的场景。复测后再用旧版验证。',
    ...rows.slice(0, 5).map(c => comparisonLabels[c.status] + ' · ' + caseLabel(c))].join('\n');
}

function Details({ attempt }: {attempt: MavenComparison}) {
  const { ticket } = useStudio();
  return <details className="comparison-details">
    <summary>查看对照详情</summary>
    <p>旧版 <code>{attempt.base.slice(0, 9)}</code> · 新版 <code>{attempt.target.slice(0, 9)}</code>
      {!!attempt.run && ' · 第 ' + attempt.run + ' 次测试'}</p>
    {attempt.totals && <p>旧版 Maven 报告 · {countLabel(attempt.totals)}
      {attempt.durationMs !== undefined && ' · ' + duration(attempt.durationMs)}</p>}
    {attempt.suites && <p>旧版仅对照 {attempt.suites.length} 个相关测试类 · <code>{attempt.suites.join('、')}</code></p>}
    {attempt.scopeMismatch && <p>对照用例或跳过状态发生变化，无法核实。</p>}
    {attempt.criteria.map(id => {
      const cases = attempt.cases.filter(c => c.criterion === id);
      return <div key={id}>
        <b>{id}. {ticket.criteria[id - 1]}</b>
        {!cases.length && <p>缺少可对照的用例</p>}
        {cases.map(c => <p key={caseLabel(c)}>{comparisonLabels[c.status]} · <code>{caseLabel(c)}</code></p>)}
      </div>;
    })}
    {!!attempt.otherFailures && <p>另有 {attempt.otherFailures} 个旧版用例失败。</p>}
    {attempt.output && <details className="test-log"><summary>查看旧版日志</summary><pre>{attempt.output}</pre></details>}
  </details>;
}

function conclusion(attempt: MavenComparison) {
  if (comparisonComplete(attempt)) return countCases(attempt.cases) + ' 个用例在旧版断言失败，在新版通过';
  if (attempt.scopeMismatch) return '两版测试范围不一致';
  if (!attempt.totals) return '旧版结果无法核实';
  const same = countCases(attempt.cases.filter(c => c.status === 'same'));
  if (same) return same + ' 个用例在两版都通过';
  if (attempt.otherFailures) return '另有 ' + attempt.otherFailures + ' 个旧版用例失败';
  return '部分用例无法对照';
}

export function Comparison({ back }: {back?: () => void}) {
  const { ticket, act, busy } = useStudio();
  const [dialog, show] = useState<'run' | 'reason'>();
  const [reason, edit] = useState('');
  const round = ticket.rounds.at(-1)!;
  const { current, pending } = comparisonState(ticket);
  const editable = !!back && !round.review;
  if ((!editable && !current) || ticket.job?.kind === 'compare') return null;
  const plan = comparisonPlan(ticket);
  const canRun = editable && plan.cases.length > 0;
  if (!canRun && !current && !pending) return null;
  const fields = { base: ticket.base, target: round.target, run: plan.run };
  const locked = busy || !!ticket.job;
  const close = () => show(undefined);
  const canExplain = pending && (current || !canRun);
  const rerun = current && current.criteria.length < plan.criteria.length;
  return <section className={'comparison' + (pending || current?.decision ? ' attention' : '')} aria-label="新旧版本对照">
    <div className="row spread">
      {current ? <strong role="status">{conclusion(current)}</strong> : pending ? <strong>需要重新对照</strong> :
        <span>新测试能发现旧问题吗？</span>}
      {canRun && (!current || pending || rerun) &&
        <Btn small kind={pending && !current ? 'primary' : 'soft'} disabled={locked} onClick={() => show('run')}>
          {current ? '重新对照' : '用旧版验证'}</Btn>}
    </div>
    {pending && <p>{!canRun ? '请关联当前通过的 Maven 用例，或说明无法对照的原因。' :
      !current ? '代码或测试结果已更新，请用本轮用例再验证一次。' :
      current.scopeMismatch ? '请重新对照，这次会在旧版运行完整测试。' :
      current.cases.some(c => c.status === 'same') ? '这些用例没有区分新旧行为。请补上能发现旧问题的测试。' :
      '请查看详情，核对旧版能否正常运行这些用例。'}</p>}
    {current?.decision && <p>{current.decision.reason}</p>}
    {current && <Details attempt={current}/>}
    {canExplain && editable && <div className="row">
      <Btn kind={canRun ? 'primary' : 'quiet'} disabled={locked} icon="back" onClick={back}>退回开发</Btn>
      <Btn kind="link" disabled={locked} onClick={() => show('reason')}>说明原因并继续</Btn>
    </div>}
    {dialog === 'run' && <Dialog title="用旧版验证新测试" onClose={close}>
      <div className="vertical">
        <p>在本次需求的起点 <code>{ticket.base.slice(0, 9)}</code> 放入当前的 Java 测试，检查
          {countCases(plan.cases)} 个用例能否发现旧问题。原项目不会改动。</p>
        <details className="comparison-details">
          <summary>查看测试范围</summary>
          {plan.files.map(file => <p key={file}><code>{file}</code></p>)}
          {plan.cases.map(c => <p key={c.criterion + ':' + caseLabel(c)}>标准 {c.criterion} · {caseLabel(c)}</p>)}
        </details>
        <p>请先确认信任旧版和当前测试。将在独立目录运行 <code>mvn test</code>，会执行代码和插件，可能下载依赖，最长 10 分钟。</p>
        <p className="hint">如果没有验证出差异，补上测试或说明原因后再评审。</p>
        <div className="buttons"><Btn onClick={close}>取消</Btn>
          <Btn kind="primary" disabled={locked} onClick={async () => {
            if (await act('compare', { ...fields, trusted: true })) close();
          }}>确认运行旧版</Btn></div>
      </div>
    </Dialog>}
    {dialog === 'reason' && <Dialog title="保留疑点，继续评审" onClose={close}>
      <div className="vertical">
        <p>对照结果会保留，仍需完成评审和逐条验收。</p>
        <label className="field">继续评审的原因
          <textarea data-focus rows={3} maxLength={1000} value={reason} onChange={e => edit(e.target.value)}/>
        </label>
        <div className="buttons"><Btn onClick={close}>取消</Btn><Btn kind="primary" disabled={locked || !reason.trim()}
          onClick={async () => { if (await act('resolveComparison', { ...fields, reason })) close(); }}>继续评审</Btn></div>
      </div>
    </Dialog>}
  </section>;
}
