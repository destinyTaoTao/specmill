import { useState } from 'react';
import { caseLabel, countLabel, decisions, failures, isMaven, outcome, pendingFailures } from '../../shared/studio-checks';
import type { TestResult } from '../../shared/studio';
import { duration, failureLocation, frame } from '../../shared/studio-diagnostics';
import { stamp } from './api';
import { Btn, Callout, Dialog, useStudio } from './ui';

export function LiveTest() {
  const { ticket: { job, liveTest } } = useStudio();
  if (!liveTest || job?.kind !== 'test') return null;
  const { suites, elapsedMs, failure } = liveTest;
  return <section className="live-test" role="status">
    <b className={failure ? 'red' : undefined} title={suites.join('\n')}>相关用例 · {countLabel({ ...liveTest, expected: 0, todo: 0 })}</b>
    {failure && <div>{frame(failure)}<p><code title={caseLabel(failure)}>{failure.line ? failure.name : caseLabel(failure)}</code></p></div>}
    <p className="hint">用时 {duration(elapsedMs)} · 完整回归仍在运行</p>
  </section>;
}

export function TestLog({ result, open = false, priorRound }: { result: TestResult; open?: boolean; priorRound?: number }) {
  const [details, setDetails] = useState(open);
  const cases = result.report?.cases;
  const line = <><span className={result.passed ? 'green' : 'red'}>{outcome(result)}</span>
    {result.source === 'manual' ? '手动记录' : result.command}{result.report && ' · ' + countLabel(result.report)}
    {result.durationMs !== undefined && ' · ' + duration(result.durationMs)} · {stamp(result.at)}</>;
  return <details className="test-log" open={open} onToggle={e => setDetails(e.currentTarget.open)}>
    <summary>{priorRound ? <>查看第 {priorRound} 轮原失败 · <code>{result.target.slice(0, 9)}</code></> : line}</summary>
    {priorRound && <><p>{line}</p><MavenFailures result={result} verified/></>}
    {result.feedback && <p>首批相关用例 · {duration(result.feedback.firstMs ?? result.feedback.elapsedMs)}
      {result.feedback.firstMs !== undefined && ' · 更新于 ' + duration(result.feedback.elapsedMs)} · {result.feedback.suites.join('、')}</p>}
    {result.report?.slowest && <p>最慢测试类 · {result.report.slowest.suite} · {duration(result.report.slowest.durationMs)}</p>}
    {result.source === 'manual' && <p>{result.command}</p>}
    {details && cases?.some(c => c.suite) && <details className="maven-rows">
      <summary>查看 {cases.length} 个用例</summary>
      <div>{cases.map((item, i) => <p key={i}>
        <b className={item.status === 'failed' ? 'red' : item.status === 'passed' ? 'green' : 'muted'}>
          {item.status === 'passed' ? '通过' : item.status === 'failed' ? '失败' : '跳过'}</b> {caseLabel(item)}
      </p>)}</div>
    </details>}
    <pre>{result.output}</pre>
  </details>;
}

export function MavenFailures({ result, verified }: { result: TestResult; verified: boolean }) {
  const { ticket } = useStudio();
  const failed = result.report?.cases?.filter(c => c.suite && c.status === 'failed');
  if (!failed?.length) return null;
  const shared = failed.length > 1 && failed.every(c => c.suite === failed[0].suite);
  return <div className="maven-failures">
    <b className={verified ? 'green' : 'red'}>{verified ? '原先失败的 ' + failed.length + ' 个用例已通过' : failed.length + ' 个用例失败'}</b>
    {shared && <span className="muted" title={failed[0].suite}> · {failed[0].suite!.split('.').at(-1)}</span>}
    {failed.slice(0, 3).map((c, i) => {
      const where = failureLocation(ticket, result, c);
      return <div key={i}>{where && <span>{where}</span>}<p title={caseLabel(c)}>{shared ? c.name : caseLabel(c)}</p></div>;
    })}
    {failed.length > 3 && <p>另有 {failed.length - 3} 项，展开测试记录查看。</p>}
  </div>;
}

