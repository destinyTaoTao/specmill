import type Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { summarizeImpact, validMutations, type ImpactPreview, type ImpactSnapshot } from '../../shared/impact.js';
import { linkedTests, testKeyPattern } from '../../shared/test-links.js';
import { id, registerPreview, sha256, version } from './preview.js';
import type { createWriterGuard } from './writer-guard.js';

export const impactRoute = '/api/v1/changes/:changeId/impact';
const commit = { type: 'string', pattern: '^[a-f0-9]{40}(?:[a-f0-9]{24})?$' };
const path = { type: 'string', minLength: 1, maxLength: 512 };
const schema = {
  type: 'object', additionalProperties: false,
  required: ['changeId', 'version', 'workspaceId', 'bindingVersion', 'baselineId', 'base', 'commit', 'files'],
  properties: {
    changeId: id, version, workspaceId: id, bindingVersion: version, baselineId: { anyOf: [id, { type: 'null' }] },
    base: commit, commit, mappingSha256: sha256, impactMapSha256: sha256,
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
      return { status: 'ready', impact, summary: summarizeImpact(impact, criteria) } satisfies ImpactPreview;
    },
  });
}
