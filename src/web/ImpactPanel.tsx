import { useLayoutEffect, useRef, useState } from 'react';
import { functionImpactLabel, mutationReason, type ImpactPreview, type MutationResult } from '../shared/impact';
import { coverageLabels, planDocument, type ReviewField } from '../shared/impact-review';
import { getJson } from './api';
import { TestAdvice } from './TestAdvice';

type Props = {
  change: { id: string; version: number; baselineId: string | null };
  workspaces: { id: string; version: number }[];
  refreshKey: number;
};
type Report = Extract<ImpactPreview, { status: 'ready' }>;
const fileAction = { A: '新增', D: '删除', M: '修改', R: '重命名', T: '类型变化' };
const mutationLabels = { survived: '存活', inconclusive: '无法判断', killed: '已检出' };
const priority = { survived: 0, inconclusive: 1, killed: 2 };

function Mutations({ results }: { results?: MutationResult[] }) {
  if (!results?.length) return <p>未提供变异报告，无法判断测试能否发现错误值。</p>;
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

type Download = ((name: string, value: unknown) => void) | null;
type Selection = { checked: number[]; setChecked: (indices: number[]) => void };

function SourceLinks({ impact, summary, download, checked, setChecked }: Report & Selection & { download: Download }) {
  if (!impact.suggestions?.length) return null;
  const byKey = new Map<string, string[]>();
  for (const index of checked) {
    const { key, path } = impact.suggestions[index];
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key)!.push(path);
  }
  const draft = [...byKey].map(([key, paths]) => ({ key, paths }));
  return <details className="impact-block" open>
    <summary>源码关联建议 · {impact.suggestions.length} 条待确认</summary>
    <p>命中表示改动行落在函数内。请核对用例是否实际调用该函数，尤其是准备数据的代码。勾选后下载并合并到 <code>--impact-map</code>，再重新分析。</p>
    <ul aria-label="源码关联建议">{impact.suggestions.map((item, index) => {
      const rows = summary.suggested?.filter(row => row.keys.includes(item.key)) ?? [];
      return <li key={index}>
        <label><input type="checkbox" disabled={!download} checked={checked.includes(index)}
          onChange={event => setChecked(event.target.checked ? [...checked, index] : checked.filter(i => i !== index))} />
          <span><code>{item.path}</code> → 条件 {rows.map(row => row.index).join('、')} · <code>{item.key}</code></span>
        </label>
        <p><code>{item.testPath}:{item.line}</code> {item.reason === 'call' ? '调用' : '引用'} <code>{item.symbol}</code></p>
        <p className="function-impact" data-result={item.functionImpact?.status}>{functionImpactLabel(item.functionImpact)}</p>
      </li>;
    })}</ul>
    <details><summary>核对关联的条件原文</summary>
      {summary.suggested?.map(row => <p key={row.index}>条件 {row.index} · {row.text}</p>)}
    </details>
    <button type="button" disabled={!download || !checked.length} onClick={() => download?.('impact-map', draft)}>下载所选关联（{checked.length}）</button>
    <small>仅包含选中项，不改动现有映射。</small>
  </details>;
}

function FieldReview({ fields }: { fields?: ReviewField[] }) {
  if (!fields) return <p>未提供断言比对。可在本次分析中加入 <code>--report</code> 和 <code>--test-source</code> 核对字段。</p>;
  if (!fields.length) return <p>当前条件没有可比对的字段。请核对单个测试标识和字段描述。</p>;
  const order = { missing: 0, unknown: 1, unchecked: 2, covered: 3 };
  return <details className="impact-block">
    <summary>字段断言 · {fields.length} 项</summary>
    <p>候选字段来自条件原文，尚未加入规格。直接断言仍需核对预期值。</p>
    <ul aria-label="字段断言">{[...fields].sort((a, b) => order[a.status] - order[b.status]).map(item =>
      <li key={item.index + ':' + item.field} data-coverage={item.status}>
        <span className="field-status"><strong>{coverageLabels[item.status]}</strong> · 条件 {item.index} · <code>{item.key} / {item.field}</code> · {item.declared ? '已声明' : '候选'}</span>
        <p>{item.reason}{item.file && <> · <code>{item.file}{item.line && ':' + item.line}</code></>}</p>
        <TestAdvice testKey={item.key} field={item.field} file={item.file} line={item.line} suggestion={item.suggestion} />
      </li>)}</ul>
  </details>;
}

