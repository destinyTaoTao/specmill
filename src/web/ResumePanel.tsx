import { useEffect, useState } from 'react';
import { getJson } from './api';
import type { LaneChange, Step } from './ChangeSwimlanes';
import type { Checkpoint } from './CheckpointPanel';
import { FileComparison } from './ContinuationResult';
import { Icon } from './Icons';

type Saved = Checkpoint & { observationWorkspaceId: string };
type Workspace = { id: string; version: number; path: string };
type Latest = { changeVersion: number; checkpoints: Saved[] };
const timestamp = (value: string) => new Date(value).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'medium', hour12: false });

function SavedWork({ point, change, workspaces, go }: {
  point: Saved; change: LaneChange; workspaces: Workspace[]; go: (step: Step) => void;
}) {
  const workspace = workspaces.find(item => item.id === point.observationWorkspaceId);
  const original = workspace?.version === point.observationBindingVersion && workspace.path === point.observationPath;
  const oldCycle = point.cycle !== change.cycle;
  const oldSpec = point.baselineId !== change.baselineId || (!point.baselineId && point.draftRevisionId !== change.revisionId);
  const editable = change.phase === 'Working' || change.phase === 'Draft';
  const checkSpec = oldCycle || oldSpec;
  return <>
    <div className="resume-meta">
      <strong>最近保存点</strong>
      <time dateTime={point.createdAt}>{timestamp(point.createdAt)}</time>
      <span>{point.actor === 'user' ? '用户' : '工具'} · 周期 {point.cycle} · v{point.recordVersion}</span>
    </div>
    {checkSpec && <p className="resume-warning">
      {oldCycle && (point.cycle === change.cycle - 1 ? '记录来自上一周期。' : '记录来自其他周期。')}
      {oldSpec && '规格依据已变化。'}请先核对本轮规格。
    </p>}
    <div className="resume-layout">
      <div>
        <h4>下一步</h4>
        <p className="saved-next">{point.nextSteps}</p>
        <dl className="saved-notes">
          <dt>已完成</dt><dd>{point.done}</dd>
          <dt>未验证</dt><dd>{point.unverified}</dd>
          <dt>已知失败</dt><dd>{point.failures}</dd>
          <dt>阻塞项</dt><dd>{point.blockers}</dd>
        </dl>
      </div>
      <div>
        <h4>保存点引用的工作区观察</h4>
        <time dateTime={point.observationCreatedAt}>{timestamp(point.observationCreatedAt)}</time>
        <p><code>{point.observationPath}</code> · 绑定 v{point.observationBindingVersion}</p>
        {!point.observationStable && <p className="resume-warning">观察时文件仍在变化，记录可能不完整。</p>}
        {point.observationLimitations.length > 0 && <details>
          <summary>观察限制（{point.observationLimitations.length}）</summary>
          <ul>{point.observationLimitations.map((note, index) => <li key={index}>{note}</li>)}</ul>
        </details>}
        {original ? <div className="file-check"><FileComparison checkpoint={point} binding={workspace} change={change} /></div> : <p className="resume-warning">
          原工作区未绑定或绑定已变更。<a href="#project-workspaces">核对工作区</a>
        </p>}
      </div>
    </div>
    <div className="resume-actions">
      {(checkSpec || change.phase === 'Draft') && <button className={checkSpec ? 'primary-action' : undefined} onClick={() => go('spec')}>核对规格</button>}
      {editable && <button className={checkSpec ? undefined : 'primary-action'} onClick={() => go('work')}>进入开发<Icon name="arrow" /></button>}
      {editable && <button onClick={() => go('tests')}>查看测试证据</button>}
      {(change.phase === 'Reviewing' || change.phase === 'Accepted') && <button className={checkSpec ? undefined : 'primary-action'} onClick={() => go('review')}>查看验收<Icon name="arrow" /></button>}
      <button onClick={() => go('handoff')}>查看交接</button>
    </div>
  </>;
}

export function ResumePanel({ change, workspaces, go }: {
  change: LaneChange; workspaces: Workspace[]; go: (step: Step) => void;
}) {
  const [data, setData] = useState<Latest | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void getJson<Latest>('/api/v1/changes/' + change.id + '/checkpoints?latest=1', '读取保存点失败。', signal)
      .then(result => { if (!signal.aborted) setData(result); })
      .catch(() => { if (!signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [change.id, attempt]);
  if (failed) return <div role="alert">读取保存点失败。<button onClick={() => { setFailed(false); setAttempt(value => value + 1); }}>重试读取</button></div>;
  if (!data) return <p role="status">正在读取最近保存点…</p>;
  const point = data.checkpoints[0];
  if (data.changeVersion !== change.version || !point) return <p role="alert">变更进度已更新，请点“刷新进度”重新核对。</p>;
  return <SavedWork point={point} change={change} workspaces={workspaces} go={go} />;
}
