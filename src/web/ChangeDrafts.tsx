import { memo, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, getJson, readJson } from './api';
import { BaselinePanel } from './BaselinePanel';
import { ChangeSwimlanes, phaseLabel, steps, type LaneChange, type PhaseFilter, type Step } from './ChangeSwimlanes';
import { EvidencePanel } from './EvidencePanel';
import { FieldSuggestions } from './FieldSuggestions';
import { HandoffPanel } from './HandoffPanel';
import { Icon } from './Icons';
import { ImpactPanel } from './ImpactPanel';
import { ReviewPanel } from './ReviewPanel';
import { SpecQualityHints } from './SpecQualityHints';
import { WriterSessionPanel } from './WriterSessionPanel';

type DraftFields = { title: string; goal: string; scope: string; nonGoals: string; criteria: string };
type Change = LaneChange & { goal: string; scope: string; nonGoals: string; criteria: string[] };
type Workspace = { id: string; path: string; version: number };
type Transition = { id: string; from: string; to: string; cycle: number; reason: string; createdAt: string };
const emptyDraft = (): DraftFields => ({ title: '', goal: '', scope: '', nonGoals: '', criteria: '' });
const payload = (draft: DraftFields) => ({ ...draft, criteria: draft.criteria.split(/\r?\n/).filter(line => line.trim() !== '') });
const fromChange = (change: Change): DraftFields => ({ title: change.title, goal: change.goal, scope: change.scope, nonGoals: change.nonGoals, criteria: change.criteria.join('\n') });

function Fields({ value, onChange, disabled, coverage }: {
  value: DraftFields; onChange: (value: DraftFields) => void; disabled: boolean;
  coverage?: { changeId: string; version: number } | null;
}) {
  return <>
    <label>变更标题<input disabled={disabled} required maxLength={200} value={value.title} onChange={event => onChange({ ...value, title: event.target.value })} /></label>
    <label>目标<textarea disabled={disabled} value={value.goal} onChange={event => onChange({ ...value, goal: event.target.value })} /></label>
    <label>范围<textarea disabled={disabled} value={value.scope} onChange={event => onChange({ ...value, scope: event.target.value })} /></label>
    <label>非目标<textarea disabled={disabled} value={value.nonGoals} onChange={event => onChange({ ...value, nonGoals: event.target.value })} /></label>
    <label>验收条件（每行一项）<textarea name="criteria" disabled={disabled} value={value.criteria} onChange={event => onChange({ ...value, criteria: event.target.value })} /></label>
    <small>可选关联测试。在条件开头写 <code>[test:sort]</code>，用例标题以 <code>[sort]</code> 开头并空一格。此类条件通过 <code>evidence collect</code> 采集测试报告。关联单个测试时可指定要核对的字段，如 <code>[test:excerpt] [assert:role,occurred_at]</code>。</small>
    {coverage === null ? <p>草案版本已变化，已停止字段比对。请保留未保存的修改后重新打开变更。</p>
      : <FieldSuggestions criteria={value.criteria} scope={coverage} disabled={disabled} onApply={criteria => onChange({ ...value, criteria })} />}
    <SpecQualityHints draft={payload(value)} />
  </>;
}

