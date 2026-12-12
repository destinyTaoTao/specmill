import { useEffect, useState } from 'react';
import { mutationReason, type ImpactPreview, type MutationResult } from '../shared/impact';
import { readJson } from './api';

type Props = {
  change: { id: string; version: number; baselineId: string | null };
  workspaces: { id: string; version: number }[];
};
type Report = Extract<ImpactPreview, { status: 'ready' }>;
const fileAction = { A: '新增', D: '删除', M: '修改', R: '重命名', T: '类型变化' };
const mutationLabels = { survived: '存活', inconclusive: '无法判断', killed: '已检出' };
const priority = { survived: 0, inconclusive: 1, killed: 2 };

function Mutations({ results }: { results?: MutationResult[] }) {
  if (!results?.length) return <p>未提供变异报告。当前结果只反映文件关联，无法判断测试能否发现错误值。</p>;
  const ordered = [...results].sort((a, b) => priority[a.status] - priority[b.status]);
  const survived = results.filter(item => item.status === 'survived').length;
  const uncertain = results.filter(item => item.status === 'inconclusive').length;
  return <>
    <h6>变异测试 · {results.length} 项</h6>
    <p>{results.length - survived - uncertain} 项已检出，{survived} 项改值后测试仍通过，{uncertain} 项无法判断。</p>
    {survived > 0 && <p className="review-hint">优先核对下方标黄的字段。用固定输入确定预期值，再补上对实际返回值的检查。</p>}
    <ul aria-label="变异结果">{ordered.map((item, i) =>
      <li key={i} className={item.status === 'survived' ? 'impact-survived' : undefined}>
        <details>
          <summary><strong>{mutationLabels[item.status]} · <code>{item.key} / {item.field}</code></strong> · {mutationReason(item.reason)}</summary>
          <p>用例 <code>{item.test}</code></p>
          <p>目标 <code>{item.target}</code> · 路径 <code>{item.path.join('.') || '根'}</code> · 命中 {item.hits} 次</p>
        </details>
      </li>)}</ul>
    <p>已检出仅说明这次改值触发了断言，仍需核对规格要求。</p>
  </>;
}

function Analysis({ impact, summary }: Report) {
  const { affected, rerunKeys, unmapped } = summary;
  return <>
    <p>仅比较两次提交 <code>{impact.base.slice(0, 12)}</code> → <code>{impact.commit.slice(0, 12)}</code>，不含未提交修改。</p>
    <h6>{impact.baselineId ? '冻结条件' : '已保存的草案'} · 建议复核 {affected.length} 项</h6>
    {impact.files.some(file => file.spec) && <p className="review-hint">规格文件有变化，请逐项复核全部条件。</p>}
    <p>建议重跑 · {rerunKeys.length ? <code>{rerunKeys.join('、')}</code> : '未匹配到测试，请人工核对。'}</p>
    {!!unmapped.length && <details><summary className="review-hint">未归属 {unmapped.length} 个文件，请确认相关条件和间接依赖。</summary>
      <code>{unmapped.join('、')}</code></details>}
    <Mutations results={impact.mutations} />
    {!!affected.length && <><h6>受影响的条件</h6>
      <ul aria-label="受影响的条件">{affected.map(row =>
        <li key={row.index}>
          <strong>条件 {row.index}</strong> · {row.text}
          <p>{row.keys.length ? <>重跑 <code>{row.keys.join('、')}</code></> : '需人工复核'} · <code>{row.paths.join('、')}</code></p>
        </li>)}</ul></>}
    <details><summary>文件变化（{impact.files.length}）与完整提交号</summary>
      <p>起点 <code>{impact.base}</code></p>
      <p>目标 <code>{impact.commit}</code></p>
      {impact.files.map(file => <p key={file.path}>{fileAction[file.status]} · <code>{file.previousPath && <>{file.previousPath} → </>}{file.path}</code>
        {file.spec && ' · 规格文件'}{file.keys.length > 0 && <> · <code>{file.keys.join('、')}</code></>}</p>)}
    </details>
    <p>文件关联可能遗漏间接影响。以上建议不修改规格、证据或验收决定。</p>
  </>;
}

function ImpactRead({ change, workspaces }: Props) {
  const [preview, setPreview] = useState<ImpactPreview | 'error' | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void fetch(`/api/v1/changes/${encodeURIComponent(change.id)}/impact`, { signal, cache: 'no-store' })
      .then(response => readJson<ImpactPreview>(response, '读取影响范围失败。'))
      .then(result => { if (!signal.aborted) setPreview(result); })
      .catch(() => { if (!signal.aborted) setPreview('error'); });
    return () => controller.abort();
  }, [change.id]);
  if (preview === null) return <p role="status">正在核对影响范围…</p>;
  if (preview === 'error') return <p role="alert">读取影响范围失败，请刷新重试。</p>;
  if (preview.status === 'ready') {
    const { impact } = preview;
    // 服务端按对应基线计算条件。这里不能用变更卡片中可能已修改的草案替换。
    if (impact.changeId === change.id && impact.version === change.version && impact.baselineId === change.baselineId &&
        workspaces.some(item => item.id === impact.workspaceId && item.version === impact.bindingVersion)) {
      return <Analysis {...preview} />;
    }
  }
  return <p>{preview.status === 'absent' ? '暂无影响分析。' : '影响分析已过期，请核对变更版本、工作区和提交。'}
    请在本地用写会话授权发布分析结果，再刷新此页。<br />
    <code>evidence impact --base &lt;完整提交号&gt; --change &lt;变更&gt; --workspace &lt;工作区&gt; --grant-file &lt;授权文件&gt;</code></p>;
}

export function ImpactPanel({ change, workspaces }: Props) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const source = JSON.stringify([change.id, change.version, change.baselineId, workspaces.map(item => [item.id, item.version]), attempt]);
  return <details className="impact-panel" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>影响范围</summary>
    {open && <div role="region" aria-label="影响分析">
      <button type="button" onClick={() => setAttempt(n => n + 1)}>刷新影响范围</button>
      <ImpactRead key={source} change={change} workspaces={workspaces} />
    </div>}
  </details>;
}
