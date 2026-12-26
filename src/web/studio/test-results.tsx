import { useState } from 'react';
import { countLabel, decisions, outcome, pendingFailures } from '../../shared/studio-checks';
import type { TestResult } from '../../shared/studio';
import { stamp } from './api';
import { Btn, Callout, Dialog, useStudio } from './ui';

export function TestLog({ result, open = false }: { result: TestResult; open?: boolean }) {
  return <details className="test-log" open={open}>
    <summary><span className={result.passed ? 'green' : 'red'}>{outcome(result)}</span>
      {result.source === 'manual' ? '手动记录' : result.command}{result.report && ' · ' + countLabel(result.report)} · {stamp(result.at)}</summary>
    {result.source === 'manual' && <p>{result.command}</p>}<pre>{result.output}</pre>
  </details>;
}

export function FailureHistory() {
  const { ticket } = useStudio();
  const items = ticket.rounds.at(-1)?.resolutions ?? [];
  if (!items.length) return null;
  const risks = items.filter(item => item.decision === 'risk').length;
  return <Callout tone={risks ? 'warn' : 'note'}>
    <b>{risks ? '已接受 ' + risks + ' 项风险' : '已处理 ' + items.length + ' 项失败'}</b>
    {items.map(r => <p key={r.failure}>#{r.failure} {decisions[r.decision]} · {r.reason}</p>)}
  </Callout>;
}

type Failure = ReturnType<typeof pendingFailures>[number];

function Resolution({ entry }: { entry: Failure }) {
  const { ticket, act, busy } = useStudio();
  const [show, toggle] = useState(false);
  const [decision, select] = useState(entry.retest ? 'retest' : '');
  const [reason, edit] = useState('');
  const round = ticket.rounds.at(-1)!;
  const retest = entry.retest && round.tests[entry.retest - 1];
  const retry = decision === 'retest';
  const accepting = decision === 'risk';
  const locked = !!ticket.job || busy;
  return <div className="resolution">
    <div>
      <span className="muted">第 {entry.round} 轮 · {entry.test.target.slice(0, 9)}</span>
      <TestLog result={entry.test}/>
      {!!entry.missing.length && <p className="red">未复测用例 · {entry.missing.slice(0, 3).join('、')}{entry.missing.length > 3 && ' 等 ' + entry.missing.length + ' 项'}</p>}
    </div>
    <Btn small disabled={locked} onClick={() => toggle(true)}>{retest ? '核对补测' : '处理失败'}</Btn>
    {show && <Dialog title="处理测试失败" onClose={() => toggle(false)}>
      <div className="vertical">
        <TestLog result={entry.test} open/>
        <label className="field">处理方式
          <select data-focus value={decision} onChange={e => { select(e.target.value); edit(''); }}>
            <option value="">选择处理方式</option>
            {retest && <option value="retest">确认补测已解决</option>}
            <option value="irrelevant">这项测试不适用</option>
            <option value="risk">仍有问题，接受风险</option>
          </select>
        </label>
        {retry && retest ? <>
          <p>请核对本轮第 {entry.retest} 次测试是否覆盖原失败。</p>
          <TestLog result={retest} open/>
        </> : decision ? <>
          {accepting && <Callout tone="warn">失败会保留，评审和交付时会标明这项风险。</Callout>}
          <label className="field">处理依据<textarea rows={3} maxLength={1000} value={reason}
            placeholder={accepting ? '风险是什么，为什么可以接受？' : '为什么这项检查不适用于本次交付？'}
            onChange={e => edit(e.target.value)}/></label>
        </> : <p>也可以关闭窗口，用原测试方式重新验证。其他检查通过不会消除本次失败。</p>}
        <div className="buttons">
          <Btn onClick={() => toggle(false)}>取消</Btn>
          <Btn kind={accepting ? 'danger' : 'primary'} disabled={locked || !decision || (retry ? !retest : !reason.trim())}
            onClick={async () => {
              if (await act('resolveFailure', { target: round.target, failure: entry.key, decision,
                reason: retry ? '已核对第 ' + round.number + ' 轮第 ' + entry.retest + ' 次补测，原问题已解决。' : reason })) toggle(false);
            }}>{accepting ? '确认接受风险' : retry ? '确认补测已解决' : '确认处理'}</Btn>
        </div>
      </div>
    </Dialog>}
  </div>;
}

export function FailedChecks() {
  const { ticket } = useStudio();
  const open = pendingFailures(ticket);
  const last = ticket.rounds.at(-1)?.tests.at(-1);
  return <>
    {!!open.length && <section className="failed-checks">
      <h3>还有 {open.length} 项失败待处理</h3>
      <p>{last?.passed ? '本次测试通过，仍需处理之前的失败。' : '修正后重新测试，或说明这项测试为什么不适用。'}</p>
      {open.map(entry => <Resolution key={entry.key + ':' + entry.retest} entry={entry}/>)}
    </section>}
    {last && (last.passed || !open.length) && <TestLog result={last}/>}
    <FailureHistory/>
  </>;
}