function Plan({ impact, download }: { impact: Report['impact']; download: Download }) {
  const proposal = impact.mutationPlan;
  if (!proposal) {
    if (!impact.coverage) return null;
    return <p>{!impact.coverage.passed ? '整次测试未通过，请先修复基线。' : '自动计划仅支持提供测试映射的 Python unittest。'}</p>;
  }
  const { plan, skipped } = proposal;
  const count = plan.reduce((n, row) => n + row.fields.length, 0);
  if (!count && !skipped.length) return <p>没有可自动规划的字段缺口。</p>;
  return <details className="impact-block" open={!impact.mutations?.length}>
    <summary>建议变异计划 · {count} 项{skipped.length > 0 && '，另有 ' + skipped.length + ' 项未生成'}</summary>
    {!!count && <>
      <p>核对用例、目标和返回路径。下载不会运行测试。只在可信仓库中单独执行，报告中的实际路径请另行核对。</p>
      <ul aria-label="建议变异计划">{plan.map((row, i) => <li key={i}>
        <strong>{row.key}</strong> · <code>{row.fields.join('、')}</code>
        <p>目标 <code>{row.target}</code> · 路径 <code>{row.path.join('.') || '根'}</code></p>
        <p>用例 <code>{row.test}</code></p>
      </li>)}</ul>
      <button type="button" disabled={!download} onClick={() => download?.('mutation-plan', planDocument(impact.commit, plan))}>下载变异计划</button>
      <p>独立运行器需要确认 <code>--confirm-commit {impact.commit}</code></p>
    </>}
    {!!skipped.length && <ul aria-label="未生成计划">{skipped.map(item =>
      <li key={item.key + ':' + item.field}><code>{item.key} / {item.field}</code> · {item.reason}</li>)}</ul>}
  </details>;
}

