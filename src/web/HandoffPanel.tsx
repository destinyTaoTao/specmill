import { useEffect, useRef, useState } from 'react';
import { ApiError, getJson, readJson } from './api';
import { FileComparison } from './ContinuationResult';
import type { LaneChange } from './ChangeSwimlanes';

type Workspace = { id: string; path: string; version: number };
type Snapshot = { id: string; createdAt: string; capturedVersion: number; phase: string; cycle: number };

export function HandoffPanel({ change, workspaces, refresh, refreshKey }: { change: LaneChange; workspaces: Workspace[]; refresh: () => Promise<void>; refreshKey: number }) {
  const [snapshots, setSnapshots] = useState<Snapshot[] | null>(null);
  const [rendered, setRendered] = useState<{ id: string; markdown: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [workspaceId, setWorkspaceId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [readError, setReadError] = useState(false);
  const binding = workspaces.find(workspace => workspace.id === workspaceId);
  const comparisonKey = [refreshKey, change.version, workspaceId, binding?.version].join(':');
  const createId = useRef(crypto.randomUUID());
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void getJson<{ snapshots: Snapshot[] }>(`/api/v1/changes/${change.id}/handoffs`, '读取交接快照失败。', signal)
      .then(result => { if (!signal.aborted) { setSnapshots(result.snapshots); setReadError(false); } })
      .catch(() => { if (!signal.aborted) setReadError(true); });
    return () => controller.abort();
  }, [refreshKey, change.id, change.flow.handoffCount, attempt]);
  async function create() {
    setBusy(true); setError(''); setNotice('');
    try {
      await readJson(await fetch(`/api/v1/changes/${change.id}/handoffs`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SpecMill-Request': '1' }, body: JSON.stringify({ requestId: createId.current }) }), '生成交接快照失败。');
      createId.current = crypto.randomUUID();
      try { await refresh(); } catch { setError('交接快照已保存，但进度刷新失败。请刷新进度，无需重复生成。'); return; }
      setNotice('交接文件已生成（快照已保存）；修改渲染出的文本不会回写工作台。');
    } catch (err) { setError(err instanceof ApiError ? err.message : '生成结果未知，可用原按钮重试。'); } finally { setBusy(false); }
  }
  async function renderSnapshot(id: string) {
    setBusy(true); setError('');
    try { setRendered({ id, markdown: (await getJson<{ markdown: string }>(`/api/v1/handoffs/${encodeURIComponent(id)}/render`, '渲染交接材料失败。')).markdown }); }
    catch (err) { setError(err instanceof ApiError ? err.message : '渲染失败，可重试。'); } finally { setBusy(false); }
  }
  return <section><h5>交接与续做</h5>
    {readError && <p role="alert">读取交接快照失败。{!!snapshots?.length && '以下为上次读取的快照。'}
      <button onClick={() => setAttempt(value => value + 1)}>重试读取交接快照</button>
    </p>}
    {error && <p role="alert">{error}</p>}<p role="status">{notice}</p>
    <button disabled={busy} onClick={() => { void create(); }}>生成固定交接</button>
    {snapshots?.length ? <ul>{snapshots.map(item => <li key={item.id}>快照 {item.id} · 捕获版本 {item.capturedVersion} · {item.createdAt} · <button disabled={busy} onClick={() => { void renderSnapshot(item.id); }}>读取固定交接</button></li>)}</ul>
      : !readError && <p>{snapshots === null ? '正在读取交接快照。' : '尚无交接快照。'}</p>}
    {rendered && <div><p>快照 {rendered.id} 的固定材料：</p><pre aria-label="固定交接材料" style={{ whiteSpace: 'pre-wrap' }}>{rendered.markdown}</pre></div>}
    <label>续做核对工作区<select value={workspaceId} disabled={busy} onChange={event => setWorkspaceId(event.target.value)}><option value="">请选择工作区</option>{workspaces.map(item => <option key={item.id} value={item.id}>{item.path}</option>)}</select></label>
    <FileComparison key={comparisonKey} change={change} binding={binding} disabled={busy} />
  </section>;
}
