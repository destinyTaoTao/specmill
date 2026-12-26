import type Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { sourceSymbolPattern, summarizeImpact, validMutations, validTarget, validTest, type ImpactPreview, type ImpactSnapshot } from '../../shared/impact.js';
import { linkedTests, testKeyPattern } from '../../shared/test-links.js';
import { fieldPattern } from '../../shared/assertions.js';
import { fieldGaps, reviewFields, type ReviewField } from '../../shared/impact-review.js';
import { coverageSchema, validTests } from './field-coverage.js';
import { id, registerPreview, sha256, version } from './preview.js';
import type { createWriterGuard } from './writer-guard.js';

export const impactRoute = '/api/v1/changes/:changeId/impact';
const commit = { type: 'string', pattern: '^[a-f0-9]{40}(?:[a-f0-9]{24})?$' };
const path = { type: 'string', minLength: 1, maxLength: 512 };
const line = { type: 'integer', minimum: 1, maximum: 1048576 };
const field = { type: 'string', pattern: fieldPattern };
const planKey = { type: 'string', pattern: '^' + testKeyPattern + '$' };
const mutationPlanSchema = {
  type: 'object', additionalProperties: false, required: ['plan', 'skipped'],
  properties: {
    plan: { type: 'array', maxItems: 64, items: {
      type: 'object', additionalProperties: false, required: ['key', 'test', 'target', 'path', 'fields'],
      properties: {
        key: planKey, test: { type: 'string', maxLength: 255 }, target: { type: 'string', maxLength: 255 },
        path: { type: 'array', maxItems: 16, items: { anyOf: [field, { type: 'string', const: '*' }] } },
        fields: { type: 'array', minItems: 1, maxItems: 64, items: field },
      },
    } },
    skipped: { type: 'array', maxItems: 1000, items: {
      type: 'object', additionalProperties: false, required: ['key', 'field', 'reason'],
      properties: { key: planKey, field, reason: { type: 'string', minLength: 1, maxLength: 160 } },
    } },
  },
};
const schema = {
  type: 'object', additionalProperties: false,
  required: ['changeId', 'version', 'workspaceId', 'bindingVersion', 'baselineId', 'base', 'commit', 'files'],
  properties: {
    changeId: id, version, workspaceId: id, bindingVersion: version, baselineId: { anyOf: [id, { type: 'null' }] },
    base: commit, commit, mappingSha256: sha256, impactMapSha256: sha256,
    coverage: coverageSchema, mutationPlan: mutationPlanSchema,
    suggestions: { type: 'array', minItems: 1, maxItems: 256, items: {
      type: 'object', additionalProperties: false, required: ['key', 'path', 'testPath', 'line', 'reason', 'symbol'],
      properties: {
        key: planKey, path, testPath: path, line,
        reason: { type: 'string', enum: ['import', 'call'] },
        symbol: { type: 'string', maxLength: 255, pattern: sourceSymbolPattern },
        functionImpact: {
          type: 'object', additionalProperties: false, required: ['status'],
          properties: {
            status: { type: 'string', enum: ['hit', 'miss', 'unknown'] },
            side: { type: 'string', enum: ['base', 'commit'] }, start: line, end: line, changed: line,
          },
        },
      },
    } },
    mutationSha256: sha256, mutations: { type: 'array', minItems: 1, maxItems: 64, items: { type: 'object' } },
    files: { type: 'array', maxItems: 500, items: {
      type: 'object', additionalProperties: false, required: ['status', 'path', 'keys', 'spec'],
      properties: {
        status: { type: 'string', enum: ['A', 'M', 'D', 'T', 'R'] }, path, previousPath: path, spec: { type: 'boolean' },
        keys: { type: 'array', maxItems: 1000, items: { type: 'string', pattern: '^' + testKeyPattern + '$' } },
      },
    } },
  },
};

function validPath(path: string) {
  return !/[\\:\p{Cc}\p{Cs}]/u.test(path) && !path.split('/').some(part => !part || part === '.' || part === '..');
}

function validSuggestions({ files, mappingSha256, suggestions }: ImpactSnapshot, keys: Set<string>) {
  if (!suggestions) return true;
  if (!mappingSha256) return false;
  const changed = new Map(files.map(file => [file.path, file]));
  const seen = new Set<string>();
  const tests = new Map<string, string>();
  for (const { key, path, testPath, functionImpact: scope } of suggestions) {
    const file = changed.get(path);
    const language = path.endsWith('.py') ? /\.py$/ : /\.[mc]?[jt]sx?$/;
    if (!file || file.spec || file.status === 'D' || file.keys.includes(key) || !keys.has(key) ||
        !validPath(testPath) || path === testPath || !language.test(path) || !language.test(testPath) ||
        (tests.has(key) && tests.get(key) !== testPath) || seen.has(key + ':' + path)) return false;
    if (scope) {
      const count = Object.keys(scope).length;
      if (scope.status === 'unknown') {
        if (count !== 1) return false;
      } else {
        if (!scope.start || !scope.end || scope.start > scope.end) return false;
        if (scope.status === 'miss') {
          if (count !== 3 || file.status === 'A') return false;
        } else if (count !== 5 || scope.changed < scope.start || scope.changed > scope.end ||
            (file.status === 'A' && scope.side === 'base')) return false;
      }
    }
    tests.set(key, testPath);
    seen.add(key + ':' + path);
  }
  return true;
}

