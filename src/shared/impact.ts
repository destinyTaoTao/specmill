import { linkedTests } from './test-links.js';
import { fieldPattern } from './assertions.js';
import type { CoverageSnapshot } from './field-coverage.js';
import type { MutationPlan, ReviewField } from './impact-review.js';

export type ImpactFile = {
  status: 'A' | 'D' | 'M' | 'T' | 'R'; path: string; previousPath?: string; keys: string[]; spec: boolean;
};
export type FunctionImpact =
  | { status: 'hit'; side: 'base' | 'commit'; start: number; end: number; changed: number }
  | { status: 'miss'; start: number; end: number }
  | { status: 'unknown' };

export function functionImpactLabel(value?: FunctionImpact) {
  if (!value || value.status === 'unknown') return '无法定位函数改动，按文件核对';
  const lines = `第 ${value.start}–${value.end} 行`;
  if (value.status === 'miss') return `改动未命中该函数 · 目标版本${lines}，请核对间接影响`;
  return `改动命中该函数 · ${value.side === 'base' ? '起始' : '目标'}版本${lines}，第 ${value.changed} 行有改动`;
}

export type SourceSuggestion = {
  key: string; path: string; testPath: string; line: number; reason: 'import' | 'call'; symbol: string;
  functionImpact?: FunctionImpact;
};
export const sourceSymbolPattern = '^[a-zA-Z_$][\\w$]*(?:\\.[a-zA-Z_$][\\w$]*)?$';
export type ImpactDiff = { base: string; commit: string; files: ImpactFile[]; suggestions?: SourceSuggestion[] };
export type ImpactSnapshot = ImpactDiff & {
  version: number; changeId: string; baselineId: string | null; workspaceId: string; bindingVersion: number;
  mutations?: MutationResult[]; mutationSha256?: string; mappingSha256?: string; impactMapSha256?: string;
  coverage?: CoverageSnapshot; mutationPlan?: MutationPlan;
};
export type ImpactPreview = { status: 'absent' | 'stale' } |
  { status: 'ready'; impact: ImpactSnapshot; summary: ReturnType<typeof summarizeImpact> };

export function summarizeImpact(diff: ImpactDiff, criteria: string[], fields?: ReviewField[]) {
  const byKey = new Map<string, Set<string>>();
  const spec = new Set<string>();
  const unmapped: string[] = [];
  for (const file of diff.files) {
    if (file.spec) spec.add(file.path);
    if (!file.spec && !file.keys.length) unmapped.push(file.path);
    for (const key of file.keys) {
      const paths = byKey.get(key) ?? new Set<string>();
      paths.add(file.path);
      byKey.set(key, paths);
    }
  }
  const affected = criteria.flatMap((text, i) => {
    const keys = linkedTests(text) ?? [];
    const paths = new Set(spec);
    for (const key of keys) for (const file of byKey.get(key) ?? []) paths.add(file);
    // Recheck the whole criterion, including its other tests, when one mapped file changes.
    return paths.size ? [{ index: i + 1, keys, paths: [...paths], text }] : [];
  });
  const suggestedKeys = new Set(diff.suggestions?.map(item => item.key));
  const suggested = criteria.flatMap((text, i) => {
    const keys = (linkedTests(text) ?? []).filter(key => suggestedKeys.has(key));
    return keys.length ? [{ index: i + 1, text, keys }] : [];
  });
  const rerun = new Set(affected.flatMap(row => row.keys));
  const candidateKeys = [...suggestedKeys].filter(key => !rerun.has(key));
  return { affected, rerunKeys: [...rerun], unmapped, ...(candidateKeys.length && { candidateKeys }),
    ...(suggested.length && { suggested }), ...(fields && { fields }) };
}

export type MutationResult = {
  key: string; test: string; target: string; path: string[]; field: string; hits: number;
  status: 'killed' | 'survived' | 'inconclusive'; reason: string;
};

const reasons = new Map([
  ['assertion_failed', '改值后断言失败，测试检出了这次变化'],
  ['passed', '改值后仍通过，请用独立预期值补测'],
  ['baseline_failed', '原测试未通过，请先修复基线'],
  ['skipped', '测试被跳过，请检查运行条件'],
  ['error', '运行异常或原值对照不可靠，请核对测试环境和目标方法'],
  ['timeout', '运行超时，请单独复测'],
  ['not_hit', '没有改到字段，请核对调用路径和数据类型'],
]);
export function mutationReason(reason: string) {
  return reasons.get(reason) ?? '结果未知，请复核';
}

const identifier = new RegExp(fieldPattern);
const validName = (part: unknown) => typeof part === 'string' && identifier.test(part);
const pythonName = (part: string) => /^[a-zA-Z_]\w*$/.test(part);
export function validTarget(target: unknown) {
  if (typeof target !== 'string' || target.length > 255) return false;
  const [module, method, extra] = target.split(':');
  return extra === undefined && module.split('.').every(pythonName) &&
    method?.split('.').length === 2 && method.split('.').every(pythonName);
}

export function validTest(test: unknown) {
  if (typeof test !== 'string' || test.length > 255) return false;
  const parts = test.split('.');
  return parts.length >= 3 && parts.every(pythonName) && parts.at(-1)!.startsWith('test');
}

// CLI and service both validate the result contract. A hit is required to claim a detection or a survivor.
export function validMutations(results: unknown, keys: Set<string>): results is MutationResult[] {
  if (!Array.isArray(results) || !results.length || results.length > 64) return false;
  const seen = new Set<string>();
  const cases = new Map<string, string>();
  return results.every(row => {
    if (!row || typeof row !== 'object' || Object.keys(row).length !== 8) return false;
    const { key, test, target, path, field, hits, reason, status } = row;
    if (!keys.has(key) || !validTest(test) ||
        (cases.has(key) && cases.get(key) !== test) || !validTarget(target) || !validName(field) ||
        !Array.isArray(path) || path.length > 16 || !path.every(p => p === '*' || validName(p)) ||
        !Number.isSafeInteger(hits) || hits < 0 || !reasons.has(reason)) return false;
    const id = key + ':' + field;
    if (seen.has(id)) return false;
    seen.add(id);
    cases.set(key, test);
    if (reason === 'assertion_failed') return status === 'killed' && hits > 0;
    if (reason === 'passed') return status === 'survived' && hits > 0;
    return status === 'inconclusive' && (hits === 0 || reason === 'error' || reason === 'skipped');
  });
}
