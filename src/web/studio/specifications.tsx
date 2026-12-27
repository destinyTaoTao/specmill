import { useState, type ReactNode } from 'react';
import { affectedSpecs, comparisonLabel, currentSpecs, precedingSpec, ruleChanges, ruleFiles, type ProjectComparison,
  type PublishedSpec, type RuleImpact, type SpecAction, type SpecBook } from '../../shared/studio-specs';
import { ticketKey } from '../../shared/studio';
import { proofLabels } from '../../shared/studio-checks';
import { stamp } from './api';
import { Btn, Callout, Loading, useData, useStudio } from './ui';
import { Icon } from './icons';
import { useDraft } from './drafts';

export function useEdition() {
  const { project, board } = useStudio();
  return board.issues.reduce((v, t) => t.projectId === project.id ? Math.max(v, t.specEdition ?? 0) : v, 0);
}
export function useSpecs(optional = false) {
  const { project } = useStudio();
  const edition = useEdition();
  return useData<SpecBook>(optional && !edition ? '' : '/projects/' + project.id + '/specs?edition=' + edition);
}

export function PlanImpact({ files, specs }: { files: string[]; specs: ReturnType<typeof useSpecs> }) {
  const { value, error, retry } = specs;
  if (error) return <Callout tone="warn">暂时无法核对关联规则。<Btn small onClick={retry}>重试</Btn></Callout>;
  return value && <ImpactList planned items={affectedSpecs(value, files)}/>;
}

export function ImpactList({ items, planned }: { items?: RuleImpact[]; planned?: boolean }) {
  const { ticket } = useStudio();
  if (!items?.length) return null;
  return <details className="rule-impact">
    <summary>{planned ? '预计影响 ' + items.length + ' 组规则' :
      ticket.stage === 'test' ? '建议回归 ' + items.length + ' 组规则' : '核对关联规则 · ' + items.length + ' 组'}</summary>
    <p className="hint">这些规则的交付记录涉及相同文件，请检查原有行为。</p>
    {items.map(s => <div key={s.key}>
      <b>{s.topic}</b> · {s.key}
      <p className="hint">{s.files.join('、')}</p>
      <ul>{s.checks.map((check, i) => <li key={i}>{check.text} <span className="hint">原测试 {s.round}/{check.run}</span></li>)}</ul>
    </div>)}
  </details>;
}

type Controls = { children?: ReactNode; disabled?: boolean };
export function SpecApproval({ children, disabled }: Controls) {
  const { ticket, go } = useStudio();
  const publication = ticket.rounds.at(-1)!.publication;
  const [open, setOpen] = useState(false);
  const { value, error, retry } = useSpecs();
  if (publication) {
    const newer = value?.history.find(s => s.mode === 'replace' && s.basis === publication.key);
    return <div className="spec-note row spread">
      <span>{newer ? '已由 ' + ticketKey(newer.source.number) + ' 替代' : '已记入项目规格'} · {publication.topic}</span>
      <Btn small kind="link" end="next" onClick={() => go('documents')}>查看项目规格</Btn>
    </div>;
  }
  if (ticket.stage === 'done' && !open) return <div className="row spread">
    <span className="hint">本次交付尚未加入项目规格</span>
    <Btn small kind="link" onClick={() => setOpen(true)}>加入项目规格</Btn>
  </div>;
  if (error) return <Callout tone="warn">{error} <Btn small onClick={retry}>重新读取项目规格</Btn></Callout>;
  if (!value) return <Loading text="正在读取项目规格"/>;
  return <Proposal key={[ticket.id, ticket.stage, ticket.rounds.at(-1)!.number, value.edition].join(':')} book={value} disabled={disabled} close={() => setOpen(false)}>{children}</Proposal>;
}

