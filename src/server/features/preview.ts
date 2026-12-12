import type Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { gitHead, identifyWorkspace, pathKey } from '../workspace/git.js';
import { writerGrantMessage, type createWriterGuard, type WriterGrant, type WriterGuardError } from './writer-guard.js';

export const id = { type: 'string', minLength: 1, maxLength: 128 };
export const version = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
export const sha256 = { type: 'string', pattern: '^[a-f0-9]{64}$' };

type Binding = { path: string; commonKey: string; revisionId: string; baselineId: string | null; phase: string };
type Snapshot = { changeId: string; version: number; workspaceId: string; bindingVersion: number; commit: string };
type Definition<T> = {
  name: string; route: string; schema: object; reviewing?: boolean; staleCode: string; staleMessage: string; invalidCode: string; invalidMessage: string;
  preview: (snapshot: T, binding: Binding) => object | undefined;
};

async function matchesHead(binding: Binding, commit: string) {
  try {
    const identity = await identifyWorkspace(binding.path);
    return identity.pathKey === pathKey(binding.path) && identity.commonKey === binding.commonKey &&
      await gitHead(identity.path) === commit;
  } catch {
    return false;
  }
}

export function registerPreview<T extends Snapshot>(app: FastifyInstance, db: Database.Database,
  checkWriter: ReturnType<typeof createWriterGuard>, config: Definition<T>) {
  // Advice belongs to this process. Never persist it as evidence, a decision or a receipt.
  type Entry = Binding & { snapshot: T; preview: object };
  const cache = new Map<string, Entry>();
  // Eviction must not forget a newer publication while an earlier Git lookup is pending.
  const writes = new Map<string, { pending: number; started: number; published: number }>();
  const current = db.prepare(`SELECT w.path, w.common_key AS commonKey, c.current_revision_id AS revisionId,
    c.current_baseline_id AS baselineId, c.phase
    FROM changes c JOIN workspaces w ON w.project_id = c.project_id
    JOIN project_repositories p ON p.project_id = c.project_id AND p.common_key = w.common_key
    WHERE c.id = ? AND c.version = ? AND (c.phase IN ('Draft','Working') OR (? = 1 AND c.phase = 'Reviewing')) AND w.id = ? AND w.version = ?`);
  const bindingFor = (s: T) =>
    current.get(s.changeId, s.version, Number(!!config.reviewing), s.workspaceId, s.bindingVersion) as Binding | undefined;
  function stillCurrent(entry: Entry) {
    const binding = bindingFor(entry.snapshot);
    return binding && binding.path === entry.path && binding.commonKey === entry.commonKey && binding.revisionId === entry.revisionId &&
      binding.baselineId === entry.baselineId && binding.phase === entry.phase;
  }

  type Params = { changeId: string };
  app.get<{ Params: Params }>(config.route, async (request, reply) => {
    const { changeId } = request.params;
    const entry = cache.get(changeId);
    if (!entry) {
      if (!db.prepare('SELECT 1 FROM changes WHERE id = ?').get(changeId)) {
        return reply.code(404).send({ code: 'NOT_FOUND', message: '变更不存在。', requestId: request.id });
      }
      return { status: 'absent' };
    }
    if (!stillCurrent(entry) || !await matchesHead(entry, entry.snapshot.commit) ||
        entry !== cache.get(changeId) || !stillCurrent(entry)) return { status: 'stale' };
    return entry.preview;
  });

  app.post<{ Params: Params; Body: WriterGrant & Record<string, T> }>(config.route, {
    schema: { body: { type: 'object', additionalProperties: false, required: ['writerSessionId', 'generation', config.name],
      properties: { writerSessionId: id, generation: version, [config.name]: config.schema } } },
  }, async (request, reply) => {
    const { changeId } = request.params;
    const snapshot = request.body[config.name];
    const authorize = () => checkWriter(request, request.body, { changeId, workspaceId: snapshot.workspaceId });
    const denied = (code: WriterGuardError) =>
      reply.code(code === 'FORBIDDEN' ? 403 : 409).send({ code, message: writerGrantMessage(code), requestId: request.id });
    const stale = () => reply.code(409).send({
      code: config.staleCode, message: config.staleMessage, requestId: request.id,
    });
    const error = authorize();
    if (error) return denied(error);
    const binding = snapshot.changeId === changeId && bindingFor(snapshot);
    if (!binding) return stale();
    const preview = config.preview(snapshot, binding);
    if (!preview) return reply.code(422).send({ code: config.invalidCode, message: config.invalidMessage, requestId: request.id });
    const entry = { ...binding, snapshot, preview };
    const state = writes.get(changeId) ?? { pending: 0, started: 0, published: 0 };
    writes.set(changeId, state);
    state.pending++;
    const order = ++state.started;
    try {
      const matches = await matchesHead(entry, snapshot.commit);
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