function validPlan({ coverage, mutationPlan, mutations }: ImpactSnapshot, fields: ReviewField[]) {
  if (!mutationPlan) return true;
  if (!coverage?.passed || !coverage.mappingSha256 || coverage.framework !== 'junit') return false;
  const remaining = new Set(fieldGaps(fields).map(item => item.key + ':' + item.field));
  const tests = new Map(mutations?.map(row => [row.key, row.test]));
  let count = 0;
  for (const item of mutationPlan.plan) {
    const { key, test, target } = item;
    const source = coverage.tests.find(t => t.key === key);
    if (!validTarget(target) || !validTest(test) || (tests.has(key) && tests.get(key) !== test) ||
        !source?.inventory?.line || source.file !== test.split('.').at(-3) + '.py') return false;
    tests.set(key, test);
    for (const name of item.fields) if (++count > 64 || !remaining.delete(key + ':' + name)) return false;
  }
  for (const item of mutationPlan.skipped) if (!remaining.delete(item.key + ':' + item.field)) return false;
  return remaining.size === 0;
}

export function registerImpact(app: FastifyInstance, db: Database.Database, checkWriter: ReturnType<typeof createWriterGuard>) {
  const draft = db.prepare('SELECT criteria_json AS criteria FROM change_revisions WHERE id = ? AND change_id = ?');
  const frozen = db.prepare('SELECT criteria_json AS criteria, source_path AS path FROM baselines WHERE id = ? AND change_id = ?');
  registerPreview<ImpactSnapshot>(app, db, checkWriter, {
    name: 'impact', route: impactRoute, schema, reviewing: true,
    staleCode: 'IMPACT_STALE', staleMessage: '变更版本、工作区或 HEAD 无法核对，请刷新后重新分析。',
    invalidCode: 'INVALID_IMPACT', invalidMessage: '请核对提交范围、规格、文件归属及测试标识。',
    preview(impact, binding) {
      if (impact.baselineId !== binding.baselineId || impact.base.length !== impact.commit.length ||
          (impact.base === impact.commit && impact.files.length)) return;
      const row = (binding.baselineId ? frozen.get(binding.baselineId, impact.changeId)
        : draft.get(binding.revisionId, impact.changeId)) as { criteria: string; path?: string } | undefined;
      if (!row) return;
      const criteria: string[] = binding.baselineId
        ? JSON.parse(row.criteria).map((c: { text: string }) => c.text) : JSON.parse(row.criteria);
      const keys = new Set(criteria.flatMap(text => linkedTests(text) ?? []));
      if (!!impact.mutations !== !!impact.mutationSha256 ||
          (impact.mutations && (!impact.mappingSha256 || !validMutations(impact.mutations, keys)))) return;
      const spec = row.path?.replaceAll('\\', '/');
      const paths = new Set<string>();
      for (const file of impact.files) {
        if (paths.has(file.path) || !validPath(file.path) ||
            (file.status === 'R') !== !!file.previousPath ||
            (file.previousPath && (!validPath(file.previousPath) || file.previousPath === file.path)) ||
            file.spec !== (!!spec && (spec === file.path || spec === file.previousPath)) ||
            new Set(file.keys).size !== file.keys.length || file.keys.some(k => !keys.has(k))) return;
        paths.add(file.path);
      }
      if (!validSuggestions(impact, keys)) return;
      const { coverage } = impact;
      if (coverage && (coverage.changeId !== impact.changeId || coverage.version !== impact.version ||
          coverage.workspaceId !== impact.workspaceId || coverage.bindingVersion !== impact.bindingVersion ||
          coverage.commit !== impact.commit || coverage.mappingSha256 !== impact.mappingSha256 ||
          !validTests(coverage, criteria))) return;
      const fields = coverage && reviewFields(criteria, coverage);
      if ((coverage && !fields) || !validPlan(impact, fields ?? [])) return;
      return { status: 'ready', impact, summary: summarizeImpact(impact, criteria, fields) } satisfies ImpactPreview;
    },
  });
}