type Navigation = { id: string; step?: Step };
const DraftCard = memo(function DraftCard({ projectId, change, workspaces, refresh, refreshKey, navigation, go, onBack }: {
  active: boolean; projectId: string; change: Change; workspaces: Workspace[]; refresh: () => Promise<void>;
  refreshKey: number; navigation: Navigation | null; go: (step: Step) => void; onBack: () => void;
}) {
  const [draft, setDraft] = useState(() => fromChange(change));
  const [editing, setEditing] = useState(false);
  const editor = useRef<HTMLFormElement>(null);
  const focusCriteria = useRef(false);
  const [editVersion, setEditVersion] = useState(change.version);
  const [editConflict, setEditConflict] = useState(false);
  const [pendingAction, setPendingAction] = useState<{ action: 'cancel' | 'reopen'; version: number; reason: string } | null>(null);
  const [showBaseline, setShowBaseline] = useState(false);
  const [confirmed, setConfirmed] = useState<{ version: number; baselineId: string | null } | null>(null);
  const confirmBaseline = confirmed?.version === change.version && confirmed.baselineId === change.baselineId;
  const [busy, setBusy] = useState(false);
  const [needsReload, setNeedsReload] = useState(false);
  const [error, setError] = useState('');
  const [transitions, setTransitions] = useState<Transition[]>([]);
  const editId = useRef(crypto.randomUUID());
  const transitionId = useRef(crypto.randomUUID());
  const editable = change.phase === 'Draft' || change.phase === 'Working';
  function editSuggestedCriteria(criteria: string, version: number) {
    if (!editable || editing || busy || needsReload || version !== change.version) return;
    setDraft({ ...fromChange(change), criteria });
    setEditVersion(version);
    setEditConflict(false);
    editId.current = crypto.randomUUID();
    focusCriteria.current = true;
    setEditing(true);
  }
  useEffect(() => {
    if (editing && focusCriteria.current) {
      focusCriteria.current = false;
      editor.current?.querySelector<HTMLTextAreaElement>('textarea[name="criteria"]')?.focus();
    }
  }, [editing]);
  useEffect(() => {
    let active = true;
    void getJson<{ transitions: Transition[] }>(`/api/v1/changes/${change.id}/transitions`, '读取状态历史失败。')
      .then(result => { if (active) setTransitions(result.transitions); })
      .catch(() => { if (active) setError('读取状态历史失败，请返回后重试。'); });
    return () => { active = false; };
  }, [change.id, change.version]);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editable) return;
    setBusy(true); setError('');
    try {
      await readJson(await fetch(`/api/v1/changes/${change.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-SpecMill-Request': '1' },
        body: JSON.stringify({ requestId: editId.current, expectedVersion: editVersion, payload: payload(draft) }) }), '保存草案失败。');
      editId.current = crypto.randomUUID(); setEditing(false);
      try { await refresh(); } catch { setNeedsReload(true); setError('草案已保存，但刷新失败；请返回后重新打开项目。'); }
    } catch (err) {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') setEditConflict(true);
      setError(err instanceof ApiError ? err.message : '保存结果未知，可用原内容重试。');
    } finally { setBusy(false); }
  }
  function beginAction(action: 'cancel' | 'reopen') {
    transitionId.current = crypto.randomUUID();
    setPendingAction({ action, version: change.version, reason: '' });
  }
  async function transition(action: 'cancel' | 'reopen') {
    if (pendingAction && pendingAction.version !== change.version) return;
    if (action === 'reopen' && change.baselineId && !confirmBaseline) return;
    const reason = pendingAction?.reason;
    const command = action === 'cancel' ? { reason } : {
      ...(change.baselineId && { baselineId: change.baselineId }),
      ...(change.phase === 'Accepted' && { reason }),
    };
    setBusy(true); setError('');
    try {
      await readJson(await fetch(`/api/v1/changes/${change.id}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SpecMill-Request': '1' },
        body: JSON.stringify({ requestId: transitionId.current, expectedVersion: change.version, payload: command }) }), '操作失败。');
      transitionId.current = crypto.randomUUID(); setPendingAction(null); setConfirmed(null);
      try { await refresh(); } catch { setNeedsReload(true); setError('操作已保存，但刷新失败；请返回后重新打开项目。'); }
    } catch (err) { setError(err instanceof ApiError ? err.message : '操作结果未知，可用原内容重试。'); } finally { setBusy(false); }
  }
  useLayoutEffect(() => {
    if (!navigation) return;
    const { id, step } = navigation;
    if (step === 'spec') setShowBaseline(true);
    const target = document.getElementById(step ? `flow-${step}-${id}` : `change-${id}`);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'start' });
  }, [navigation]);

  const baselineCheck = change.baselineId && <label>
      <input type="checkbox" disabled={busy || needsReload} checked={confirmBaseline} onChange={event => {
        setConfirmed(event.target.checked ? { version: change.version, baselineId: change.baselineId } : null);
        transitionId.current = crypto.randomUUID();
      }} />确认继续采用已有规格基线
    </label>;
  const reviewing = change.phase === 'Reviewing';
  return <section id={`change-${change.id}`} tabIndex={-1} className={`surface change-detail${reviewing ? ' reviewing-change' : ''}`}>
    <div className="detail-context">
      <div className="detail-heading">
        <h4 title={change.title}>{change.title}</h4>
        <p>{phaseLabel(change)}{change.phase !== 'Canceled' && ` · 周期 ${change.cycle}`} · 版本 {change.version}</p>
        <button className="back-link" onClick={onBack}><Icon name="board" />返回看板</button>
      </div>
      <nav className="detail-steps" aria-label="变更流程">
        {steps.map(([step, label]) => <button key={step} onClick={() => go(step)} aria-label={'前往' + label}>
          <Icon name={step} />{label.slice(0, 2)}
        </button>)}
      </nav>
    </div>
    {error && <p role="alert">{error}</p>}
    {(reviewing || change.phase === 'Accepted') && <div className="flow-panel" id={'flow-review-' + change.id} tabIndex={-1}>
      <ReviewPanel key="review" change={change} refresh={refresh} refreshKey={refreshKey} />
    </div>}
    {change.flow.draftAhead && <p>草案已更新。保存点和验收仍采用已冻结的规格。</p>}
    <p className="change-goal">{change.flow.draftAhead && '草案目标 · '}{change.goal || '尚未填写目标'}</p>
    {transitions.length > 0 && <details><summary>状态历史</summary><ul>{transitions.map(item => <li key={item.id}>{item.createdAt} · 周期 {item.cycle} · {item.from} → {item.to}{item.reason ? ` · 原因：${item.reason}` : ''}</li>)}</ul></details>}
    {editable && !editing && <button disabled={busy || needsReload} onClick={() => { setDraft(fromChange(change)); setEditVersion(change.version); setEditConflict(false); setEditing(true); }}>编辑 {change.title}</button>}
    {editing && <form ref={editor} aria-label="编辑变更" onSubmit={save}>
      <Fields value={draft} disabled={busy || needsReload}
        coverage={editConflict || editVersion !== change.version ? null : { changeId: change.id, version: editVersion }}
        onChange={value => { setDraft(value); editId.current = crypto.randomUUID(); }} />
      {!editable && <p>变更状态已更新。请先复制未保存的内容，当前阶段不能保存草案。</p>}
      <button disabled={!editable || busy || needsReload}>保存草案</button>
      <button type="button" disabled={busy} onClick={() => { setEditing(false); setError(''); }}>放弃本次编辑</button>
    </form>}
    {!pendingAction && (editable || reviewing) && <button disabled={busy || needsReload} onClick={() => beginAction('cancel')}>取消变更 {change.title}</button>}
    {!pendingAction && change.phase === 'Accepted' && <button disabled={busy || needsReload} onClick={() => beginAction('reopen')}>重新打开 {change.title}</button>}
    {pendingAction && <form aria-label={pendingAction.action === 'cancel' ? '取消变更' : '重新打开变更'}
      onSubmit={event => { event.preventDefault(); void transition(pendingAction.action); }}>
      <label>{pendingAction.action === 'cancel' ? '取消原因' : '重新打开原因'}
        <input disabled={busy || needsReload} required value={pendingAction.reason} onChange={event => {
          setPendingAction({ ...pendingAction, reason: event.target.value }); transitionId.current = crypto.randomUUID();
        }} />
      </label>
      {pendingAction.version !== change.version && <p>变更版本已更新，请保留原因并重新核对。</p>}
      {pendingAction.action === 'reopen' && baselineCheck}
      <button disabled={busy || needsReload || pendingAction.version !== change.version || (pendingAction.action === 'reopen' && !!change.baselineId && !confirmBaseline)}>{pendingAction.action === 'cancel' ? '确认取消' : '确认重新打开'}</button>
      <button type="button" disabled={busy} onClick={() => { setPendingAction(null); setConfirmed(null); transitionId.current = crypto.randomUUID(); }}>放弃本次操作</button>
    </form>}
    {!pendingAction && change.phase === 'Canceled' && baselineCheck}
    {!pendingAction && change.phase === 'Canceled' && <button disabled={busy || needsReload || (!!change.baselineId && !confirmBaseline)} onClick={() => { void transition('reopen'); }}>重新打开 {change.title}</button>}
    <div className="flow-panel" id={'flow-spec-' + change.id} tabIndex={-1}>
      <button aria-expanded={showBaseline} disabled={busy || needsReload} onClick={() => setShowBaseline(value => !value)}>规格 {change.title}</button>
      {showBaseline && <BaselinePanel projectId={projectId} change={change} workspaces={workspaces} refresh={refresh}
        canAdopt={editable} draftLocked={editing || busy || needsReload}
        onEditCriteria={editable ? editSuggestedCriteria : undefined} />}
    </div>
    <div className="flow-panel" id={'flow-work-' + change.id} tabIndex={-1}>
      <WriterSessionPanel change={change} workspaces={workspaces} refresh={refresh} />
    </div>
    <div className="flow-panel" id={'flow-tests-' + change.id} tabIndex={-1}>
      {(editable || reviewing) && <ImpactPanel change={change} workspaces={workspaces} refreshKey={refreshKey} />}
      <div id={`evidence-${change.id}`} tabIndex={-1}><EvidencePanel projectId={projectId} change={change} refresh={refresh} refreshKey={refreshKey} /></div>
    </div>
    {reviewing && <a href={`#change-${change.id}`}>返回验收下一步</a>}
    {change.phase === 'Working' && change.baselineId && <ReviewPanel change={change} refresh={refresh} refreshKey={refreshKey} />}
    {(change.phase === 'Draft' || change.phase === 'Canceled') && <div className="flow-panel" id={'flow-review-' + change.id} tabIndex={-1}>
      {change.phase === 'Draft' && <p>冻结规格后才能提交验收建议。<button onClick={() => go('spec')}>查看规格基线</button></p>}
      {change.phase === 'Canceled' && <p>变更已取消。重新打开后可以继续。</p>}
    </div>}
    <div className="flow-panel" id={'flow-handoff-' + change.id} tabIndex={-1}>
      <HandoffPanel change={change} workspaces={workspaces} refresh={refresh} refreshKey={refreshKey} />
      <a href="#project-export">导出整个项目的恢复包</a>
    </div>
  </section>;
