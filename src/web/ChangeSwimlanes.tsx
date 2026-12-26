import { useLayoutEffect, useRef, useState } from 'react';
import type { ChangeFlow } from '../shared/change-flow';
import { Icon } from './Icons';
import { ResumePanel } from './ResumePanel';

export const phases = { Draft: '草案', Working: '开发中', Reviewing: '审阅中', Accepted: '已验收', Canceled: '已取消' };
type Phase = keyof typeof phases;
export type LaneChange = {
  id: string; revisionId: string; title: string; phase: Phase; cycle: number; version: number;
  baselineId: string | null; flow: ChangeFlow;
};
export const steps = [
  ['spec', '规格基线'], ['work', '开发续做'], ['tests', '测试证据'], ['review', '审阅验收'], ['handoff', '交接快照'],
] as const;
export type Step = typeof steps[number][0];
export type PhaseFilter = Phase | 'all';
type Open = (id: string, step?: Step) => void;

export function phaseLabel({ phase, flow }: LaneChange) {
  return phase === 'Accepted' && flow.acceptedWaivers > 0 ? '已验收，含 ' + flow.acceptedWaivers + ' 项豁免' : phases[phase];
}

function stations({ phase, baselineId, flow }: LaneChange) {
  const { writerActive, hasCheckpoint, executionCount, evidenceCount, handoffCount, criterionCount } = flow;
  const review = { Draft: '先冻结规格', Working: '提交建议', Reviewing: '待核对', Accepted: '已验收', Canceled: '已取消' };
  return {
    spec: flow.draftAhead ? { state: 'current', text: '草案已更新', note: '基线未变' }
      : { state: baselineId ? 'done' : phase === 'Draft' ? 'current' : '', text: baselineId ? '已冻结' : phase === 'Canceled' ? '未冻结' : '待冻结', note: criterionCount + ' 项条件' },
    work: { state: phase === 'Working' ? 'current' : writerActive || hasCheckpoint ? 'record' : '',
      text: writerActive ? '会话进行中' : '无活跃会话', note: hasCheckpoint ? '有保存点' : '无保存点' },
    tests: { state: executionCount || evidenceCount ? 'record' : '',
      text: executionCount + ' 次执行', note: evidenceCount + ' 条证据' },
    review: { state: phase === 'Accepted' ? 'done' : phase === 'Reviewing' ? 'current' : '', text: review[phase], note: '' },
    handoff: { state: handoffCount ? 'record' : '', text: handoffCount ? handoffCount + ' 份快照' : '生成交接', note: '' },
  };
}

type Workspace = { id: string; path: string; version: number };
function Lane({ change, active, open, expanded, toggle, workspaces, ready }: {
  change: LaneChange; active: boolean; open: Open; expanded: boolean; toggle: () => void;
  workspaces: Workspace[]; ready: boolean;
}) {
  const { id, title, cycle, version, phase, flow } = change;
  const items = stations(change);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (expanded) {
      panel.current?.focus({ preventScroll: true });
      trigger.current?.closest('tr')?.scrollIntoView({ block: 'start' });
    }
  }, [expanded]);
  return <>
    <tr aria-label={title} data-phase={phase} data-selected={active || expanded || undefined}>
      <th scope="row">
        <div className="lane-entry">
          <button id={'entry-' + id} className="lane-title" aria-describedby={'phase-' + id}
            aria-current={active || undefined} onClick={() => open(id)}>{title}</button>
          <span className="lane-info">
            <span id={'phase-' + id}><b>{phaseLabel(change)}</b> 周期 {cycle} · v{version}</span>
            {flow.hasCheckpoint && <button ref={trigger} className="resume-toggle" aria-expanded={expanded}
              aria-controls={expanded ? 'resume-' + id : undefined} onClick={toggle}>上次进度<Icon name="down" /></button>}
          </span>
        </div>
      </th>
      {steps.map(([step, label]) => {
        const { state, text, note } = items[step];
        const description = 'station-' + step + '-' + id;
        return <td key={step}>
          <button className="station" data-state={state} aria-label={label} aria-describedby={description}
            onClick={() => open(id, step)}>
            <span className="station-icon"><Icon name={state === 'done' ? 'check' : step} /></span>
            <span className="station-label">{label.slice(0, 2)}</span>
            <span id={description} className="station-value">{text}{note && <small>{note}</small>}</span>
          </button>
        </td>;
      })}
    </tr>
    {expanded && <tr className="resume-row">
      <td colSpan={steps.length + 1}>
        <div className="resume-panel" id={'resume-' + id} role="region" aria-label="最近保存点" ref={panel}
          tabIndex={-1} onKeyDown={event => {
            if (event.key === 'Escape') { toggle(); trigger.current?.focus(); }
          }}>
          {ready ? <ResumePanel key={version} change={change} workspaces={workspaces} go={step => open(id, step)} />
            : <p role="status">等待项目进度刷新，暂不显示上次核对的结果。</p>}
        </div>
      </td>
    </tr>}
  </>;
}

