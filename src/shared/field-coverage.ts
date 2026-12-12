import { suggestTest, type TestSuggestion } from './test-advice.js';
import { assertionIssueText, type AssertionIssue } from './assertions.js';

export type AssertionInventory = {
  line?: number; complete: boolean;
  fields: { field: string; status: 'direct' | 'unknown'; line: number; issue?: AssertionIssue }[];
};
export type CoverageTest = {
  key: string; result: 'passed' | 'failed' | 'skipped';
  file?: string; sha256?: string; inventory?: AssertionInventory;
};
export type CoverageSnapshot = {
  changeId: string; version: number; workspaceId: string; bindingVersion: number;
  commit: string; framework: 'vitest' | 'junit'; reportSha256: string; mappingSha256?: string;
  passed: boolean; tests: CoverageTest[];
};
export type CoveragePreview = { status: 'ready' | 'absent' | 'stale'; coverage?: CoverageSnapshot };
type Comparison = {
  status: 'covered' | 'missing' | 'unknown' | 'unchecked';
  reason: string; file?: string; line?: number; suggestion?: TestSuggestion; issue?: AssertionIssue;
};

// Scope is one report and one exact test key. The caller must first verify the preview version and workspace.
export function compareField(snapshot: CoverageSnapshot | undefined, key: string, field: string): Comparison {
  if (!snapshot) return { status: 'unchecked', reason: '暂无当前版本的比对结果' };
  const test = snapshot.tests.find(item => item.key === key);
  if (!test) return { status: 'unchecked', reason: '报告未关联此用例，请检查映射' };
  if (test.result === 'skipped') return { status: 'unchecked', reason: '用例被跳过，请重新运行' };
  if (test.result === 'failed') return { status: 'unchecked', reason: '用例失败，请修复后重跑' };
  if (!snapshot.passed) return { status: 'unchecked', reason: '整次测试未通过，请核对报告和退出码' };
  const { inventory, file } = test;
  if (!inventory || !file) return { status: 'unchecked', reason: '未提供对应测试源码' };
  const item = inventory.fields.find(entry => entry.field === field);
  if (item?.issue) {
    const issue = item.issue;
    return { status: issue === 'self_comparison' || issue === 'fixture_only' ? 'missing' : 'unknown',
      issue, reason: assertionIssueText(issue), file, line: item.line, suggestion: suggestTest(field, file) };
  }
  if (item?.status === 'direct') return { status: 'covered', reason: '找到直接断言', file, line: item.line };
  if (item || !inventory.complete || !inventory.line) {
    return { status: 'unknown', reason: '用例定位或断言写法不确定，请人工核对', file, line: item?.line ?? inventory.line };
  }
  return { status: 'missing', reason: '未找到直接断言，请检查并补测', file, line: inventory.line, suggestion: suggestTest(field, file) };
}
