import { fieldPattern, type AssertionFinding } from './assertions.js';

export type TestSuggestion = { expectedSource: string; example: string };
const validField = new RegExp(fieldPattern);

function expectedSource(field: string) {
  switch (field) {
    case 'role': return '从测试输入或原始记录取角色，选择两个角色不同的样本，核对返回值。';
    case 'occurred_at': return '给原始记录设置固定时间，按规格约定的时区和精度核对返回时间。';
    case 'start': return '若表示原文区间，先在原文中标出起点，选一个起点不为零的样本。';
    case 'end': return '若表示原文区间，按规格的开闭边界标出终点。脱敏后仍按原文核对时，避免用展示文本长度推算。';
    default: return '从规格示例或固定输入独立确定预期值，再核对返回字段。';
  }
}

// Derive examples from validated identifiers only. Never include test values, code or Markdown from the workspace.
export function suggestTest(field: string, file: string): TestSuggestion | undefined {
  if (!validField.test(field)) return;
  const example = file.endsWith('.py') ? `self.assertEqual(actual["${field}"], expected_${field})`
    : /\.[mc]?[jt]s$/.test(file) ? `expect(actual.${field}).toEqual(expected_${field})` : undefined;
  if (example) return { expectedSource: expectedSource(field), example };
}

export function withTestAdvice(finding: AssertionFinding): AssertionFinding {
  if ((finding.status !== 'missing' && !finding.issue) || !finding.file || !finding.line) return finding;
  return { ...finding, suggestion: suggestTest(finding.field, finding.file) };
}

export function renderTestSuggestion(item?: TestSuggestion) {
  return item ? `\n    补测建议 · ${item.expectedSource}\n    示例（请替换占位符） ${item.example}` : '';
}
