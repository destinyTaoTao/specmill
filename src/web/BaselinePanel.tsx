import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, getJson, readJson } from './api';
import { SpecQualityHints } from './SpecQualityHints';
import { linkedTests } from '../shared/test-links';
import { FieldSuggestions } from './FieldSuggestions';

type Workspace = { id: string; path: string; version: number };
type Change = { id: string; version: number; baselineId: string | null; goal: string; scope: string; nonGoals: string; criteria: string[] };
type Criterion = { id: string; revisionId: string; text: string };
type Baseline = { id: string; createdAt: string; path: string; selection: string; sourceItemId: string; sourceRevisionId: string; sourceHead: string | null; sourceCommitted: boolean | null; goal: string; scope: string; nonGoals: string; criteria: Criterion[] };
type SpecRevision = { sourceItemId: string; sourceRevisionId: string; selection: string; path: string };
type Preview = { content: string; sha256: string; head: string | null; committed: boolean | null; bindingVersion: number };
type Impact = {
  version: number; baselineId: string; evidenceCount: number;
  criteria: { id: string; passes: number; failures: number; pending: number }[];
};

function suggestedLinks(previous: Criterion[], next: string[]) {
  const result: Record<number, string> = {};
  next.forEach((text, index) => {
    const matches = previous.filter(item => item.text === text);
    if (matches.length === 1 && next.indexOf(text) === next.lastIndexOf(text)) result[index] = matches[0].id;
  });
  return result;
}

function BaselineImpact({ current, change, impact, links, known }: {
  current: Baseline; change: Change; impact: Impact; links: Record<number, string>; known: Criterion[];
}) {
  const removed = current.criteria.filter(item => !Object.values(links).includes(item.id));
  const affected = (id: string, retiring = false) => {
    const row = impact.criteria.find(item => item.id === id);
    if (!row) return null;
    return <div className="impact-evidence">
      <span>{row.passes} 条通过记录</span>
      {row.pending > 0 && <strong>{row.pending} 条未处置失败</strong>}
      {row.failures > row.pending && <span>{row.failures - row.pending} 条历史失败</span>}
      {retiring ? <span>移除后仅保留历史</span> : row.failures > 0 && <span>采用后须重新核对失败</span>}
    </div>;
  };
  return <section className="baseline-impact" aria-label="基线变更影响">
    <h6>与当前基线比较</h6>
    {[['目标', current.goal, change.goal], ['范围', current.scope, change.scope], ['非目标', current.nonGoals, change.nonGoals]].map(([label, old, next]) =>
      old !== next && <p key={label}>{label}：{old || '无'} → {next || '无'}</p>)}
    <ul>
      {change.criteria.map((text, index) => {
        const prior = known.find(item => item.id === links[index]);
        const restored = prior && !current.criteria.some(item => item.id === prior.id);
        return <li key={index}>
          <strong>{!prior ? '新增' : restored ? '重新关联' : prior.text === text ? '保留' : '修改'}</strong>
          <div>{prior && prior.text !== text && <div className="prior-text">原条件：{prior.text}</div>}{text}
            {prior && affected(prior.id)}</div>
        </li>;
      })}
      {removed.map(item => <li key={item.id}><strong>移除</strong><div>{item.text}{affected(item.id, true)}</div></li>)}
    </ul>
    <p>统计本周期的记录。采用新基线后，通过记录须复核，原处置和豁免不再生效。移除条件不会删除历史。</p>
  </section>;
}

type Props = {
  projectId: string; change: Change; workspaces: Workspace[]; refresh: () => Promise<void>;
  canAdopt: boolean; draftLocked: boolean; onEditCriteria?: (criteria: string, version: number) => void;
};