function Proposal({ book, children, disabled, close }: Controls & { book: SpecBook; close: () => void }) {
  const { ticket, act, busy } = useStudio();
  const done = ticket.stage === 'done';
  const round = ticket.rounds.at(-1)!;
  const selected = currentSpecs(book);
  const previous = precedingSpec(book, ticket);
  const outdated = previous && !selected.some(s => s.key === previous.key);
  const [editing, edit] = useState(!!outdated);
  const draft = useDraft([ticket.id, 'publish', round.number, round.target, ticket.stage, book.edition].join(':'), {
    topic: ticket.title, mode: (previous ? 'replace' : 'add') as SpecAction | 'later', id: outdated ? '' : previous?.key ?? '',
  });
  const { topic, mode, id } = draft.value;
  const [ack, confirm] = useState(false);
  const related = mode === 'replace' || mode === 'extend';
  const basis = related && selected.find(s => s.key === id) || undefined;
  const changes = mode === 'replace' && basis ? ruleChanges(basis.checks.map(c => c.text), ticket.criteria) : undefined;
  const impacts = done || round.baseline ? [] : affectedSpecs(book, round.files ?? []).filter(s => !changes || s.key !== basis?.key);
  const invalid = (related && !basis) || ((mode === 'replace' || !!impacts.length) && !ack) || (mode === 'add' && !topic.trim());
  const submit = async () => {
    if (await act(done ? 'publish' : 'accept', { target: round.target,
      impact: done ? undefined : { edition: book.edition, keys: impacts.map(s => s.key) },
      spec: mode === 'later' ? undefined : { edition: book.edition, mode, topic: mode === 'add' ? topic : undefined, basis: basis?.key } }))
      draft.reset();
  };
  return <>
    <div className="spec-proposal">
      <div className="row spread">
        <span>{mode === 'later' ? '仅交付，本次不更新项目规格' :
          mode === 'add' ? '将验收标准加入项目规格 · ' + topic :
            (mode === 'extend' ? '保留并补充' : '更新项目规格') + ' · ' + (basis?.topic ?? '请选择原规则')}</span>
        <Btn kind="link" small aria-expanded={editing} onClick={() => edit(!editing)}>{editing ? '收起' : '调整规则'}</Btn>
      </div>
      {outdated && <p className="needs-proof">原规则已被替代，请对照最新版本核对本次变更。</p>}
      {editing && <div className="spec-options">
        <label className="field">更新方式<select value={mode} onChange={e => {
          draft.edit({ mode: e.target.value as typeof mode }); confirm(false);
        }}>
          {!previous && <option value="add">新增规则</option>}
          {!!selected.length && <><option value="replace">用本次标准替代原规则</option>
            <option value="extend">保留原规则，单独补充</option></>}
          {!done && <option value="later">仅交付，稍后再决定</option>}
        </select></label>
        {mode === 'add' && <label className="field">规则主题
          <input maxLength={160} value={topic} onChange={e => draft.edit({ topic: e.target.value })}/></label>}
        {related && <label className="field">原规则<select value={id} onChange={e => { draft.edit({ id: e.target.value }); confirm(false); }}>
          <option value="">选择当前规则</option>
          {selected.map(s => <option key={s.key} value={s.key}>{s.topic} · {ticketKey(s.source.number)} · 第 {s.revision} 版</option>)}
        </select></label>}
      </div>}
      {basis && changes && <div className="rule-changes">
        {basis.goal !== ticket.goal && <p>目标　{basis.goal} → {ticket.goal}</p>}
        {basis.scope !== ticket.scope && <p>范围　{basis.scope || '未指定'} → {ticket.scope || '未指定'}</p>}
        {JSON.stringify(basis.questions) !== JSON.stringify(ticket.questions) && <details>
          <summary>查看决定的变化</summary>
          {basis.questions.map((q, i) => <p key={i}>原决定　{q.prompt}　{q.answer}</p>)}
          {ticket.questions.map((q, i) => <p key={i}>现决定　{q.prompt}　{q.answer}</p>)}
        </details>}
        {changes.removed.map((text, i) => <p className="red" key={'d' + i}>移除　{text}</p>)}
        {changes.added.map((text, i) => <p className="green" key={'a' + i}>新增　{text}</p>)}
        {!!changes.retained.length && <p className="hint">保留原有 {changes.retained.length} 条标准</p>}
      </div>}
      <ImpactList items={impacts}/>
      {(changes || !!impacts.length) && <label className="check"><input type="checkbox" checked={ack}
        onChange={e => confirm(e.target.checked)}/>
        {changes && basis ? '我已核对变更' + (impacts.length ? '和关联规则' : '') + '，同意替代 ' +
          ticketKey(basis.source.number) + ' 的原规则' : '我已核对本次改动对关联规则的影响'}</label>}
    </div>
    <div className="action-end">
      {done ? <Btn kind="quiet" onClick={() => { draft.reset(); close(); }}>取消</Btn> : children}
      <Btn kind="primary" disabled={busy || !!ticket.job || disabled || invalid} icon="check" onClick={submit}>
        {done ? '确认更新规格' : '确认交付'}</Btn>
    </div>
  </>;
}

