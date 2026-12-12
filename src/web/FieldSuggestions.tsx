import { useId, useState } from 'react';
import { applyFields, suggestFields } from '../shared/field-suggestions';

type Props = {
  criteria: string;
  onApply: (text: string) => void;
  disabled: boolean;
  excerpt?: string;
  excerptLine?: number;
};

export function FieldSuggestions(props: Props) {
  const { criteria, excerpt, excerptLine } = props;
  const rows = suggestFields(criteria, excerpt, excerptLine).filter(row => row.candidates.length);
  if (!rows.length) return null;
  // 原文、摘录或对应条件改变后，旧的勾选即使同名也不能沿用。
  return <Choices key={JSON.stringify([criteria, excerpt, excerptLine])} {...props} rows={rows} />;
}

function Choices({ rows, criteria, excerpt, excerptLine, disabled, onApply }: Props & { rows: ReturnType<typeof suggestFields> }) {
  const id = useId();
  const [checked, setChecked] = useState(new Set<string>());
  const selected = rows.flatMap(({ line, candidates }) => candidates
    .filter(({ field }) => checked.has(`${line}:${field}`))
    .map(({ field }) => ({ line, field })));
  const result = selected.length ? applyFields(criteria, selected, excerpt, excerptLine) : null;
  const text = result && 'text' in result ? result.text : undefined;
  const lines = text?.split(/\r?\n/);
  const changed = new Set(selected.map(item => item.line));

  return <section className="field-suggestions" aria-label="关键字段建议">
    <strong>关键字段建议</strong>
    <p>勾选测试需要核对的字段。确认加入只会修改草案内容。</p>
    <div className="field-options">
      {rows.map(({ line, index, text: original, candidates }) =>
        <fieldset key={line} disabled={disabled}>
          <legend>条件 {index}</legend>
          <p>{original}</p>
          {candidates.map(({ field, reason, source }) => {
            const key = `${line}:${field}`;
            const description = `${id}-${key}`;
            return <label key={key}>
              <input type="checkbox" aria-label={`条件 ${index} · ${field}`} aria-describedby={description}
                checked={checked.has(key)} onChange={event => {
                  const next = new Set(checked);
                  if (event.target.checked) next.add(key);
                  else next.delete(key);
                  setChecked(next);
                }} />
              <span><code>{field}</code> <small id={description}>{source === 'excerpt' ? '规格摘录' : '条件原文'} · {reason}</small></span>
            </label>;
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
  </section>;
}
