import { useEffect, useRef, useState } from 'react';
import { ApiError, getJson } from './api';
import type { LaneChange } from './ChangeSwimlanes';
import { Icon } from './Icons';

type FileState = { path: string; status: string };
type Diff = { headChanged: boolean; trackedDiffChanged: boolean | null; added: FileState[]; removed: FileState[]; changed: FileState[] };
type ComparedWorkspace = { workspaceId: string; path: string; bindingVersion: number; head: string | null };
type Continuation = {
  savedObservation: ComparedWorkspace & { id: string };
  fresh: ComparedWorkspace & { stable: boolean };
  diff: Diff; notice: string;
};

// The lane pins the displayed checkpoint. The handoff can compare the latest observation
// with another workspace. Both reads must still refer to the visible change and binding.
export function FileComparison({ change, binding, checkpoint, disabled }: {
  change: LaneChange; binding?: { id: string; version: number };
  checkpoint?: { id: string; observationId: string }; disabled?: boolean;
}) {
  const pending = useRef<AbortController | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Continuation | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  async function compare() {
    if (!binding || reading) return;
    const controller = new AbortController();
    pending.current = controller;
    setReading(true); setError(''); setResult(null);
    const query = new URLSearchParams({ changeVersion: String(change.version), bindingVersion: String(binding.version) });
    if (checkpoint) query.set('checkpointId', checkpoint.id);
    else query.set('latest', '1');
    try {
      const url = `/api/v1/changes/${change.id}/continuation/${encodeURIComponent(binding.id)}?${query}`;
      const data = await getJson<Continuation>(url, '核对文件失败，请重试。', controller.signal);
      if (controller.signal.aborted) return;
      if ((checkpoint && data.savedObservation.id !== checkpoint.observationId) ||
          data.fresh.workspaceId !== binding.id || data.fresh.bindingVersion !== binding.version) {
        setError('保存点或工作区已变更，请刷新进度。');
      } else setResult(data);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof ApiError ? err.message : '无法核对文件，请重试。');
    } finally {
      if (!controller.signal.aborted) setReading(false);
    }
  }
  const label = checkpoint ? '核对当前文件' : change.flow.hasCheckpoint ? '对比最近保存点与当前文件' : '对比最近观察与当前文件';
  return <>
    <button disabled={disabled || !binding || reading} onClick={compare}>
      {checkpoint && <Icon name="compare" />}{reading ? '正在核对…' : label}
    </button>
    {error && <p role="alert">{error}</p>}
    {result && <ContinuationResult continuation={result} compact={!!checkpoint} />}
  </>;
}

function ContinuationResult({ continuation, compact = false }: { continuation: Continuation; compact?: boolean }) {
  const { diff, savedObservation, fresh, notice } = continuation;
  const files = [
    ...diff.added.map(item => `新增 ${item.status} ${item.path}`),
    ...diff.removed.map(item => `移除 ${item.status} ${item.path}`),
    ...diff.changed.map(item => `变化 ${item.status} ${item.path}`),
  ];
  const basis = <>
    <p>原观察：{savedObservation.path} · 绑定版本 {savedObservation.bindingVersion} · HEAD {savedObservation.head ?? '尚无提交'}</p>
    <p>本次核对：{fresh.path} · 绑定版本 {fresh.bindingVersion} · HEAD {fresh.head ?? '尚无提交'}{fresh.stable ? '' : ' · 本次观察不稳定'}</p>
  </>;
  const list = (items: string[]) => <ul>{items.map(item => <li key={item}>{item}</li>)}</ul>;
  return <div>
    <p role="status">{notice}</p>
    {diff.headChanged && <p>HEAD 已变化</p>}
    {diff.trackedDiffChanged && <p>已跟踪文件的改动与原观察不同。</p>}
    {!compact && basis}
    {files.length > 0 && list(compact ? files.slice(0, 3) : files)}
    {compact && <details>
      <summary>核对详情{files.length > 3 && `（另有 ${files.length - 3} 条变化）`}</summary>
      {basis}
      {files.length > 3 && list(files.slice(3))}
    </details>}
  </div>;
}