function ExcerptSuggestions({ criteria, excerpt, line, setLine, scope, onApply }: {
  criteria: string[]; excerpt: string; line: string; setLine: (line: string) => void;
  scope: { changeId: string; version: number; workspaceId: string; head: string | null };
  onApply: (text: string) => void;
}) {
  const options = criteria.flatMap((text, index) => {
    const keys = linkedTests(text);
    return keys?.length === 1 ? [{ index, key: keys[0] }] : [];
  });
  if (!options.length) return null;
  const untagged = !excerpt.includes('[test:');
  const single = excerpt.trim().split(/\r?\n/).filter(text => text.trim()).length === 1;
  return <>
    {untagged && !single && <small>要从规格中建议字段，请把摘录缩小到一行，或在来源中用 [test:标识] 标明对应条件。</small>}
    {untagged && single && criteria.length > 1 && <label>摘录对应的验收条件
      <select value={line} onChange={event => setLine(event.target.value)}>
        <option value="">请选择，摘录不会自动分配给多条条件</option>
        {options.map(item => <option key={item.index} value={item.index}>条件 {item.index + 1} · {item.key}</option>)}
      </select>
    </label>}
    <FieldSuggestions scope={scope} criteria={criteria.join('\n')} excerpt={excerpt} excerptLine={line === '' ? undefined : Number(line)}
      disabled={false} onApply={onApply} />
  </>;
}