function Rule({ spec, book, differences }: { spec: PublishedSpec; book: SpecBook; differences?: string[] }) {
  const { go, copy } = useStudio();
  const history = book.history.filter(s => s.root === spec.root).reverse();
  const key = ticketKey(spec.source.number);
  const open = (item: PublishedSpec) => go('documents', item.source.id, 'docs');
  return <article className="rule">
    <div className="row spread">
      <h2>{spec.topic}</h2>
      <Btn small kind="link" end="next" onClick={() => go('documents', spec.source.id)}>查看来源 {key}</Btn>
    </div>
    <div className="hint">第 {spec.revision} 版 · 第 {spec.round} 轮 · {stamp(spec.at)} 确认交付
      {spec.mode === 'extend' && ' · 补充 ' + spec.basis} · <span className={differences && !differences.length ? 'green' : ''}>
        {comparisonLabel(differences)}</span></div>
    {spec.goal !== spec.topic && <p>{spec.goal}</p>}
    {spec.scope && <p>{spec.scope}</p>}
    <ul>{spec.checks.map((c, i) => <li key={i}>{c.text}</li>)}</ul>
    <div className="rule-tools">
      <details><summary>交付依据</summary>
        <div><p>交付提交 <code>{spec.target}</code></p>
          <p>{spec.baseline ? '核验文件' : '改动文件'}　{spec.files.join('、')}</p>
          {!!spec.inheritedFiles?.length && <p>沿用上次交付　{spec.inheritedFiles.join('、')}</p>}
          {!!differences?.length && <p>与原项目提交有差异　{differences.join('、')}</p>}
          {spec.questions.map((q, i) => <p key={i}><b>{q.prompt}</b>　{q.answer}</p>)}
          {spec.checks.map((c, i) => <p key={i}>标准 {i + 1} · {c.regression ? '回归通过' : proofLabels[c.via]} · 测试 {spec.round}/{c.run}</p>)}
          <Btn kind="link" small onClick={() => open(spec)}>查看原始文档</Btn>
        </div>
      </details>
      {history.length > 1 && <details><summary>版本记录 · {history.length}</summary>
        {history.map((item, i) => <div key={item.key}>
          <Btn kind="link" small onClick={() => open(item)}>{item.key} · {i ? '历史' : '当前'} · {item.source.title}</Btn>
          {item.reason && <p>{item.reason}</p>}
          {i > 0 && <ul>{item.checks.map((c, j) => <li key={j}>{c.text}</li>)}</ul>}
        </div>)}
      </details>}
      <Btn small kind="link" icon="copy" onClick={() => copy([spec.topic, spec.goal, spec.scope,
        ...spec.checks.map(c => '- ' + c.text), '来源 ' + spec.key + ' · 交付提交 ' + spec.target].filter(Boolean).join('\n'))}>复制规则</Btn>
    </div>
  </article>;
}

export function ProjectRules({ comparison, refresh }: { comparison?: ProjectComparison; refresh: () => void }) {
  const { value, error, retry } = useSpecs();
  const [text, set] = useState('');
  if (error) return <Callout tone="warn">{error} <Btn small onClick={retry}>重试</Btn></Callout>;
  if (!value) return <Loading/>;
  const current = currentSpecs(value);
  const observed = comparison?.edition === value.edition ? comparison : undefined;
  if (!current.length) return <div className="empty-rules">
    <h2>还没有确认的项目规格</h2><p>确认交付时，可以将验收标准加入这里。每条需求的工作记录可在「需求记录」查看。</p>
  </div>;
  const term = text.toLowerCase().trim();
  const files = ruleFiles(value);
  const matches = current.filter(s => [s.topic, s.goal, s.key, s.scope, s.source.title, ...files.get(s.root)!,
    ...s.questions.flatMap(q => [q.prompt, q.answer]), ...s.checks.map(c => c.text)].some(t => t.toLowerCase().includes(term)));
  return <div className="rules">
    <div className="rule-query">
      <label className="rule-search"><Icon name="search" size={16}/>
        <input type="search" aria-label="搜索当前规格" placeholder="搜索规则、需求编号或文件" value={text} onChange={e => set(e.target.value)}/>
      </label>
      <div className="row hint">
        <span>{observed?.commit ? <>只核对原项目提交 <code title={observed.commit}>{observed.commit.slice(0, 8)}</code></> :
          observed ? '无法读取原项目提交' : '未核对原项目提交'}</span>
        <Btn kind="link" small onClick={() => { refresh(); retry(); }}>重新核对</Btn>
      </div>
    </div>
    {!matches.length && <p className="empty-rules">没有匹配的规则</p>}
    {matches.map(s => <Rule key={s.key} spec={s} book={value} differences={observed?.differences[s.key]}/>)}
  </div>;
}