function Analysis({ download, ...report }: Report & Selection & { download: Download }) {
  const { impact, summary } = report;
  const { affected, rerunKeys, unmapped } = summary;
  const { fields } = summary;
  const missed = impact.mutations?.filter(m => m.status === 'survived').length;
  return <>
    <div className="impact-counts">
      <span><strong>{impact.files.length}</strong> 个文件有变化</span>
      <span><strong>{fields?.length ? fields.filter(f => f.status === 'missing').length : '—'}</strong> 项需补测</span>
      <span><strong>{fields?.length ? fields.filter(f => f.status === 'unknown').length : '—'}</strong> 项待核对</span>
      <span><strong>{missed ?? '—'}</strong> 项变异漏检</span>
    </div>
    {!!fields?.some(f => f.status === 'unchecked') &&
      <p className="review-hint">还有 {fields.filter(f => f.status === 'unchecked').length} 项未比对，展开字段断言查看原因。</p>}
    <p>仅比较两次提交 <code>{impact.base.slice(0, 12)}</code> → <code>{impact.commit.slice(0, 12)}</code>，不含未提交修改。</p>
    <h6>{impact.baselineId ? '冻结条件' : '已保存的草案'} · 按现有映射复核 {affected.length} 项</h6>
    {impact.files.some(file => file.spec) && <p className="review-hint">规格文件有变化，请逐项复核全部条件。</p>}
    <p>建议重跑 · {rerunKeys.length ? <code>{rerunKeys.join('、')}</code> : '现有映射未匹配到测试，请人工核对。'}</p>
    {summary.candidateKeys && <p>另有候选测试 · <code>{summary.candidateKeys.join('、')}</code>，请先核对源码关联。</p>}
    {!!unmapped.length && <details><summary className="review-hint">未归属 {unmapped.length} 个文件，请确认相关条件和间接依赖。</summary>
      <code>{unmapped.join('、')}</code></details>}
    <SourceLinks {...report} download={download} />
    <FieldReview fields={fields} />
    <Plan impact={impact} download={download} />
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

function ImpactRead({ change, workspaces, refreshKey, open, attempt }: Props & { open: boolean; attempt: number }) {
  const [snapshot, setSnapshot] = useState<{ preview: ImpactPreview; checked: number[] } | null>(null);
  const [state, setState] = useState<'reading' | 'ready' | 'checking' | 'readError' | 'checkError'>('reading');
  const pending = useRef<AbortController | null>(null);
  const url = '/api/v1/changes/' + encodeURIComponent(change.id) + '/impact';
  useLayoutEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setState('reading');
    void getJson<ImpactPreview>(url, '读取影响范围失败。', signal)
      .then(preview => {
        if (signal.aborted) return;
        // 同一提交可以重新发布不同报告，只有整份报告相同时才能复用勾选的序号。
        setSnapshot(previous => previous && JSON.stringify(previous.preview) === JSON.stringify(preview)
          ? previous : { preview, checked: [] });
        setState('ready');
      })
      .catch(() => { if (!signal.aborted) setState('readError'); });
    return () => controller.abort();
  }, [url, refreshKey, open, attempt]);
  const preview = snapshot?.preview;
  async function download(name: string, value: unknown) {
    const signal = pending.current?.signal;
    if (!signal || signal.aborted || state !== 'ready') return;
    setState('checking');
    try {
      const current = await getJson<ImpactPreview>(url, '复核失败。', signal);
      if (signal.aborted) return;
      if (current.status !== 'ready' || JSON.stringify(current) !== JSON.stringify(preview)) {
        setSnapshot({ preview: { status: 'stale' }, checked: [] });
        setState('ready');
        return;
      }
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([JSON.stringify(value) + '\n'], { type: 'application/json' }));
      link.download = name + '-' + current.impact.commit.slice(0, 12) + '.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      setState('ready');
    } catch {
      if (!signal.aborted) setState('checkError');
    }
  }
  if (!open) return null;
  if (state === 'readError') return <p role="alert">读取影响范围失败，请刷新重试。</p>;
  if (state === 'checkError') return <p role="alert">下载前复核失败，未下载。请刷新影响范围后重试。</p>;
  if (state === 'reading' || !snapshot || !preview) return <p role="status">正在核对影响范围…</p>;
  if (preview.status === 'ready') {
    const { impact } = preview;
    // 服务端按对应基线计算条件。这里不能用变更卡片中可能已修改的草案替换。
    if (impact.changeId === change.id && impact.version === change.version && impact.baselineId === change.baselineId &&
        workspaces.some(item => item.id === impact.workspaceId && item.version === impact.bindingVersion)) {
      return <>
        {state === 'checking' && <p role="status">正在复核下载内容…</p>}
        <Analysis {...preview} checked={snapshot.checked} setChecked={checked => setSnapshot({ preview, checked })}
          download={state === 'checking' ? null : download} />
      </>;
    }
  }
  return <p>{preview.status === 'absent' ? '暂无影响分析。' : '影响分析已过期，请核对变更版本、工作区和提交。'}
    请在本地用写会话授权发布分析结果，再刷新此页。<br />
    <code>evidence impact --base &lt;完整提交号&gt; --change &lt;变更&gt; --workspace &lt;工作区&gt; --grant-file &lt;授权文件&gt;</code></p>;
}

export function ImpactPanel({ change, workspaces, refreshKey }: Props) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const source = JSON.stringify([change.id, change.version, change.baselineId, workspaces.map(item => [item.id, item.version])]);
  return <details className="impact-panel" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><span>影响范围</span> · 字段与变异审查</summary>
    <div role="region" aria-label="影响分析" hidden={!open}>
      <button type="button" onClick={() => setAttempt(n => n + 1)}>刷新影响范围</button>
      <ImpactRead key={source} change={change} workspaces={workspaces} refreshKey={refreshKey} open={open} attempt={attempt} />
    </div>
  </details>;
}
