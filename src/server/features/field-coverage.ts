import type Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { assertionIssues, fieldPattern, validIssue } from '../../shared/assertions.js';
import type { CoveragePreview, CoverageSnapshot } from '../../shared/field-coverage.js';
import { linkedTests, testKeyPattern } from '../../shared/test-links.js';
import { gitHead, identifyWorkspace, pathKey } from '../workspace/git.js';
import { writerGrantMessage, type createWriterGuard, type WriterGrant, type WriterGuardError } from './writer-guard.js';

export const coverageRoute = '/api/v1/changes/:changeId/field-coverage';
const id = { type: 'string', minLength: 1, maxLength: 128 };
const version = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const sha256 = { type: 'string', pattern: '^[a-f0-9]{64}$' };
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
const coverageSchema = {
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

function validTests(snapshot: CoverageSnapshot, criteria: string[]) {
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

type Binding = { path: string; commonKey: string; revisionId: string };
type Entry = Binding & { coverage: CoverageSnapshot };

async function matchesHead(binding: Binding, commit: string) {
  try {
    const identity = await identifyWorkspace(binding.path);
    return identity.pathKey === pathKey(binding.path) && identity.commonKey === binding.commonKey &&
      await gitHead(identity.path) === commit;
  } catch {
    return false;
  }
}

export function registerFieldCoverage(app: FastifyInstance, db: Database.Database, checkWriter: ReturnType<typeof createWriterGuard>) {
  // Pre-freeze advice belongs to this server process only. No evidence, receipts or restored cache.
  const cache = new Map<string, Entry>();
  // Eviction must not forget a newer publication while an earlier Git lookup is pending.
  const writes = new Map<string, { pending: number; started: number; published: number }>();
  const current = db.prepare(`SELECT w.path, w.common_key AS commonKey, c.current_revision_id AS revisionId
    FROM changes c JOIN workspaces w ON w.project_id = c.project_id
    JOIN project_repositories p ON p.project_id = c.project_id AND p.common_key = w.common_key
    WHERE c.id = ? AND c.version = ? AND c.phase IN ('Draft','Working') AND w.id = ? AND w.version = ?`);
  const bindingFor = (s: CoverageSnapshot) =>
    current.get(s.changeId, s.version, s.workspaceId, s.bindingVersion) as Binding | undefined;
  function stillCurrent(entry: Entry) {
    const binding = bindingFor(entry.coverage);
    return binding && binding.path === entry.path && binding.commonKey === entry.commonKey && binding.revisionId === entry.revisionId;
  }

  type Params = { changeId: string };
  app.get<{ Params: Params }>(coverageRoute, async (request, reply) => {
    const { changeId } = request.params;
    const entry = cache.get(changeId);
    if (!entry) {
      if (!db.prepare('SELECT 1 FROM changes WHERE id = ?').get(changeId)) {
        return reply.code(404).send({ code: 'NOT_FOUND', message: '变更不存在。', requestId: request.id });
      }
      return { status: 'absent' };
    }
    if (!stillCurrent(entry) || !await matchesHead(entry, entry.coverage.commit) ||
        entry !== cache.get(changeId) || !stillCurrent(entry)) return { status: 'stale' };
    return { status: 'ready', coverage: entry.coverage } satisfies CoveragePreview;
  });

  app.post<{ Params: Params; Body: WriterGrant & { coverage: CoverageSnapshot } }>(coverageRoute, {
    schema: { body: { type: 'object', additionalProperties: false, required: ['writerSessionId', 'generation', 'coverage'],
      properties: { writerSessionId: id, generation: version, coverage: coverageSchema } } },
  }, async (request, reply) => {
    const { changeId } = request.params;
    const { coverage } = request.body;
    const authorize = () => checkWriter(request, request.body, { changeId, workspaceId: coverage.workspaceId });
    const denied = (code: WriterGuardError) =>
      reply.code(code === 'FORBIDDEN' ? 403 : 409).send({ code, message: writerGrantMessage(code), requestId: request.id });
    const stale = () => reply.code(409).send({
      code: 'COVERAGE_STALE', message: '草案、工作区或 HEAD 已变化或无法核对，请刷新后重新比对。', requestId: request.id,
    });
    const error = authorize();
    if (error) return denied(error);
    const binding = coverage.changeId === changeId && bindingFor(coverage);
    if (!binding) return stale();
    const revision = db.prepare('SELECT criteria_json AS criteria FROM change_revisions WHERE id = ? AND change_id = ?')
      .get(binding.revisionId, changeId) as { criteria: string } | undefined;
    if (!revision || !validTests(coverage, JSON.parse(revision.criteria))) {
      return reply.code(422).send({ code: 'INVALID_COVERAGE', message: '请核对草案关联的测试标识、运行结果和字段清单。', requestId: request.id });
    }
    const entry = { ...binding, coverage };
    const state = writes.get(changeId) ?? { pending: 0, started: 0, published: 0 };
    writes.set(changeId, state);
    state.pending++;
    const order = ++state.started;
    try {
      const matches = await matchesHead(entry, coverage.commit);
      const recheck = authorize();
      if (recheck) return denied(recheck);
      if (!matches || !stillCurrent(entry) || state.published > order) return stale();
      state.published = order;
      cache.delete(changeId);
      cache.set(changeId, entry);
      if (cache.size > 8) cache.delete(cache.keys().next().value!);
      return { status: 'ready' };
    } finally {
      if (--state.pending === 0) writes.delete(changeId);
    }
  });
}
