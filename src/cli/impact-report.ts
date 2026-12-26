import { createHash } from 'node:crypto';
import { functionImpactLabel, mutationReason, summarizeImpact, validMutations, type ImpactSnapshot } from '../shared/impact.js';
import { linkedTests } from '../shared/test-links.js';
import { bindings } from './test-mapping.js';
import { analyzeImpact, type ImpactParsers } from './impact.js';
import { coverageLabels } from '../shared/impact-review.js';
import { renderTestSuggestion } from '../shared/test-advice.js';

export function impactBasis(change: Record<string, unknown>) {
  const { projectId, version, baselineId } = change;
  const basis = change.basis as { kind: string; criteria: unknown[]; id?: string; path?: string };
  if (typeof projectId !== 'string' || typeof version !== 'number' || !Array.isArray(basis?.criteria)) return;
  if (baselineId === null && basis.kind === 'unconfirmedDraft' && basis.criteria.every(c => typeof c === 'string')) {
    return { projectId, version, baselineId, criteria: basis.criteria };
  }
  if (typeof baselineId === 'string' && basis.kind === 'baseline' && basis.id === baselineId && typeof basis.path === 'string' &&
      basis.criteria.every((c): c is { text: string } => !!c && typeof c === 'object' && 'text' in c && typeof c.text === 'string')) {
    return { projectId, version, baselineId, criteria: basis.criteria.map(c => c.text), spec: basis.path };
  }
}

const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
export function readMutations(bytes: Buffer, commit: string, criteria: string[], tests?: Buffer) {
  const report = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  const keys = new Set(criteria.flatMap(text => linkedTests(text) ?? []));
  const mapping = new Map(bindings([], tests).entries.map(row => [row.key, row.test]));
  const results: unknown = report?.results;
  if (report?.format !== 'specmill-mutations-v1' || report.commit !== commit || Object.keys(report).length !== 3 ||
      !validMutations(results, keys) || results.some(row => mapping.get(row.key) !== row.test)) {
    throw new Error('Invalid mutation report');
  }
  return results;
}

export function attachMutations(impact: ImpactSnapshot, criteria: string[], bytes: Buffer, tests?: Buffer): ImpactSnapshot {
  return { ...impact, mutations: readMutations(bytes, impact.commit, criteria, tests), mutationSha256: hash(bytes) };
}

export function impactSnapshot(change: NonNullable<ReturnType<typeof impactBasis>>, changeId: string,
  workspace: { id: string; version: number }, base: string, paths?: Buffer, tests?: Buffer, parsers?: ImpactParsers): ImpactSnapshot {
  const { version, baselineId, criteria, spec } = change;
  return {
    changeId, version, baselineId, workspaceId: workspace.id, bindingVersion: workspace.version,
    ...analyzeImpact(base, criteria, paths, tests, spec, parsers),
    ...(paths && { impactMapSha256: hash(paths) }), ...(tests && { mappingSha256: hash(tests) }),
  };
}

export function renderImpact(impact: ImpactSnapshot, summary: ReturnType<typeof summarizeImpact>, published: boolean) {
  const { affected, rerunKeys, unmapped } = summary;
  const mutations = impact.mutations ?? [];
  const missed = mutations.filter(item => item.status === 'survived').length;
  const unknown = mutations.filter(item => item.status === 'inconclusive').length;
  return [
    `已提交范围 ${impact.base} → ${impact.commit} · ${impact.baselineId ? '冻结条件' : '已保存草案'} · ${published ? '已发布 Web 预览' : '仅本次输出'}`,
    `${impact.files.length} 个文件 · 建议复核 ${affected.length} 项 · 未归属 ${unmapped.length} 个`,
    ...affected.map(row => `条件 ${row.index} · ${row.keys.join('、') || '人工复核'} · ${row.paths.join('、')}`),
    `建议重跑 · ${rerunKeys.join('、') || '没有匹配到测试，请人工核对'}`,
    ...unmapped.map(path => '未归属 · ' + path),
    ...(summary.candidateKeys ? ['另有候选测试，请核对关联 · ' + summary.candidateKeys.join('、')] : []),
    ...(impact.suggestions ?? []).map(item => [
      '候选关联，待确认', '条件 ' + summary.suggested?.filter(row => row.keys.includes(item.key)).map(row => row.index).join('、'),
      item.key, item.path, item.testPath + ':' + item.line, (item.reason === 'call' ? '调用 ' : '引用 ') + item.symbol,
      functionImpactLabel(item.functionImpact),
    ].join(' · ')),
    ...(summary.fields && !summary.fields.length ? ['条件中没有可比对的字段，请核对单个测试标识和字段描述。'] : []),
    ...(summary.fields ?? []).map(item => [
      '条件 ' + item.index, item.key, item.field, item.declared ? '已声明' : '候选', coverageLabels[item.status],
      item.reason, ...(item.file ? [item.file + (item.line ? ':' + item.line : '')] : []),
    ].join(' · ') + renderTestSuggestion(item.suggestion)),
    ...(impact.mutationPlan?.plan ?? []).map(row => [
      '变异计划，待确认', row.key, row.test, row.target, row.path.join('.') || '根', row.fields.join('、'),
    ].join(' · ')),
    ...(impact.mutationPlan?.skipped ?? []).map(item => ['未生成计划', item.key, item.field, item.reason].join(' · ')),
    ...impact.files.filter(file => file.previousPath).map(file => `重命名 · ${file.previousPath} → ${file.path}`),
    mutations.length ? `变异测试 · ${mutations.length - missed - unknown} 项已检出，${missed} 项改值后测试仍通过，${unknown} 项无法判断。` : '未提供变异报告。',
    ...mutations.map(m => [m.key, m.field, mutationReason(m.reason), m.target, ...m.path].join(' · ')),
    '不含未提交修改。请核对间接依赖。未执行测试，结果不计入验收。',
  ].join('\n');
}
