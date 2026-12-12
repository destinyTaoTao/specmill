import { linkedTests } from './test-links.js';
import type { TestSuggestion } from './test-advice.js';

export const fieldPattern = '^[A-Za-z_][A-Za-z0-9_]{0,63}$';
const fieldName = new RegExp(fieldPattern);
export const assertionIssues = ['self_comparison', 'fixture_only', 'presence_only', 'truthiness_only'] as const;
export type AssertionIssue = typeof assertionIssues[number];
export type FieldCheck = { field: string; status: 'direct' | 'missing' | 'unknown'; line?: number; issue?: AssertionIssue };
export type AssertionFinding = { key: string; field: string; status: FieldCheck['status'] | 'unchecked'; file?: string; line?: number; issue?: AssertionIssue; suggestion?: TestSuggestion };
export type SourceChecks = { file: string; sha256: string; checks: FieldCheck[] };

export function assertionIssueText(issue: AssertionIssue) {
  return {
    self_comparison: '无效断言 · 字段与自身比较，缺少独立的预期值',
    fixture_only: '无效断言 · 只检查了写死的样本，请改查实际返回值',
    presence_only: '仅检查存在性或非空。若规格要求具体值，请补充比较',
    truthiness_only: '仅检查真值。若规格要求具体值，请补充比较',
  }[issue];
}

// Preserve the existing wire states. A diagnostic is never a direct check or evidence of a missing test.
export function validIssue(item: { issue?: unknown; status?: unknown; line?: unknown }): boolean {
  return item.issue === undefined || (item.status === 'unknown' && Number.isSafeInteger(item.line) &&
    Number(item.line) > 0 && Number(item.line) <= 1048576 && assertionIssues.some(issue => issue === item.issue));
}

// undefined means no declaration. An invalid explicit declaration must be fixed before freezing.
export function assertionSpec(text: string) {
  if (!text.includes('[assert:')) return undefined;
  const keys = linkedTests(text);
  const match = /^\s*\[test:[^\]]+\]\s+\[assert:([^\]]+)\](?:\s|$)/.exec(text);
  if (keys?.length !== 1 || !match || text.indexOf('[assert:') !== text.lastIndexOf('[assert:')) return null;
  const fields = match[1].split(',').map(value => value.trim());
  if (fields.length > 16 || fields.some(field => !fieldName.test(field)) || new Set(fields).size !== fields.length) return null;
  return { key: keys[0], fields };
}

export function requestedAssertions(criteria: { text: string }[]) {
  const requested = new Map<string, Set<string>>();
  for (const criterion of criteria) {
    const spec = assertionSpec(criterion.text);
    if (!spec) continue;
    if (!requested.has(spec.key)) requested.set(spec.key, new Set());
    for (const field of spec.fields) requested.get(spec.key)!.add(field);
  }
  return requested;
}

export function validChecks(value: unknown, expected: Set<string>): value is FieldCheck[] {
  return Array.isArray(value) && value.length === expected.size && new Set(value.map(item => item?.field)).size === expected.size &&
    value.every(item => expected.has(item?.field) && ['direct', 'missing', 'unknown'].includes(item.status) && validIssue(item) &&
      (item.line === undefined ? item.status !== 'direct' : Number.isSafeInteger(item.line) && item.line > 0 && item.line <= 1048576));
}
