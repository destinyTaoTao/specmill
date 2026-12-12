import { Fragment, useEffect, useId, useState } from 'react';
import { compareField, type CoveragePreview } from '../shared/field-coverage';
import { applyFields, suggestFields } from '../shared/field-suggestions';
import { readJson } from './api';
import { TestAdvice } from './TestAdvice';

type Props = {
  criteria: string;
  onApply: (text: string) => void;
  disabled: boolean;
  excerpt?: string;
  excerptLine?: number;
  scope?: { changeId: string; version: number; workspaceId?: string; head?: string | null };
};

type Suggestion = ReturnType<typeof suggestFields>[number];
type ComparedRow = Omit<Suggestion, 'candidates'> & {
  candidates: (Suggestion['candidates'][number] & { comparison: ReturnType<typeof compareField> })[];
};
const statusText = { covered: '已覆盖', missing: '需补测', unknown: '待核对', unchecked: '未比对' };

export function FieldSuggestions(props: Props) {
  const [refresh, setRefresh] = useState(0);
  const { criteria, excerpt, excerptLine, scope } = props;
  const rows = suggestFields(criteria, excerpt, excerptLine).filter(row => row.candidates.length);
  if (!rows.length) return null;
  // 刷新或切换来源时，先丢弃旧比对和勾选。输入文字只更新本地建议。
  const source = JSON.stringify({ changeId: scope?.changeId, version: scope?.version, workspaceId: scope?.workspaceId, head: scope?.head, refresh });
  return <Coverage key={source} {...props} rows={rows} refresh={() => setRefresh(n => n + 1)} />;
}

function Coverage({ rows, refresh, ...props }: Props & { rows: Suggestion[]; refresh: () => void }) {
  const { scope, criteria, excerpt, excerptLine, disabled } = props;
  const changeId = scope?.changeId;
  const [preview, setPreview] = useState<CoveragePreview | 'error' | null>(null);
  useEffect(() => {
    if (!changeId) return;
    const controller = new AbortController();
    const { signal } = controller;
    void fetch(`/api/v1/changes/${encodeURIComponent(changeId)}/field-coverage`, { signal, cache: 'no-store' })
      .then(response => readJson<CoveragePreview>(response, '读取字段覆盖失败。'))
      .then(result => { if (!signal.aborted) setPreview(result); })
      .catch(() => { if (!signal.aborted) setPreview('error'); });
    return () => controller.abort();
  }, [changeId]);

  const loading = !!changeId && preview === null;
  const candidate = preview && preview !== 'error' && preview.status === 'ready' ? preview.coverage : undefined;
  const snapshot = scope && candidate && candidate.changeId === scope.changeId && candidate.version === scope.version
    && (scope.workspaceId === undefined || candidate.workspaceId === scope.workspaceId)
    && (scope.head === undefined || (scope.head && candidate.commit === scope.head))
    ? candidate : undefined;
  const counts = { covered: 0, missing: 0, unknown: 0, unchecked: 0 };
  const compared = rows.map(row => ({
    ...row,
    candidates: row.candidates.map(item => {
      const comparison = compareField(snapshot, row.key, item.field);
      counts[comparison.status]++;
      return { ...item, comparison };
    }),
  }));
  return <section className="field-suggestions" aria-label="关键字段建议">
    <strong>关键字段建议</strong>
    <p>勾选测试需要核对的字段。确认加入只会修改草案内容。</p>
    <div className="field-coverage">
      <div className="field-counts">
        <span>已覆盖 {counts.covered}</span><span>需补测 {counts.missing}</span>
        <span>待核对 {counts.unknown}</span><span>未比对 {counts.unchecked}</span>
        {scope && <button type="button" disabled={disabled || loading} onClick={refresh}>刷新覆盖</button>}
      </div>
      {!scope ? <p>保存草案后可比对现有测试。</p>
        : loading ? <p role="status">正在读取测试覆盖结果…</p>
        : preview === 'error' ? <p role="alert">读取字段覆盖失败，请刷新覆盖后重试。</p>
        : snapshot ? <p>比对提交 <code>{snapshot.commit.slice(0, 12)}</code> · 找到直接断言仍需核对预期值是否正确。</p>
        : <p>{preview?.status === 'absent' ? '尚无比对结果。' : '比对已过期或与当前版本、工作区不符。'}请运行 <code>evidence compare</code> 后刷新覆盖。</p>}
    </div>
    <Choices key={JSON.stringify([criteria, excerpt, excerptLine])} {...props} rows={compared} disabled={disabled || loading} />
  </section>;
}

function Choices({ rows, criteria, excerpt, excerptLine, disabled, onApply }: Props & { rows: ComparedRow[] }) {
  const id = useId();
  const [checked, setChecked] = useState(new Set<string>());
  const selected = rows.flatMap(({ line, candidates }) => candidates
    .filter(({ field }) => checked.has(`${line}:${field}`))
    .map(({ field }) => ({ line, field })));
  const result = selected.length ? applyFields(criteria, selected, excerpt, excerptLine) : null;
  const text = result && 'text' in result ? result.text : undefined;
  const lines = text?.split(/\r?\n/);
  const changed = new Set(selected.map(item => item.line));

  return <>
    <div className="field-options">
      {rows.map(({ line, index, key: testKey, text: original, candidates }) =>
        <fieldset key={line} disabled={disabled}>
          <legend>条件 {index}</legend>
          <p>{original}</p>
          {candidates.map(({ field, reason, source, comparison }) => {
            const key = `${line}:${field}`;
            const description = `${id}-${key}`;
            return <Fragment key={key}>
              <label data-coverage={comparison.status} data-field={field}>
                <input type="checkbox" aria-label={`条件 ${index} · ${field}`} aria-describedby={`${description} ${description}-status`}
                  checked={checked.has(key)} onChange={event => {
                    const next = new Set(checked);
                    if (event.target.checked) next.add(key);
                    else next.delete(key);
                    setChecked(next);
                  }} />
                <span><code>{field}</code> <small id={description}>{source === 'excerpt' ? '规格摘录' : '条件原文'} · {reason}</small>
                  <span className="field-status" id={`${description}-status`}>
                    <strong>{statusText[comparison.status]}</strong> · {comparison.reason}
                    {comparison.file && <> · <code>{comparison.file}{comparison.line && `:${comparison.line}`}</code></>}
                  </span>
                </span>
              </label>
              <TestAdvice testKey={testKey} field={field} file={comparison.file} line={comparison.line} suggestion={comparison.suggestion} />
            </Fragment>;
          })}
        </fieldset>)}
    </div>
    {result && 'error' in result && <p role="alert">{result.error}</p>}
    {lines && <div className="field-preview" role="group" aria-label="加入后的条件预览" tabIndex={0}>
      <strong>加入后的条件预览</strong>
      {rows.filter(row => changed.has(row.line)).map(row =>
        <p key={row.line}>条件 {row.index}<code>{lines[row.line]}</code></p>)}
    </div>}
    <button type="button" disabled={disabled || text === undefined} onClick={() => {
      if (text !== undefined) onApply(text);
    }}>确认加入草案</button>
    <small>加入后请先保存草案，再确认冻结规格。</small>
  </>;
}
