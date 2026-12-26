import { useState } from 'react';
import { reviewHandoff } from '../../shared/studio-handoff';
import { findings, needsResponse, sharedVotes, workerNames, type Review, type Reviewer, type Worker } from '../../shared/studio';
import { Avatar, Btn, Callout, Loading, WorkerSelect, useStudio } from './ui';
import { FailureHistory, TestLog } from './test-results';
import { EvidenceList, Supplement } from './evidence';
import { comparisonState } from '../../shared/studio-comparison';
import { Comparison } from './comparison';
import { useDraft } from './drafts';
import { ImpactList } from './specifications';

export function ReviewResult({ review }: {review: Review}) {
  const all = findings(review);
  return <div className="reviews vertical">
    <div className="row spread"><h3>独立意见</h3><span className="muted">{review.opinions.filter(Boolean).length} / {review.panel.length} 已完成</span></div>
    <div className="opinion-grid">
      {review.panel.map(({ role, worker }, i) => {
        const item = review.opinions[i];
        return <section className="opinion" key={i}>
          <div className="row"><Avatar worker={item?.worker ?? worker} size={28}/><div><b>{role}</b><div className="muted">{workerNames[item?.worker ?? worker]}</div></div></div>
          {item && !review.opinions.every(Boolean) ? <p className="hint">已提交，收齐后公布。</p> : item ? <>
            <p>{item.summary}</p>
            {!item.findings.length ? <span className="state-tag">未发现阻塞问题</span> :
              all.filter(f => f.role === role).map(f => <p className="finding" key={f.id}><b>{f.id}</b> {f.text}</p>)}
          </> : <p className="hint">等待提交独立意见</p>}
        </section>;
      })}
    </div>
    {sharedVotes(review).map((votes, round) => <section key={round} className="discussion">
      <h3>相互核对 · 第 {round + 1} 次</h3>
      {review.guidance[round] && <div className="guidance">{review.guidance[round]}</div>}
      {votes.map((vote, i) => <div key={i} className="vote">
        <div className="row"><Avatar worker={vote?.worker ?? review.panel[i].worker} size={23}/><b>{review.panel[i].role}</b>
          {vote?.worker === 'manual' && <span className="muted">手动录入</span>}
          {vote ? vote.fix.length ? <span className="decision">修复 {vote.fix.join('、')}</span> :
            <span className="green">通过</span> : <span className="muted">等待核对</span>}</div>
        {vote && <p>{vote.reasoning}</p>}
      </div>)}
    </section>)}
    {review.state === 'discussing' && <section className="discussion">
      <h3>第 {review.votes.length} 次核对 · {review.votes.at(-1)?.filter(Boolean).length} / {review.panel.length} 已提交</h3>
      {review.guidance.at(-1) && <p>{review.guidance.at(-1)}</p>}
      <p className="hint">收齐后一起显示本轮结论。</p>
    </section>}
  </div>;
}
function ManualInput({ review, index, voting }: {review: Review; index: number; voting: boolean}) {
  const { act, busy, copy, ticket } = useStudio();
  const member = review.panel[index];
  const draft = useDraft([ticket.id, review.target, ticket.rounds.at(-1)?.tests.length, review.state, review.votes.length, index].join(':'),
    { text: '', issues: '', fix: [] as string[] });
  const { text, issues, fix } = draft.value;
  const share = () => copy(reviewHandoff(ticket, review, index));
  return <form className="manual-review vertical" onSubmit={async e => {
    e.preventDefault();
    const common = { index, target: review.target };
    if (await (voting ? act('vote', { ...common, reasoning: text, fix }) :
      act('opinion', { ...common, summary: text, findings: issues.split('\n').map(s => s.trim()).filter(Boolean) }))) draft.reset();
  }}>
    <div className="row spread"><h3>{member.role} · 手动录入</h3>
      <Btn kind="link" small icon="copy" onClick={share}>复制评审任务</Btn></div>
    {!voting ? <label className="field">需要修复的问题
      <textarea rows={2} value={issues} onChange={e => draft.edit({ issues: e.target.value })} placeholder="一行一条。没有问题则留空。"/>
    </label> : !!findings(review).length && <>
      <h4>选择必须修复的问题</h4>
      {findings(review).map(f => <label key={f.id} className="check"><input type="checkbox" checked={fix.includes(f.id)}
        onChange={e => draft.edit({ fix: e.target.checked ? [...fix, f.id] : fix.filter(id => id !== f.id) })}/>{f.id} {f.text}</label>)}
    </>}
    <label className="field">{voting ? '最终结论的依据' : '独立评审意见'}
      <textarea value={text} onChange={e => draft.edit({ text: e.target.value })} rows={2} required/>
    </label>
    <div className="buttons">
      <Btn type="submit" disabled={busy || !text.trim()} kind="primary">{!voting ? '提交意见' : fix.length ? '要求修复所选问题' : '同意通过'}</Btn>
    </div>
  </form>;
}
function Panel() {
  const { board, act, busy, ticket } = useStudio();
  const round = ticket.rounds.at(-1)!;
  const { codex, pi } = board.agents;
  const options: Worker[] = [...(codex ? ['codex' as const] : []), ...(pi ? ['pi' as const] : [])];
  const slots = ['实现正确性', '边界与测试', '可维护性', '用户体验'];
  const defaults = (index: number): Reviewer => ({ worker: options.length ? options[index % options.length] : 'manual', role: slots[index] });
  const [members, set] = useState([defaults(0), defaults(1)]);
  const edit = (index: number, patch: Partial<Reviewer>) => set(members.map((m, n) => index === n ? { ...m, ...patch } : m));
  const anyAI = members.some(m => m.worker !== 'manual');
  return <div className="vertical">
    <div><h2>选择评审人</h2>
      <p>先独立检查同一份代码，再互看意见。只有所有人同意相同的修复清单，才能形成结论。</p></div>
    <div className="panel-edit">
      {members.map((m, index) => <div className="member" key={index}>
        <WorkerSelect name={'评审人 ' + (index + 1)} value={m.worker} set={worker => edit(index, { worker })}/>
        <input aria-label={'评审分工 ' + (index + 1)} value={m.role} maxLength={80} placeholder="从什么角度检查" onChange={e => edit(index, { role: e.target.value })}/>
        {members.length > 2 && <Btn kind="quiet" icon="close" aria-label="移除评审人" onClick={() => set(members.filter((_, i) => i !== index))}/>}
      </div>)}
      {members.length < 4 && <Btn className="dashed" icon="plus" onClick={() => set([...members, defaults(members.length)])}>添加评审人</Btn>}
    </div>
    <div className="action-end">
      <p className="hint">{anyAI ? '需求、' + (round.baseline ? '所选的 ' + round.files!.length + ' 个文件全文' : '完整差异') +
        '、测试摘要及所有评审意见将发送给选中的模型。每位 Agent 至少调用两次。' :
        '手动录入每位评审人的意见与核对结果。'}</p>
      <Btn kind="primary" icon="review" disabled={busy || members.some(m => !m.role.trim())}
        onClick={() => act('review', { panel: members })}>发起并行评审</Btn>
    </div>
  </div>;
}
export function ReviewGroup({ back }: {back: () => void}) {
  const { ticket, busy, act } = useStudio();
  const round = ticket.rounds.at(-1)!;
  const review = round.review;
  const { pending: needsComparison } = comparisonState(ticket);
  const draft = useDraft(ticket.id + ':guidance:' + round.target + ':' + round.tests.length, { guidance: '' });
  const { guidance } = draft.value;
  const voting = review?.state === 'discussing';
  const collecting = review?.state === 'collecting';
  const pending = review?.panel.map((member, index) => ({ ...member, index }))
    .filter(m => needsResponse(review, m.index)) ?? [];
  const automatic = pending.filter(m => m.worker !== 'manual');
  return <div className="vertical">
    <FailureHistory/>
    <ImpactList items={ticket.impacts}/>
    <TestLog result={round.tests.at(-1)!}/>
    {!review && <EvidenceList/>}
    <Comparison key={ticket.version} back={back}/>
    {!review ? <div hidden={needsComparison}><Panel/></div> : <>
      {review.state === 'disputed' && <Callout tone="warn"><b>评审存在分歧</b><p>需要修复的问题还没有达成一致。可以补充依据再讨论，也可以退回开发。</p></Callout>}
      {ticket.job && <Loading text={collecting ? '独立评审中，等待所有人提交意见' : '已向每位评审人共享完整意见'}/>}
      <ReviewResult review={review}/>
      {!ticket.job && <>
        {pending.filter(m => m.worker === 'manual').map(({ index }) =>
          <ManualInput review={review} key={index + review.state + review.votes.length} index={index} voting={voting}/>)}
        {collecting && review.opinions.every(Boolean) && <Btn kind="primary" disabled={busy} onClick={() => act('discuss')}>共享意见并开始核对</Btn>}
        {review.state === 'disputed' ? <>
          <label className="field">补充讨论依据
            <textarea value={guidance} onChange={e => draft.edit({ guidance: e.target.value })} placeholder="针对争议，补充复现方式、约束或标准" rows={3}/>
          </label>
          <Btn kind="primary" icon="chat" disabled={busy || !guidance.trim()} onClick={async () => {
            if (await act('discuss', { guidance })) draft.reset();
          }}>再次核对意见</Btn>
        </> : (automatic.length > 0 || (voting && !pending.length)) && <>
          <Btn disabled={busy} kind="primary" icon="reload"
            onClick={() => act(collecting ? 'review' : 'discuss')}>重试未完成的评审</Btn>
          {automatic.map(m => <div key={m.index} className="row spread">
            <span>{m.role} · {workerNames[m.worker]}</span>
            <Btn small disabled={busy} onClick={() => act('takeover', { index: m.index, target: review.target })}>改为手动接手</Btn>
          </div>)}
        </>}
      </>}
    </>}
    <div className="row">
      {!needsComparison && <Btn kind="quiet" icon="back" disabled={busy || !!ticket.job} onClick={back}>退回开发</Btn>}
      <Supplement/>
    </div>
  </div>;
}