export function BaselinePanel({ projectId, change, workspaces, refresh, canAdopt, draftLocked, onEditCriteria }: Props) {
  const [history, setHistory] = useState<Baseline[]>([]);
  const [specRevisions, setSpecRevisions] = useState<SpecRevision[]>([]);
  const [shown, setShown] = useState('');
  const [sourceStatus, setSourceStatus] = useState<'checking' | 'unchanged' | 'changed' | 'unavailable'>('checking');
  const [workspaceId, setWorkspaceId] = useState('');
  const [path, setPath] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [selection, setSelection] = useState('');
  const [excerptLine, setExcerptLine] = useState('');
  const [links, setLinks] = useState<Record<number, string>>({});
  const [impact, setImpact] = useState<Impact | null>(null);
  const [impactChanged, setImpactChanged] = useState(false);
  const [sourceRevision, setSourceRevision] = useState('');
  const [previewVersion, setPreviewVersion] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [needsReload, setNeedsReload] = useState(false);
  const [error, setError] = useState('');
  const requestId = useRef(crypto.randomUUID());
  const current = history.find(item => item.id === change.baselineId);
  const knownCriteria = [...new Map([...history].reverse().flatMap(item => item.criteria).map(item => [item.id, item])).values()];
  const displayed = history.find(item => item.id === shown);
  const workspace = workspaces.find(item => item.id === workspaceId);
  const validSelection = !!selection.trim() && preview?.content.replace(/\r\n?/g, '\n').includes(selection.replace(/\r\n?/g, '\n'));
  const selected = Object.values(links).filter(Boolean);
  const duplicateLink = new Set(selected).size !== selected.length;
  const canConfirm = !busy && !needsReload && !draftLocked && previewVersion === change.version && validSelection &&
    !duplicateLink && !impactChanged && (!change.baselineId || (current && impact?.baselineId === change.baselineId));
  useEffect(() => {
    let active = true;
    void getJson<{ baselines: Baseline[] }>(`/api/v1/changes/${change.id}/baselines`, '读取规格基线失败。')
      .then(result => { if (active) { setHistory(result.baselines); setShown(result.baselines[0]?.id ?? ''); } })
      .catch(() => { if (active) setError('读取规格基线失败，请返回后重试。'); });
    return () => { active = false; };
  }, [change.id, change.baselineId]);
  useEffect(() => {
    let active = true;
    void getJson<{ revisions: SpecRevision[] }>(`/api/v1/projects/${projectId}/spec-items`, '读取规格条目失败。')
      .then(result => { if (active) setSpecRevisions(result.revisions); })
      .catch(() => { if (active) setError('读取规格条目失败，请返回后重试。'); });
    return () => { active = false; };
  }, [projectId, change.baselineId]);
  useEffect(() => {
    if (!shown) return;
    let active = true;
    setSourceStatus('checking');
    void getJson<{ status: 'unchanged' | 'changed' | 'unavailable' }>(`/api/v1/changes/${change.id}/baselines/${shown}/source-status`, '无法核对规格来源。')
      .then(result => { if (active) setSourceStatus(result.status); })
      .catch(() => { if (active) setSourceStatus('unavailable'); });
    return () => { active = false; };
  }, [change.id, shown]);
  function invalidatePreview() { setPreview(null); setImpact(null); setImpactChanged(false); setSelection(''); setExcerptLine(''); setLinks({}); setSourceRevision(''); setPreviewVersion(null); requestId.current = crypto.randomUUID(); }
  async function previewSource(event: FormEvent) {
    event.preventDefault(); setError(''); setBusy(true);
    try {
      if (!workspace) throw new ApiError('请选择规格所在的工作区。');
      const result = await readJson<Preview>(await fetch(`/api/v1/workspaces/${workspace.id}/spec-preview`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SpecMill-Request': '1' }, body: JSON.stringify({ expectedBindingVersion: workspace.version, path }) }), '预览规格失败。');
      if (change.baselineId && !current) throw new ApiError('当前基线尚未读取，请刷新后重试。');
      const summary = current ? await getJson<Impact>(`/api/v1/changes/${change.id}/baseline-impact`, '读取证据影响失败。') : null;
      if (summary && (summary.version !== change.version || summary.baselineId !== change.baselineId)) {
        throw new ApiError('变更已更新，请刷新进度后重新预览。');
      }
      setImpact(summary); setImpactChanged(false);
      if (previewVersion !== change.version) {
        setLinks(suggestedLinks(current?.criteria ?? [], change.criteria));
        setSourceRevision('');
      }
      setPreview(result); setSelection(previous => previous || result.content.replace(/\r\n?/g, '\n')); setExcerptLine('');
      setPreviewVersion(change.version); requestId.current = crypto.randomUUID();
    } catch (err) { setError(err instanceof ApiError ? err.message : '预览失败，请检查工作区。'); } finally { setBusy(false); }
  }
  async function adopt() {
    if (!workspace || !preview || !canConfirm || previewVersion === null) return;
    setError(''); setBusy(true);
    try {
      const normalized = preview.content.replace(/\r\n?/g, '\n');
      const chosen = selection.replace(/\r\n?/g, '\n');
      const start = normalized.indexOf(chosen);
      if (!chosen.trim() || start < 0) throw new ApiError('所选内容为空或不属于当前规格来源。');
      const selectedRevision = specRevisions.find(item => item.sourceRevisionId === sourceRevision);
      await readJson(await fetch(`/api/v1/changes/${change.id}/baselines`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SpecMill-Request': '1' },
        body: JSON.stringify({ requestId: requestId.current, expectedVersion: previewVersion, payload: { expectedEvidenceCount: impact?.evidenceCount, workspaceId: workspace.id, expectedBindingVersion: preview.bindingVersion, path, expectedSha256: preview.sha256, selectionRange: { start, end: start + chosen.length }, criterionLinks: change.criteria.map((_, index) => links[index] || null), previousSourceItemId: selectedRevision?.sourceItemId ?? null, previousSourceRevisionId: selectedRevision?.sourceRevisionId ?? null } }) }), '确认规格基线失败。');
      invalidatePreview();
      try { await refresh(); } catch { setNeedsReload(true); setError('基线已保存，但刷新失败；请返回后重新打开项目。'); }
    } catch (err) {
      if (err instanceof ApiError && err.code === 'EVIDENCE_CHANGED') setImpactChanged(true);
      setError(err instanceof ApiError ? err.message : '确认结果未知，可使用原内容重试。');
    } finally { setBusy(false); }
  }
  return <section><h5>规格基线</h5>{error && <p role="alert">{error}</p>}
    {!change.baselineId && !preview && <div role="region" aria-label="已保存草案">
      <h6>已保存草案 · 尚未冻结</h6>
      <dl className="saved-notes">
        <dt>目标</dt><dd>{change.goal || '尚未填写'}</dd>
        {change.scope && <><dt>范围</dt><dd>{change.scope}</dd></>}
        {change.nonGoals && <><dt>非目标</dt><dd>{change.nonGoals}</dd></>}
        <dt>验收条件</dt><dd>{change.criteria.length
          ? <ol>{change.criteria.map((text, index) => <li key={index}>{text}</li>)}</ol>
          : '尚未填写'}</dd>
      </dl>
    </div>}
    {history.length > 0 && <><label>查看历史基线<select value={shown} onChange={event => setShown(event.target.value)}>{history.map(item => <option key={item.id} value={item.id}>{item.createdAt} · {item.path}</option>)}</select></label>
      {displayed && <div><p>已确认基线：{displayed.path}；{displayed.sourceCommitted === true ? '来源与该提交一致' : displayed.sourceCommitted === false ? '来源尚未提交' : '来源提交状态未知'}</p>
        <p>{sourceStatus === 'checking' ? '正在核对来源。' : sourceStatus === 'changed' ? '来源已变化；当前冻结基线不变。' : sourceStatus === 'unchanged' ? '本次核对来源未变化。' : '无法核对来源；历史基线仍可查看。'}</p>
        <p>目标：{displayed.goal || '无'}；范围：{displayed.scope || '无'}；非目标：{displayed.nonGoals || '无'}</p><pre>{displayed.selection}</pre><ul>{displayed.criteria.map(item => <li key={item.id}>{item.text}</li>)}</ul></div>}</>}
    {canAdopt && <form onSubmit={previewSource}><label>规格工作区<select disabled={busy || needsReload} required value={workspaceId} onChange={event => { setWorkspaceId(event.target.value); invalidatePreview(); }}><option value="">请选择工作区</option>{workspaces.map(item => <option key={item.id} value={item.id}>{item.path}</option>)}</select></label>
      <label>Markdown 相对路径<input disabled={busy || needsReload} required value={path} onChange={event => { setPath(event.target.value); invalidatePreview(); }} /></label><button disabled={busy || needsReload}>预览规格</button></form>
    }
    {canAdopt && preview && <><p>{preview.committed === true ? '来源与当前提交一致' : preview.committed === false ? '来源尚未提交' : '来源提交状态未知'}</p><pre>{preview.content}</pre>
      <label>选定的规格摘录<textarea disabled={busy || needsReload} value={selection} onChange={event => { setSelection(event.target.value); setExcerptLine(''); requestId.current = crypto.randomUUID(); }} /></label>
      {!validSelection && <p role="alert">所选内容为空或不属于当前规格来源。</p>}
      {draftLocked && <p>请先保存草案，重新预览后再确认规格基线。</p>}
      {canConfirm && previewVersion !== null && workspace?.version === preview.bindingVersion && onEditCriteria && <ExcerptSuggestions
        criteria={change.criteria} excerpt={selection} line={excerptLine} setLine={setExcerptLine}
        scope={{ changeId: change.id, version: previewVersion, workspaceId, head: preview.head ?? null }}
        onApply={criteria => onEditCriteria(criteria, previewVersion)} />}
      <p>当前草案：目标 {change.goal || '无'}；范围 {change.scope || '无'}；非目标 {change.nonGoals || '无'}</p>
      <SpecQualityHints draft={change} />
      <label>规格条目关联<select disabled={busy || needsReload} value={sourceRevision} onChange={event => { setSourceRevision(event.target.value); requestId.current = crypto.randomUUID(); }}><option value="">作为新规格条目</option>{specRevisions.map(item => <option key={item.sourceRevisionId} value={item.sourceRevisionId}>{item.path} · {item.selection.slice(0, 80)}</option>)}</select></label>
      {current && <p>两版中内容一致且唯一的条件已预填关联。请核对修改、重复和新增的条件，可手动调整。</p>}
      {change.criteria.map((text, index) => <div key={index}><p>验收条件：{text}</p>{knownCriteria.length > 0 && <label>关联历史条件 {index + 1}<select disabled={busy || needsReload} value={links[index] ?? ''} onChange={event => { setLinks({ ...links, [index]: event.target.value }); requestId.current = crypto.randomUUID(); }}><option value="">作为新条件</option>{knownCriteria.map(item => <option key={item.id} value={item.id}>{item.text} · {item.id.slice(0, 8)}</option>)}</select></label>}</div>)}
      {duplicateLink && <p role="alert">同一历史条件只能关联一次，请调整重复选择。</p>}
      {current && impact && <BaselineImpact current={current} change={change} impact={impact} links={links} known={knownCriteria} />}
      {previewVersion !== change.version && <p role="alert">变更已更新，请重新预览并确认关联；已输入的摘录仍保留。</p>}
      <button disabled={!canConfirm} onClick={() => { void adopt(); }}>确认规格基线</button></>}
  </section>;
}