// A hidden editor keeps its local input and receives the latest data when it is shown again.
}, (_previous, next) => !next.active);

// Draft keystrokes should not re-render the project table or any retained editors.
function CreateChange({ projectId, onCreated }: { projectId: string; onCreated: (id: string) => Promise<void> }) {
  const [draft, setDraft] = useState(emptyDraft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const requestId = useRef(crypto.randomUUID());
  async function create(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      const created = await readJson<{ resourceId: string }>(await fetch(`/api/v1/projects/${projectId}/changes`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SpecMill-Request': '1' },
        body: JSON.stringify({ requestId: requestId.current, expectedVersion: null, payload: payload(draft) }) }), '创建变更失败。');
      requestId.current = crypto.randomUUID(); setDraft(emptyDraft());
      try { await onCreated(created.resourceId); } catch { setError('变更已保存，但刷新失败；请返回后重新打开项目。'); }
    } catch (err) { setError(err instanceof ApiError ? err.message : '创建结果未知，可用原内容重试。'); } finally { setBusy(false); }
  }
  return <section className="surface" id="new-change" tabIndex={-1}><h3>新建变更</h3>
      {error && <p role="alert">{error}</p>}
      <form aria-label="新建变更" onSubmit={create}>
        <Fields value={draft} disabled={busy} onChange={value => { setDraft(value); requestId.current = crypto.randomUUID(); }} />
        <button disabled={busy}>创建变更</button>
      </form>
    </section>;
}

