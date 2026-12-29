import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { duration, executionTiming } from '../../shared/studio-diagnostics';
import { canVerifyExisting, nextStep, priorities, stages, steps, ticketKey, type Activity, type Stage } from '../../shared/studio';
import { countLabel, coverage, outcome, repairHint } from '../../shared/studio-checks';
import { formattingRepair } from '../../shared/studio-assignment';
import { comparisonHint } from './comparison';
import { download, stamp, type Diff } from './api';
import { Icon, type IconName } from './icons';
import { Btn, Callout, Circle, CopyPath, Dialog, Loading, Menu, Rank, useData, useStudio, useTicket, type Tab } from './ui';
import { Workflow } from './workflow';
import { useDraft } from './drafts';

const tabs: [Tab, string, IconName][] = [
  ['work', '当前步骤', 'tasks'], ['changes', '代码差异', 'code'], ['docs', 'Markdown', 'files'], ['activity', '全部动态', 'history'],
];
function Progress() {
  const ticket = useTicket();
  const current = stages.indexOf(ticket.stage);
  const labels = ['需求澄清', '开发', '测试', '评审', '交付'];
  return <ol className="progress" aria-label="工作进度">
    {labels.map((label, i) => <li key={label} className={i < current ? 'past' : i === current ? 'current' : ''}
      aria-current={i === current ? 'step' : undefined}>
      <span>{i < current ? <Icon name="check" size={13}/> : i + 1}</span>{label}
    </li>)}
  </ol>;
}
function NoteForm() {
  const { act, busy, ticket } = useStudio();
  const draft = useDraft(ticket.id + ':note', { text: '' });
  const { text } = draft.value;
  if (ticket.archived) return null;
  const send = async () => {
    if (text.trim() && await act('note', { message: text }, '进展已记入 Markdown')) draft.reset();
  };
  return <form className="note-form" onSubmit={e => { e.preventDefault(); void send(); }}>
    <textarea placeholder="记录进展或下一步…" value={text} maxLength={6000} rows={2} aria-label="进展说明"
      disabled={busy} onChange={e => draft.edit({ text: e.target.value })} onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void send(); }}/>
    <div className="row spread"><span className="hint">Ctrl + Enter</span>
      <Btn small disabled={busy || !text.trim()} kind="quiet" type="submit" icon="send">记录</Btn></div>
  </form>;
}
function History({ version, close }: { version: number; close: () => void }) {
  const { ticket } = useStudio();
  const { value, error } = useData<{ markdown: string }>('/issues/' + ticket.id + '/history/' + version);
  return <Dialog title={'当时的交接文档 · 第 ' + version + ' 次更新'} onClose={close} wide>
    {error ? <Callout tone="error">{error}</Callout> : !value ? <Loading/> : <>
      <div className="snapshot"><Markdown text={value.markdown}/></div>
      <div className="buttons"><Btn icon="download" onClick={() => download(ticketKey(ticket.number) + '-' + version + '.md', value.markdown)}>下载此版本</Btn></div>
    </>}
  </Dialog>;
}
function Timeline({ short = false }: {short?: boolean}) {
  const { ticket, route, go } = useStudio();
  const [version, set] = useState<number>();
  const events = [...ticket.events].reverse();
  const jump = (tab: Tab) => go(route.view, ticket.id, tab);
  const entry = (event: Activity) => <li key={event.version}>
    <span className={'pin s-' + event.stage}/>
    <div className="event-main">
      <b>{event.title}</b>
      <div className="event-info">{event.actor}<i/> {stamp(event.at)}
        {event.run && <><i/>{(event.run.durationMs / 1000).toFixed(1)} 秒</>}
        {!short && event.step && <><i/>步骤用时 {duration(event.step.durationMs)}</>}
      </div>
      {event.detail && (!short || event.title === '补充进展') && <p>{event.detail}</p>}
      {!short && event.run && <div className="event-info">{event.run.model || 'CLI 默认模型'}{event.run.usage &&
        <> · 输入 {event.run.usage.inputTokens} / 输出 {event.run.usage.outputTokens} tokens</>}</div>}
    </div>
    {!short && <Btn kind="link" small onClick={() => set(event.version)}>当时的文档</Btn>}
  </li>;
  return <div className={short ? 'recent timeline' : 'timeline'}>
    <div className="row spread">
      <h2>{short ? '最近进展' : '变更记录'}</h2>
      {short && <Btn kind="link" end="next" small onClick={() => jump('activity')}>全部</Btn>}
    </div>
    <NoteForm/>
    <ul>{(short ? events.slice(0, 4) : events).map(entry)}</ul>
    {version && <History version={version} close={() => set(undefined)}/>}
  </div>;
}
function Versions({ close }: { close: () => void }) {
  const ticket = useTicket();
  return <Dialog title="需求版本记录" wide onClose={close}>
    <div className="versions">
      {ticket.changeReason && <Callout>第 {ticket.revision} 版正在梳理 · {ticket.changeReason}</Callout>}
      {ticket.revisions.map((v, index) => {
        const last = ticket.revisions[index - 1];
        const removed = last?.criteria.filter(c => !v.criteria.includes(c)) ?? [];
        return <section key={v.revision}>
          <div className="row spread"><h3>第 {v.revision} 版 · {v.title}</h3><span className="muted">{stamp(v.at)} 确认</span></div>
          {v.reason && <p className="guidance">{v.reason}</p>}
          <h4>目标与范围</h4>
          {last && last.goal !== v.goal && <p className="previous">原目标　{last.goal}</p>}
          <p>{v.goal}</p>
          {last?.scope && last.scope !== v.scope && <p className="previous">原范围　{last.scope}</p>}
          {v.scope && <p>{v.scope}</p>}
          <h4>验收标准</h4>
          {v.criteria.map((c, i) => last && !last.criteria.includes(c) ?
            <p key={i} className="green">新增　{c}</p> : <p key={i}>{c}</p>)}
          {removed.map((c, i) => <p key={i} className="red">移除　{c}</p>)}
          {!!v.questions.length && <details><summary>已确认的问题 · {v.questions.length}</summary>
            {v.questions.map((q, i) => <p key={i}><b>{q.prompt}</b> {q.answer}</p>)}
          </details>}
        </section>;
      }).reverse()}
      <section><h3>最初的想法</h3><p>{ticket.originalTitle}</p>{ticket.brief && <p>{ticket.brief}</p>}</section>
    </div>
  </Dialog>;
}
function ExecutionTime() {
  const { ticket } = useStudio();
  const timing = executionTiming(ticket);
  if (!timing) return null;
  const last = ticket.rounds.at(-1)?.tests.at(-1);
  const slow = last?.report?.slowest;
  const lead = last?.durationMs && last.feedback ? last.durationMs - (last.feedback.firstMs ?? last.feedback.elapsedMs) : 0;
  return <details className="execution-time">
    <summary>{ticket.job ? '此前步骤用时' : '执行用时'} · {duration(timing.total)}</summary>
    <dl>{timing.parts.map(({ name, count, ms }) => <Fragment key={name}>
      <dt>{name}{count > 1 && ' · ' + count + ' 次'}</dt>
      <dd>{duration(ms)}</dd>
    </Fragment>)}</dl>
    <p className="hint">本版已记录的步骤。并行工作只计一次，不含等待确认。
      {!!timing.stopped && '含 ' + timing.stopped + ' 次中断。'}</p>
    {last?.durationMs !== undefined && <div className="last-duration">
      <p>最近测试 · {duration(last.durationMs)}</p>
      {lead > 0 && <p>首批相关用例提前 {duration(lead)} 返回</p>}
      {slow && <p>最慢测试类 · {duration(slow.durationMs)}<br/>
        <code title={slow.suite}>{slow.suite.split('.').at(-1)}</code></p>}
    </div>}
  </details>;
}
function Overview() {
  const { ticket, project, go } = useStudio();
  const round = ticket.stage === 'clarify' ? undefined : ticket.rounds.at(-1);
  const checks = coverage(ticket);
  const last = round?.tests.at(-1);
  const panel = round?.review;
  const runs = ticket.events.flatMap(e => e.run ? [e.run] : []);
  const seconds = Math.round(runs.reduce((ms, run) => ms + run.durationMs, 0) / 1000);
  const [versions, open] = useState(false);
  return <aside className="overview">
    <section>
      <div className="row spread"><h2>{round?.target ? '交付概览' : '需求信息'}</h2>
        {ticket.revisions.length > 0 && <Btn small kind="link" onClick={() => open(true)}>版本记录</Btn>}</div>
      {versions && <Versions close={() => open(false)}/>}
      <dl>
        {!round?.target && <><dt>项目</dt><dd>{project.name}</dd>
          <dt>当前状态</dt><dd><Circle stage={ticket.stage}/></dd></>}
        <dt>需求版本</dt><dd>第 {ticket.revision} 版</dd>
        {round && <><dt>开发轮次</dt><dd>第 {round.number} 轮</dd></>}
        {round?.target && <><dt>代码版本</dt><dd><code title={round.target}>{round.target.slice(0, 9)}</code></dd></>}
        {!!round?.tasks.length && <><dt>开发任务</dt><dd>{round.tasks.filter(t => t.status === 'done').length}/{round.tasks.length} 完成</dd></>}
        {round?.target && <><dt>测试依据</dt><dd>{checks.filter(c => c.proof).length}/{checks.length} 条标准</dd></>}
        {last && <><dt>最近测试</dt><dd title={last.command}>{last.report ? countLabel(last.report) :
          (last.source === 'manual' ? '手动 · ' : '') + outcome(last)}</dd></>}
        {panel && <><dt>评审结果</dt><dd>{panel.state === 'approved' ? panel.panel.length + ' 人一致通过' :
          panel.state === 'disputed' ? '存在分歧' : panel.state === 'collecting' ?
            panel.opinions.filter(Boolean).length + '/' + panel.panel.length + ' 已提交' : '核对中'}</dd></>}
        {!!runs.length && <><dt>模型调用</dt>
          <dd title="已记录的成功调用及累计用时，含并行任务">{runs.length} 次 · 累计 {seconds >= 60 && Math.floor(seconds / 60) + ' 分 '}{seconds % 60} 秒</dd></>}
        {ticket.previous && <><dt>上次交付</dt><dd><Btn kind="link" small title={ticket.previous.title}
          onClick={() => go('board', ticket.previous!.id)}>{ticketKey(ticket.previous.number)}</Btn></dd></>}
        {!!ticket.followUps?.length && <><dt>后续变更</dt><dd>{ticket.followUps.map(link => <Btn key={link.id} small
          kind="link" title={link.title} onClick={() => go('board', link.id)}>{ticketKey(link.number)}</Btn>)}</dd></>}
      </dl>
      {ticket.stage !== 'clarify' && <ExecutionTime/>}
      {ticket.stage !== 'clarify' && <details className="criteria">
        <summary>目标与验收标准 · {ticket.criteria.length}</summary>
        <p>{ticket.goal}</p>{ticket.scope && <p>{ticket.scope}</p>}
        <ul>{ticket.criteria.map((c, i) => <li key={i}>{c}</li>)}</ul>
      </details>}
    </section>
    <Timeline short/>
  </aside>;
}
function Markdown({ text }: {text: string}) {
  const lines = text.split('\n');
  const nodes: ReactNode[] = [];
  let code: string[] = [];
  function flush(i: number) {
    if (code.length) nodes.push(<pre key={'block' + i}>{code.join('\n')}</pre>);
    code = [];
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('    ')) { code.push(line.slice(4)); continue; }
    flush(i);
    if (!line.trim()) continue;
    if (line.startsWith('# ')) nodes.push(<h2 key={i}>{line.slice(2)}</h2>);
    else if (line.startsWith('## ')) nodes.push(<h3 key={i}>{line.slice(3)}</h3>);
    else if (line.startsWith('### ')) nodes.push(<h4 key={i}>{line.slice(4)}</h4>);
    else if (/^\s*- /.test(line)) nodes.push(<div className={'point' + (line.startsWith(' ') ? ' indent' : '')} key={i}>{line.trim().slice(2)}</div>);
    else nodes.push(<p key={i}>{line}</p>);
  }
  flush(lines.length);
  return <article className="markdown">{nodes}</article>;
}
function Documents() {
  const { ticket, copy, act, busy } = useStudio();
  const [name, setName] = useState('NEXT.md');
  const [raw, setRaw] = useState(false);
  const doc = ticket.documents[name] ?? ticket.documents['NEXT.md'];
  return <div className="docs">
    <div className="row spread"><h2>需求文档</h2>
      <div className="row"><Btn small icon="copy" onClick={() => copy(doc, '已复制 Markdown')}>复制</Btn>
        <Btn small icon="download" onClick={() => download(ticketKey(ticket.number) + '-' + name, doc)}>下载文档</Btn></div>
    </div>
    <p className="hint">NEXT.md 包含最新进度和下一步，可直接交给另一个 Agent。</p>
    <CopyPath value={ticket.folder}/>
    <div className="doc-layout">
      <div className="doc-index">
        {Object.keys(ticket.documents).map(n => <button key={n} onClick={() => setName(n)} aria-pressed={n === name}>
          <Icon name="file" size={16}/>{n}</button>)}
        <Btn kind="quiet" icon="reload" small disabled={busy} onClick={() => act('rebuild', {}, '已从已保存记录生成文档')}>重新生成</Btn>
      </div>
      <div className="doc-view">
        <div className="doc-head"><span>{name}</span>
          <div className="segmented"><button aria-pressed={!raw} onClick={() => setRaw(false)}>预览</button><button aria-pressed={raw} onClick={() => setRaw(true)}>源码</button></div>
        </div>
        {raw ? <pre className="raw">{doc}</pre> : <Markdown text={doc}/>}
      </div>
    </div>
  </div>;
}
export function CodeDiff({ round, compact = false }: {round?: number; compact?: boolean}) {
  const ticket = useTicket();
  const selected = ticket.rounds.find(r => r.number === round) ?? ticket.rounds.at(-1);
  const { value, error, retry } = useData<Diff>(selected?.target && !selected.baseline ? '/issues/' + ticket.id + '/diff?round=' + selected.number : '');
  if (!selected?.target) return <p className="hint">合并开发任务后可查看代码差异。</p>;
  if (selected.baseline) return compact ? null : <div className="vertical">
    <p>核验提交 <code>{selected.target.slice(0, 9)}</code> 的已有功能，没有代码改动。</p>
    {selected.files?.map(file => <code key={file}>{file}</code>)}
    <CopyPath value={selected.directory!}/>
  </div>;
  if (error) return <Callout tone="error">{error} <Btn small onClick={retry}>重试</Btn></Callout>;
  if (!value || value.target !== selected.target) return <Loading/>;
  const { base, target, diff, files } = value;
  const saves = () => download(ticketKey(ticket.number) + '-' + target.slice(0, 8) + '.patch', diff);
  if (compact) return <Btn icon="download" onClick={saves}>下载补丁</Btn>;
  return <div className="diff">
    <div className="row spread">
      <div className="row mono"><span>{base.slice(0, 8)}</span><Icon name="arrow"/><span>{target.slice(0, 8)}</span></div>
      <Btn icon="download" small onClick={saves}>下载补丁</Btn>
    </div>
    <p>相对项目起点，共改动 {files.length} 个文件。</p>
    {diff.split(/^diff --git /m).filter(Boolean).map((section, i) => <details open key={i}>
      <summary><Icon name="file" size={16}/>{files[i] || section.split('\n')[0]}</summary>
      <pre>{section.split('\n').slice(1).map((line, n) => <span key={n}
        className={line.startsWith('@@') ? 'range' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : ''}>{line + '\n'}</span>)}</pre>
    </details>)}
  </div>;
}
function Changes() {
  const ticket = useTicket();
  const rounds = ticket.rounds.filter(r => r.target);
  const [round, set] = useState(rounds.at(-1)?.number);
  return <>
    <div className="row spread section-head"><h2>{rounds.find(r => r.number === round)?.baseline ? '核验文件' : '代码差异'}</h2>
      {rounds.length > 1 && <select aria-label="选择轮次" value={round} onChange={e => set(Number(e.target.value))}>
        {rounds.map(r => <option key={r.number} value={r.number}>第 {r.number} 轮</option>)}</select>}
    </div>
    <CodeDiff round={round}/>
  </>;
}
export function ReturnDialog({ revise, close }: {revise: boolean; close: () => void}) {
  const { act, busy, go, route, ticket } = useStudio();
  const hint = revise ? '' : ticket.stage === 'test' ? repairHint(ticket) : ticket.stage === 'review' ? comparisonHint(ticket) : '';
  const format = !revise && !hint && ticket.stage === 'test' && formattingRepair(ticket.rounds.at(-1)!);
  const [reason, set] = useState(format ? format.instructions : hint);
  const title = revise ? '变更需求' : '退回开发';
  return <Dialog title={title} onClose={close} wide={!!hint}>
    <form className="form vertical" onSubmit={async e => {
      e.preventDefault();
      if (await act(revise ? 'revise' : 'return', { reason })) { close(); go(route.view, ticket.id); }
    }}>
      <p>{revise && canVerifyExisting(ticket) ? '原需求版本会保留。重新确认后仍可核验已有功能或安排开发。' :
        revise ? '原有记录和工作目录都会保留。重新确认后，从最近一次合并的代码继续开发。' :
        '从当前代码开启下一轮开发。修好后需要重新测试和评审。'}</p>
      <label className="field">{revise ? '变更原因' : '需要修正什么'}
        <textarea data-focus value={reason} required maxLength={6000} onChange={e => set(e.target.value)} rows={hint ? 8 : 4}/></label>
      {hint && <p className="hint">已带入待修复用例名，可直接修改。分工或开发时会把这段说明发给所选 Agent，不会附上测试日志。</p>}
      {format && reason === format.instructions && <p className="hint">核对文件后会带入手动任务，由你在独立目录整理格式。不会自动运行命令。</p>}
      <div className="buttons"><Btn onClick={close}>取消</Btn><Btn kind="primary" type="submit" disabled={busy || !reason.trim()}>{title}</Btn></div>
    </form>
  </Dialog>;
}

