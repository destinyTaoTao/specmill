import type Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { assertionIssues, fieldPattern, validIssue } from '../../shared/assertions.js';
import type { CoveragePreview, CoverageSnapshot } from '../../shared/field-coverage.js';
import { linkedTests, testKeyPattern } from '../../shared/test-links.js';
import { id, registerPreview, sha256, version } from './preview.js';
import type { createWriterGuard } from './writer-guard.js';

export const coverageRoute = '/api/v1/changes/:changeId/field-coverage';
const line = { type: 'integer', minimum: 1, maximum: 1048576 };
const inventory = {
  type: 'object', additionalProperties: false, required: ['complete', 'fields'], properties: {
    line, complete: { type: 'boolean' },
    fields: { type: 'array', maxItems: 128, items: {
      type: 'object', additionalProperties: false, required: ['field', 'status', 'line'], properties: {
        field: { type: 'string', pattern: fieldPattern }, status: { type: 'string', enum: ['direct', 'unknown'] }, line,
        issue: { type: 'string', enum: assertionIssues },
      },
    } },
  },
};
export const coverageSchema = {
  type: 'object', additionalProperties: false,
  required: ['changeId', 'version', 'workspaceId', 'bindingVersion', 'commit', 'framework', 'reportSha256', 'passed', 'tests'],
  properties: {
    changeId: id, version, workspaceId: id, bindingVersion: version,
    commit: { type: 'string', pattern: '^[a-f0-9]{40}(?:[a-f0-9]{24})?$' },
    framework: { type: 'string', enum: ['vitest', 'junit'] }, reportSha256: sha256, mappingSha256: sha256,
    passed: { type: 'boolean' },
    tests: { type: 'array', minItems: 1, maxItems: 1000, items: {
      type: 'object', additionalProperties: false, required: ['key', 'result'], properties: {
        key: { type: 'string', pattern: `^${testKeyPattern}$` },
        result: { type: 'string', enum: ['passed', 'failed', 'skipped'] },
        file: { type: 'string', maxLength: 255, pattern: /^[\p{L}\p{M}\p{N} ._-]+$/u.source }, sha256, inventory,
      },
    } },
  },
};

export function validTests(snapshot: CoverageSnapshot, criteria: string[]) {
  const available = new Set(criteria.flatMap(text => linkedTests(text) ?? []));
  const filename = snapshot.framework === 'junit' ? /^[A-Za-z_]\w*\.py$/ : /^.+\.[mc]?[jt]s$/u;
  return snapshot.tests.every(({ key, result, file, sha256, inventory }) => {
    if (!available.delete(key) || (snapshot.passed && result === 'failed')) return false;
    if (!inventory) return file === undefined && sha256 === undefined;
    if (!file || !sha256 || !filename.test(file)) return false;
    const { line, complete, fields } = inventory;
    if (!line) return !complete && !fields.length;
    return fields.every(item => item.line >= line && validIssue(item)) && new Set(fields.map(item => item.field)).size === fields.length;
  });
}

export function registerFieldCoverage(app: FastifyInstance, db: Database.Database, checkWriter: ReturnType<typeof createWriterGuard>) {
  const revision = db.prepare('SELECT criteria_json AS criteria FROM change_revisions WHERE id = ? AND change_id = ?');
  registerPreview<CoverageSnapshot>(app, db, checkWriter, {
    name: 'coverage', route: coverageRoute, schema: coverageSchema,
    staleCode: 'COVERAGE_STALE', staleMessage: '草案、工作区或 HEAD 已变化或无法核对，请刷新后重新比对。',
    invalidCode: 'INVALID_COVERAGE', invalidMessage: '请核对草案关联的测试标识、运行结果和字段清单。',
    preview(coverage, binding) {
      const row = revision.get(binding.revisionId, coverage.changeId) as { criteria: string } | undefined;
      if (!row || !validTests(coverage, JSON.parse(row.criteria))) return;
      return { status: 'ready', coverage } satisfies CoveragePreview;
    },
  });
}