export function ChangeDrafts({ projectId, workspaces, onChanged, children }: { projectId: string; workspaces: Workspace[]; onChanged: () => Promise<void>; children: ReactNode }) {
  // Keep opened editors mounted so choosing a different card never discards a draft.
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  // CLI writes such as new target candidates need not change the draft version.
  const [refreshKey, setRefreshKey] = useState(0);
  const [filter, setFilter] = useState<PhaseFilter>('all');
  const [navigation, setNavigation] = useState<Navigation | null>(null);
  const [returnTo, setReturnTo] = useState<string | null>(null);
  function select(id: string, step?: Step) {
    setNavigation({ id, step });
    setOpened(previous => previous.has(id) ? previous : new Set(previous).add(id));
  }
  useLayoutEffect(() => {
    if (!returnTo) return;
    const entry = document.getElementById('entry-' + returnTo);
    const group = entry?.closest('details');
    if (group) group.open = true;
    entry?.focus({ preventScroll: true });
    entry?.scrollIntoView({ block: 'center' });
    setReturnTo(null);
  }, [returnTo]);
  const [changes, setChanges] = useState<Change[] | null>(null);
  const [error, setError] = useState('');
  const refreshSequence = useRef(0);
  const manualEpoch = useRef(0);
  async function refresh(source: 'initial' | 'manual' | 'mutation' = 'mutation') {
    // A newer mutation read may overtake a manual refresh. It must carry the refresh forward.
    if (source === 'manual') manualEpoch.current++;
    const sequence = ++refreshSequence.current;
    try {
      const result = await getJson<{ changes: Change[] }>(`/api/v1/projects/${projectId}/changes`, '读取变更失败。');
      if (sequence !== refreshSequence.current) return;
      setChanges(result.changes);
      setRefreshKey(manualEpoch.current);
      if (result.changes.length === 1) {
        const only = result.changes[0];
        setOpened(previous => previous.size ? previous : new Set([only.id]));
      }
      if (source !== 'initial') await onChanged();
    } catch (error) {
      if (sequence === refreshSequence.current) throw error;
    }
  }
  useEffect(() => {
    let active = true;
    void refresh('initial').catch(() => { if (active) setError('读取变更失败，请返回后重试。'); });
    return () => { active = false; refreshSequence.current++; };
  }, [projectId]);
  const activeId = navigation?.id ?? opened.values().next().value;
  const singleReview = changes?.length === 1 && changes[0].phase === 'Reviewing';
  return <div id="project-changes" className={singleReview ? 'single-review' : undefined}>
    {error && <p role="alert">{error}</p>}
    {changes === null ? (!error && <p role="status">正在读取变更。</p>)
      : <ChangeSwimlanes changes={changes} workspaces={workspaces} filter={singleReview ? 'all' : filter} onFilter={setFilter} activeId={activeId} open={select} refresh={() => refresh('manual')} />}
    {!singleReview && children}
    {changes?.filter(change => opened.has(change.id)).map(change =>
      <div key={change.id} hidden={activeId !== change.id}>
        <DraftCard active={activeId === change.id} projectId={projectId} change={change} workspaces={workspaces} refresh={refresh}
          refreshKey={refreshKey} navigation={navigation?.id === change.id ? navigation : null} go={step => select(change.id, step)}
          onBack={() => {
            if (filter !== change.phase) setFilter('all');
            setReturnTo(change.id);
          }} />
      </div>)}
    {singleReview && children}
    <CreateChange projectId={projectId} onCreated={async id => { await refresh(); setFilter('all'); select(id); }} />
  </div>;
}