export function Detail() {
  const { ticket, route, act, go, busy } = useStudio();
  const [confirm, set] = useState<'revise' | 'return'>();
  const locked = busy || !!ticket.job;
  const current: Stage = ticket.stage;
  const tab = route.tab;
  const flowId = tab === 'work' && ticket.job?.flow ? ticket.job.id : undefined;
  useEffect(() => {
    document.querySelector('.main-scroll')?.scrollTo(0, 0);
    if (flowId) document.querySelector('.workflow .running')?.scrollIntoView({ block: 'nearest' });
  }, [current, tab, ticket.rounds.length, flowId]);
  return <div className={'detail tab-' + tab}>
    <div className="detail-title">
      <h1>{ticket.title}</h1>
      <div className="row">
        <Menu name="调整优先级" trigger={<Rank value={ticket.priority} label/>}>
          {Object.entries(priorities).map(([key, name]) => <button key={key} disabled={locked || ticket.archived}
            onClick={() => act('priority', { priority: key })}><Rank value={key as typeof ticket.priority}/>{name}优先级</button>)}
        </Menu>
        <Menu name="需求操作" trigger={<Icon name="more" size={20}/>}>
          {current !== 'clarify' && !ticket.applied && !ticket.archived &&
            <button disabled={locked} onClick={() => set('revise')}><Icon name="pencil"/>变更需求</button>}
          {!ticket.archived && ['test', 'review', 'accept'].includes(current) &&
            <button disabled={locked} onClick={() => set('return')}><Icon name="back"/>退回开发</button>}
          {!ticket.archived && ['test', 'review', 'accept', 'done'].includes(current) &&
            <button disabled={locked} onClick={() => act('refresh', { target: ticket.rounds.at(-1)!.target },
              '将从同一提交新建验证目录，保留原目录和记录')}><Icon name="reload"/>新建验证目录</button>}
          <button disabled={locked} onClick={async () => {
            if (await act(ticket.archived ? 'restore' : 'archive')) go(ticket.archived ? 'board' : route.view);
          }}><Icon name="archive"/>{ticket.archived ? '恢复到看板' : '归档需求'}</button>
        </Menu>
      </div>
    </div>
    <Progress/>
    <div className="tabs">
      {tabs.map(([key, label, icon]) => <button key={key} aria-pressed={tab === key} onClick={() => go(route.view, ticket.id, key)}>
        <Icon name={icon} size={16}/>{key === 'changes' && ticket.rounds.at(-1)?.baseline ? '核验文件' : label}</button>)}
    </div>
    {ticket.documentError && <Callout tone="warn">{ticket.documentError}</Callout>}
    <div className="detail-content">
      <div className="focus">
        {tab === 'work' ? ticket.archived ? <Callout>已归档 · {steps[current]} <Btn disabled={busy} onClick={async () => {
          if (await act('restore')) go('board', ticket.id);
        }}>恢复到看板</Btn></Callout> :
          <><h2 className="visually-hidden">{nextStep(ticket)}</h2><Workflow key={ticket.stage + '-' + ticket.revision} back={() => set('return')}/></> :
            tab === 'docs' ? <Documents/> : tab === 'activity' ? <Timeline/> : <Changes/>}
      </div>
      {tab === 'work' && <Overview/>}
    </div>
    {confirm && <ReturnDialog revise={confirm === 'revise'} close={() => set(undefined)}/>}
  </div>;
}