export function ChangeSwimlanes({ changes, filter, onFilter, activeId, open, refresh, workspaces }: {
  changes: LaneChange[]; workspaces: Workspace[]; filter: PhaseFilter; onFilter: (filter: PhaseFilter) => void;
  activeId?: string; open: Open; refresh: () => Promise<void>;
}) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const visible = changes.filter(change => filter === 'all' ? change.phase !== 'Canceled' : change.phase === filter);
  const canceled = changes.filter(change => change.phase === 'Canceled');
  async function reload() {
    setLoading(true); setFailed(false);
    try { await refresh(); } catch { setFailed(true); } finally { setLoading(false); }
  }
  function table(rows: LaneChange[]) {
    return <table className="lanes" aria-label="开发流程泳道">
      <thead><tr><th scope="col">变更与状态</th>{steps.map(([step, label]) => <th key={step} scope="col">{label}</th>)}</tr></thead>
      <tbody>{rows.map(change => <Lane key={change.id} change={change} workspaces={workspaces} active={change.id === activeId}
        expanded={expandedId === change.id && change.flow.hasCheckpoint} ready={!loading && !failed}
        toggle={() => setExpandedId(current => current === change.id ? null : change.id)}
        open={(id, step) => { setExpandedId(null); open(id, step); }} />)}</tbody>
    </table>;
  }
  const filters: PhaseFilter[] = ['all', 'Draft', 'Working', 'Reviewing', 'Accepted', 'Canceled'];
  return <section className="change-board" aria-label="全部变更">
    <div className="lane-tools">
      <h3>开发流程</h3>
      <div role="group" aria-label="按状态筛选" className="phase-filter">
        {filters.map(phase => <button key={phase} data-phase={phase} aria-pressed={filter === phase} onClick={() => { setExpandedId(null); onFilter(phase); }}>
          {phase === 'all' ? '全部' : phases[phase]} <span>{phase === 'all' ? changes.length : changes.filter(change => change.phase === phase).length}</span>
        </button>)}
      </div>
      <button className="back-link" disabled={loading} onClick={reload}><Icon name="refresh" />{loading ? '刷新中' : '刷新进度'}</button>
    </div>
    {failed && <p role="alert">部分进度可能未更新，请重试。</p>}
    {visible.length ? table(visible) : <p className="empty-state">{!changes.length ? '尚无变更。'
      : filter === 'all' ? '所有变更均已取消。' : '没有处于“' + phases[filter] + '”状态的变更。'}</p>}
    {filter === 'all' && canceled.length > 0 && <details className="canceled-changes">
      <summary>已取消（{canceled.length}）</summary>{table(canceled)}
    </details>}
    {changes.length > 0 && <p className="lane-note">执行、证据和快照按全部周期累计。验收以用户确认为准，交接可随时生成。</p>}
  </section>;
}
