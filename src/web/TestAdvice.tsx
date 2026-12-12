import type { TestSuggestion } from '../shared/test-advice';

type Props = {
  testKey: string;
  field: string;
  file?: string;
  line?: number;
  suggestion?: TestSuggestion;
};

export function TestAdvice({ testKey, field, file, line, suggestion }: Props) {
  if (!suggestion) return null;
  return <details className="test-advice">
    <summary>补测建议 · {field}</summary>
    <div>
      <p>用例 <code>{testKey}</code>{file && <> · <code>{file}{line && `:${line}`}</code></>}</p>
      <p>{suggestion.expectedSource}</p>
      <p>示例中的 <code>actual</code> 和 <code>expected_{field}</code> 是占位符，请替换为实际结果和独立确定的预期值。</p>
      <code className="test-example">{suggestion.example}</code>
    </div>
  </details>;
}
