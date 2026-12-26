import { useState } from 'react';
import { coverage, currentPasses, proofLabels } from '../../shared/studio-checks';
import { stamp } from './api';
import { Icon } from './icons';
import { TestLog } from './test-results';
import { Btn, Dialog, useStudio } from './ui';

type Rows = ReturnType<typeof coverage>;

export function CheckPicker({ rows, selected, set, disabled }: {
  rows: Rows; selected: number[]; set: (ids: number[]) => void; disabled?: boolean;
}) {
  return <fieldset className="check-picker" disabled={disabled}>
    <legend>这次验证了哪些标准？</legend>
    {rows.map(({ criterion, text }) => <label className="check" key={criterion}>
      <input type="checkbox" checked={selected.includes(criterion)} onChange={e =>
        set(e.target.checked ? [...selected, criterion] : selected.filter(n => n !== criterion))}/>{text}
    </label>)}
  </fieldset>;
}

function LinkDialog({ gaps, close }: { gaps: Rows; close: () => void }) {
  const { ticket, act, busy } = useStudio();
  const round = ticket.rounds.at(-1)!;
  const runs = currentPasses(round);
  const [run, choose] = useState(runs[0]);
  const [checks, select] = useState<number[]>([]);
  const [reason, edit] = useState('');
  return <Dialog title="核对已有测试" onClose={close}>
    <div className="vertical">
      {runs.length > 1 && <label className="field">已通过的测试
        <select value={run} onChange={e => { choose(Number(e.target.value)); select([]); edit(''); }}>
          {runs.map(n => <option key={n} value={n}>第 {n} 次 · {round.tests[n - 1].command} · {stamp(round.tests[n - 1].at)}</option>)}
        </select>
      </label>}
      <TestLog result={round.tests[run - 1]} open/>
      <CheckPicker rows={gaps} selected={checks} set={select}/>
      <label className="field">核对依据
        <textarea value={reason} onChange={e => edit(e.target.value)} maxLength={1000} rows={2}
          placeholder="哪条用例或实际结果证明了这些标准？"/>
      </label>
      <div className="buttons"><Btn onClick={close}>取消</Btn>
        <Btn kind="primary" disabled={busy || !!ticket.job || !checks.length || !reason.trim()} onClick={async () => {
          if (await act('linkEvidence', { target: round.target, run, checks, reason }, '已关联测试依据')) close();
        }}>保存依据</Btn>
      </div>
    </div>
  </Dialog>;
}

export function EvidenceList() {
  const { ticket, busy } = useStudio();
  const [linking, show] = useState(false);
  const rows = coverage(ticket);
  const gaps = rows.filter(r => !r.proof);
  const round = ticket.rounds.at(-1)!;
  const editable = ticket.stage !== 'done' && (!round.review || round.review.state === 'approved');
  return <section className="evidence-list">
    <div className="row spread"><h3>验收标准</h3>
      <span className={gaps.length ? 'needs-proof' : 'green'}>已关联 {rows.length - gaps.length}/{rows.length}</span>
    </div>
    {rows.map(({ criterion, text, proof }) => proof ?
      <details key={criterion}>
        <summary><span>{text}</span><span className="source">{proofLabels[proof.via]} <Icon name="next" size={13}/></span></summary>
        <div className="proof">
          <b>第 {proof.run} 次测试 · {round.tests[proof.run - 1].command}</b>
          {proof.via === 'case' && <p>按用例名称关联，请结合代码差异核对断言。</p>}
          {proof.names?.map(name => <p key={name}>{name}</p>)}
          {proof.reason && <p>{proof.reason}</p>}
          <TestLog result={round.tests[proof.run - 1]}/>
        </div>
      </details> : <div key={criterion} className="missing-proof"><span>{text}</span>
        <span className="needs-proof">{ticket.stage === 'done' ? '无关联记录' : '缺测试依据'}</span>
      </div>)}
    {!!gaps.length && editable && <div className="row spread gap-action">
      <p className="hint">已有结果可以证明时，核对后关联。其他情况请补测。</p>
      <Btn small kind="soft" disabled={busy || !!ticket.job} onClick={() => show(true)}>核对已有测试</Btn>
    </div>}
    {linking && <LinkDialog key={ticket.version} close={() => show(false)} gaps={gaps}/>}
  </section>;
}

export function Supplement() {
  const { ticket, act, busy } = useStudio();
  const [show, ask] = useState(false);
  const round = ticket.rounds.at(-1)!;
  const start = () => act('supplement', { target: round.target });
  return <>
    <Btn kind="quiet" disabled={busy || !!ticket.job} onClick={() => round.review ? ask(true) : void start()}>补充测试</Btn>
    {show && <Dialog title="补充测试" onClose={() => ask(false)}>
      <div className="vertical">
        <p>继续验证同一个提交。已有测试会保留，当前评审转入历史，补测后需要重新评审。</p>
        <div className="buttons"><Btn onClick={() => ask(false)}>取消</Btn>
          <Btn kind="primary" disabled={busy} onClick={start}>返回测试</Btn></div>
      </div>
    </Dialog>}
  </>;
}
