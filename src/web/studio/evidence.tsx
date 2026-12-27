import { useState } from 'react';
import { coverage, currentPasses, numberedDraft, proofLabels, selectableCases } from '../../shared/studio-checks';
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
  const [pair, pairing] = useState(!!round.baseline || !!round.tests[runs[0] - 1]?.preexisting?.length);
  const [picked, pick] = useState<Record<number, number>>({});
  const [query, search] = useState('');
  const cases = selectableCases(round.tests[run - 1]);
  const names = new Set<string>(), repeated = new Set<string>();
  for (const { item } of cases) {
    if (names.has(item.name)) repeated.add(item.name);
    names.add(item.name);
  }
  const matched = cases.filter(c => c.label.toLowerCase().includes(query.trim().toLowerCase()));
  const options = matched.slice(0, 100);
  const choosing = pair && cases.length > 0;
  const suggestion = choosing && gaps.length === ticket.criteria.length && numberedDraft(round, run, ticket.criteria);
  const ids = choosing ? gaps.map(g => g.criterion).filter(id => picked[id]) : checks;
  return <Dialog title="核对已有测试" onClose={close}>
    <div className="vertical">
      {runs.length > 1 && <label className="field">已通过的测试
        <select value={run} onChange={e => { choose(Number(e.target.value)); select([]); edit(''); pick({}); search(''); }}>
          {runs.map(n => <option key={n} value={n}>第 {n} 次 · {round.tests[n - 1].command} · {stamp(round.tests[n - 1].at)}</option>)}
        </select>
      </label>}
      <TestLog key={run + ':' + choosing} result={round.tests[run - 1]} open={!choosing}/>
      {choosing ? <>
        {suggestion ? <div>
          <p>用例编号与标准序号一一对应，可能来自其他需求。请核对每一项后再保存。</p>
          {ids.length ? <Btn small kind="link" onClick={() => pick({})}>清空选择</Btn> :
            <Btn small kind="soft" onClick={() => { search(''); pick(suggestion); }}>按编号填入 {gaps.length} 项</Btn>}
        </div> : <p>选择能证明每条标准的用例。以后沿用这条标准时，工作台会核对它是否重新通过。</p>}
        {cases.length > 8 && <input type="search" aria-label="筛选回归用例" placeholder="按类名或用例名筛选"
          value={query} onChange={e => search(e.target.value)}/>}
        {matched.length > options.length && <p className="hint">显示前 100 个匹配项，请输入关键词缩小范围。</p>}
        {!matched.length && <p className="hint">没有匹配的通过用例，换个关键词试试。</p>}
        {gaps.map(({ criterion, text }) => {
          const selected = cases.find(c => c.number === picked[criterion]);
          const choices = selected && !options.includes(selected) ? [selected, ...options] : options;
          return <label key={criterion} className="field pair-case">{criterion}. {text}
            <select aria-label={'标准 ' + criterion + ' 的回归用例'} value={picked[criterion] || ''}
              onChange={e => pick({ ...picked, [criterion]: Number(e.target.value) })}>
              <option value="">选择通过的用例</option>
              {choices.map(({ number, item, label }) => <option key={number} value={number} title={label}>
                {item.name}{item.suite && repeated.has(item.name) && ' · ' + item.suite}</option>)}
            </select>
            {selected?.item.suite && <span className="hint">{selected.item.suite}</span>}
          </label>;
        })}
      </> : <>
        <CheckPicker rows={gaps} selected={checks} set={select}/>
        <label className="field">核对依据
          <textarea value={reason} onChange={e => edit(e.target.value)} maxLength={1000} rows={2}
            placeholder="哪条用例或实际结果证明了这些标准？"/>
        </label>
      </>}
      {cases.length > 0 && <div><Btn small kind="link" onClick={() => pairing(!pair)}>
        {choosing ? '改用文字说明' : '选择回归用例'}</Btn></div>}
      <div className="buttons"><Btn onClick={close}>取消</Btn>
        <Btn kind="primary" disabled={busy || !!ticket.job || !ids.length || (!choosing && !reason.trim())} onClick={async () => {
          const link = choosing ? { caseNumbers: ids.map(id => picked[id]) } : { reason };
          if (await act('linkEvidence', { target: round.target, run, checks: ids, ...link }, '已关联测试依据')) close();
        }}>保存依据</Btn>
      </div>
    </div>
  </Dialog>;
}

export function EvidenceList() {
  const { ticket, busy } = useStudio();
  const [linking, show] = useState(false);
  const [expanded, expand] = useState(false);
  const rows = coverage(ticket);
  const retained = rows.filter(r => r.regression);
  const total = retained.length;
  const passed = retained.filter(r => r.proof).length;
  const fold = total >= 3 && total < rows.length && passed === total;
  const label = <span>本轮回归 {passed}/{total}</span>;
  const gaps = rows.filter(r => !r.proof);
  const round = ticket.rounds.at(-1)!;
  const editable = ticket.stage !== 'done' && (!round.review || round.review.state === 'approved');
  return <section className="evidence-list">
    <div className="row spread"><h3>验收标准</h3>
      <div className="row">
        {fold ? <Btn small kind="link" aria-expanded={expanded} end={expanded ? 'down' : 'next'}
          onClick={() => expand(!expanded)}>{label}</Btn> : total > 0 && label}
        <span className={gaps.length ? 'needs-proof' : 'green'}>已关联 {rows.length - gaps.length}/{rows.length}</span>
      </div>
    </div>
    {rows.map(({ criterion, text, proof }) => proof ?
      <details key={criterion} hidden={fold && proof.regression && !expanded}>
        <summary><span>{text}</span><span className="source">{proof.regression ? '回归通过' : proofLabels[proof.via]} <Icon name="next" size={13}/></span></summary>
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
      <p className="hint">{currentPasses(round).some(n => round.tests[n - 1].preexisting?.length) ?
        '起点已有同编号用例，请核对它对应的标准。' : '已有结果可以证明时，核对后关联。其他情况请补测。'}</p>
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