export function FailureHistory() {
  const { ticket } = useStudio();
  const active = new Set(failures(ticket).map(row => row.resolution));
  const items = ticket.rounds.at(-1)?.resolutions?.filter(r => active.has(r)) ?? [];
  if (!items.length) return null;
  const risks = items.filter(item => item.decision === 'risk').length;
  return <Callout tone={risks ? 'warn' : 'note'}>
    <b>{risks ? '已接受 ' + risks + ' 项风险' : '已处理 ' + items.length + ' 次测试失败'}</b>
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
  const maven = isMaven(entry.test);
  const comparing = maven && !!retest && retry;
  const accepting = decision === 'risk';
  const locked = !!ticket.job || busy;
  return <div className="resolution">
    <div>
      <span className="muted">第 {entry.round} 轮 · {entry.test.target.slice(0, 9)}</span>
      <MavenFailures result={entry.test} verified={!!retest}/>
      <TestLog result={entry.test}/>
      {!!entry.missing.length && <p className="red">未复测用例 · {entry.missing.slice(0, 3).join('、')}{entry.missing.length > 3 && ' 等 ' + entry.missing.length + ' 项'}</p>}
    </div>
    <Btn small disabled={locked} kind={maven && retest ? 'primary' : 'plain'} onClick={() => toggle(true)}>
      {retest ? '核对补测' : maven && entry.test.report?.failed ? '其他处理方式' : '处理失败'}</Btn>
    {show && <Dialog title={comparing ? '核对补测结果' : '处理测试失败'} onClose={() => toggle(false)}>
      <div className="vertical">
        <MavenFailures result={entry.test} verified={!!retest}/>
        <TestLog result={entry.test} open={!maven}/>
        {!comparing && <label className="field">处理方式
          <select data-focus value={decision} onChange={e => { select(e.target.value); edit(''); }}>
            <option value="">选择处理方式</option>
            {retest && <option value="retest">确认补测已解决</option>}
            <option value="irrelevant">这项测试不适用</option>
            <option value="risk">仍有问题，接受风险</option>
          </select>
        </label>}
        {retry && retest ? <>
          <p>{comparing ? '本轮第 ' + entry.retest + ' 次测试结果' : '请核对本轮第 ' + entry.retest + ' 次测试是否覆盖原失败。'}</p>
          <TestLog result={retest} open={!maven}/>
        </> : decision ? <>
          {accepting && <Callout tone="warn">失败会保留，评审和交付时会标明这项风险。</Callout>}
          <label className="field">处理依据<textarea rows={3} maxLength={1000} value={reason}
            placeholder={accepting ? '风险是什么，为什么可以接受？' : '为什么这项检查不适用于本次交付？'}
            onChange={e => edit(e.target.value)}/></label>
        </> : <p>也可以关闭窗口，用原测试方式重新验证。其他检查通过不会消除本次失败。</p>}
        <div className="buttons">
          {comparing && <Btn kind="link" onClick={() => select('')}>其他处理方式</Btn>}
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
  const rechecked = open.length > 0 && open.every(f => f.retest && isMaven(f.test));
  const named = open.length > 0 && open.every(f => isMaven(f.test) && f.test.report?.failed);
  return <>
    {!!open.length && <section className={rechecked ? 'failed-checks rechecked' : 'failed-checks'}>
      {rechecked ? <p>核对原失败与这次的测试结果，确认后进入评审。</p> : named ?
        <p>{!last ? '请用 Maven 复测下列用例。' : last.passed ? '这次测试通过，但没有覆盖下列失败用例。' :
          '返修时会带入失败用例名，测试日志留在本机。'}</p> : <>
        <h3>还有 {open.length} 项失败待处理</h3>
        <p>{last?.passed ? '本次测试通过，仍需处理之前的失败。' : '修正后重新测试，或说明这项测试为什么不适用。'}</p>
      </>}
      {open.map(entry => <Resolution key={entry.key + ':' + entry.retest} entry={entry}/>)}
    </section>}
    {last && (last.passed || !open.length) && <TestLog result={last}/>}
    <FailureHistory/>
  </>;
}
