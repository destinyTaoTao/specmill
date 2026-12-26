import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { buildApp } from '../../src/server/app.js';
import { buildZip, parseZip } from '../../src/server/recovery/zip.js';
import * as attachmentStorage from '../../src/server/storage/attachments.js';
import * as workspaceGit from '../../src/server/workspace/git.js';
import { encodeSecret } from '../../src/shared/credentials.js';

const testAgentToken = 'c'.repeat(64);
const dirs: string[] = [];
const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
const headers = { host: '127.0.0.1:43220', origin: 'http://127.0.0.1:43220' };
const agentHeaders = { host: headers.host, authorization: `Bearer ${testAgentToken}` };
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function setup(maxProjectRecordsBytes?: number, criteria = ['功能通过', '文档齐全'], listen = true) {
  const dataDir = await mkdtemp(join(tmpdir(), 'specmill-review-data-')); dirs.push(dataDir);
  const repoDir = await mkdtemp(join(tmpdir(), 'specmill-review-repo-')); dirs.push(repoDir);
  const git = (args: string[]) => {
    const result = spawnSync('git', ['-C', repoDir, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL', GIT_AUTHOR_NAME: '测试', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: '测试', GIT_COMMITTER_EMAIL: 'test@example.com' } });
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout;
  };
  git(['init', '-q']);
  await writeFile(join(repoDir, 'README.md'), '# 审阅样本\n');
  const specContent = '# 验收规格\n\n- 条件一：功能通过\n- 条件二：文档齐全\n';
  await writeFile(join(repoDir, 'spec.md'), specContent);
  git(['add', 'README.md', 'spec.md']);
  git(['commit', '-q', '-m', 'init']);
  const headSha = git(['rev-parse', 'HEAD']).trim();
  const app = await buildApp({ dataDir, port: 43220, ownerToken: 'owner-token', agentToken: testAgentToken, maxProjectRecordsBytes }); apps.push(app);
  if (listen) await app.listen({ host: '127.0.0.1', port: 43220 });
  const login = await app.inject({ method: 'POST', url: '/api/v1/session', headers, payload: { token: 'owner-token' } });
  const ownerHeaders = { ...headers, cookie: login.headers['set-cookie'] as string, 'x-specmill-request': '1' };
  const project = await app.inject({ method: 'POST', url: `/api/v1/projects`, headers: ownerHeaders, payload: { name: '审阅项目', requestId: 'review-project' } });
  const projectId = project.json().resourceId as string;
  const workspace = await app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}/workspaces`, headers: ownerHeaders,
    payload: { requestId: 'review-workspace', expectedVersion: null, payload: { workspaceId: null, path: repoDir } } });
  const workspaceId = workspace.json().resourceId as string;
  const change = await app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}/changes`, headers: ownerHeaders,
    payload: { requestId: 'review-change', expectedVersion: null, payload: { title: '审阅变更', goal: '', scope: '', nonGoals: '', criteria } } });
  const changeId = change.json().resourceId as string;
  return { app, dataDir, repoDir, projectId, workspaceId, changeId, ownerHeaders, git, headSha, specContent };
}
async function freeze(app: Awaited<ReturnType<typeof buildApp>>, changeId: string, workspaceId: string, ownerHeaders: Record<string, string>, expectedVersion: number, specContent: string) {
  const frozen = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/baselines`, headers: ownerHeaders,
    payload: { requestId: `freeze-${expectedVersion}`, expectedVersion, payload: { workspaceId, expectedBindingVersion: 1, path: 'spec.md', expectedSha256: createHash('sha256').update(specContent, 'utf8').digest('hex'), selection: '# 验收规格', criterionLinks: [null, null], previousSourceItemId: null } } });
  expect(frozen.statusCode).toBe(201);
  return frozen.json().resourceId as string;
}
async function formalEvidence(app: Awaited<ReturnType<typeof buildApp>>, changeId: string, workspaceId: string, ownerHeaders: Record<string, string>, requestId: string, criterionIndex: 1 | 2, criterionId: string, baselineId: string, headSha: string, attachmentIds: string[] = []) {
  const run = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/executions`, headers: ownerHeaders,
    payload: { requestId: `${requestId}-run`, workspaceId, payload: { method: 'node --test', result: 'passed', claimedCommit: headSha, claimedClean: true } } });
  expect(run.statusCode).toBe(201);
  const evidence = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/evidence`, headers: ownerHeaders,
    payload: { requestId: `${requestId}-ev`, payload: { executionId: run.json().resourceId, criterion: { kind: 'baseline', baselineId, criterionId }, criterionIndex, result: 'passed', actualCommit: headSha, attachmentIds } } });
  expect(evidence.statusCode).toBe(201);
  return evidence.json().resourceId as string;
}

async function reviewingFixture(conditions?: string[]) {
  const fixture = await setup(undefined, conditions, false);
  const { app, changeId, workspaceId, ownerHeaders, headSha, specContent } = fixture;
  const base = '/api/v1/changes/' + changeId;
  const post = (route: string, payload: object) => app.inject({ method: 'POST', url: base + route, headers: ownerHeaders, payload });
  const read = async () => (await app.inject({ url: base + '/review', headers: ownerHeaders })).json();
  const baselineId = await freeze(app, changeId, workspaceId, ownerHeaders, 1, specContent);
  const { criteria } = await read();
  const proposal = await post('/acceptance-proposals', { requestId: 'propose', expectedVersion: 2, payload: { reason: '核对冻结提交' } });
  expect(proposal.statusCode).toBe(201);
  const confirmTarget = async (commit: string) => {
    const target = await post('/acceptance-targets', { requestId: 'target-' + commit, payload: { commit, workspaceId } });
    expect(target.statusCode).toBe(201);
    const confirmed = await post('/acceptance-targets/' + target.json().resourceId + '/confirm', { requestId: 'confirm-' + commit });
    expect(confirmed.statusCode).toBe(200);
  };
  await confirmTarget(headSha);
  return { ...fixture, base, baselineId, criteria, post, read, confirmTarget };
}

async function failedAfterPass() {
  const fixture = await reviewingFixture();
  const { app, changeId, workspaceId, ownerHeaders, criteria, baselineId, headSha, post } = fixture;
  const criterionId = criteria[0].criterionId;
  const earlierPass = await formalEvidence(app, changeId, workspaceId, ownerHeaders, 'before-failure', 1, criterionId, baselineId, headSha);
  const run = await post('/executions', { requestId: 'failed-run', workspaceId,
    payload: { method: 'check', result: 'failed', claimedCommit: headSha, claimedClean: true } });
  expect(run.statusCode, run.body).toBe(201);
  const failure = await post('/evidence', { requestId: 'failed-evidence', payload: { executionId: run.json().resourceId,
    criterion: { kind: 'baseline', baselineId, criterionId }, criterionIndex: 1, result: 'failed', actualCommit: headSha } });
  expect(failure.statusCode, failure.body).toBe(201);
  return { ...fixture, criterionId, earlierPass, failureId: failure.json().resourceId as string };
}

describe('review confirmation and acceptance', () => {
  it('[review.report-replay] does not allow a new import of the identical pre-failure report as a retest', async () => {
    const { post, read, workspaceId, headSha, baselineId } = await reviewingFixture(['[test:sort] 按时间排序', '说明顺序']);
    const collect = async (requestId: string, sha: string, result: 'failed' | 'passed') => {
      const response = await post('/executions', { requestId, workspaceId, payload: { method: 'vitest JSON', result,
        claimedCommit: headSha, claimedClean: true, exitStatus: result === 'passed' ? '0' : '1',
        report: { framework: 'vitest', baselineId, sha256: sha.repeat(64), tests: [{ key: 'sort', file: 'sort.test.ts', result }] } } });
      expect(response.statusCode, response.body).toBe(201);
      return response.json().resourceId;
    };
    await collect('original', 'a', 'passed');
    await collect('failure', 'b', 'failed');
    const reimport = await collect('reimport', 'a', 'passed');
    const review = await read();
    const item = review.criteria[0];
    const dispose = (evidenceId: string) => post('/review/failure-dispositions/preview', {
      requestId: 'dispose-' + evidenceId, expectedVersion: review.snapshot.version, payload: { rows: [{
        criterionId: item.criterionId, failureEvidenceId: item.blockingFailures[0].id, outcome: 'resolved', supportingEvidenceIds: [evidenceId], reason: '已补测',
      }] },
    });
    const stale = await dispose(item.evidence.find((row: { executionId: string }) => row.executionId === reimport).id);
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().code).toBe('SUPPORT_NOT_QUALIFIED');
    const fresh = await collect('retested', 'c', 'passed');
    const support = (await read()).criteria[0].evidence.find((row: { executionId: string }) => row.executionId === fresh);
    expect((await dispose(support.id)).statusCode).toBe(201);
  }, 45000);

  it('[review.cycle] requires explicit reuse for a prior cycle even if the same baseline and commit are selected', async () => {
    const { app, changeId, workspaceId, headSha, ownerHeaders, post, read, baselineId } = await reviewingFixture();
    const before = await read();
    const criterionId = before.criteria[0].criterionId;
    const evidenceId = await formalEvidence(app, changeId, workspaceId, ownerHeaders, 'old-pass', 1, criterionId, baselineId, headSha);
    const executionId = (await read()).criteria[0].evidence[0].executionId;
    const closed = await post('/cancel', { requestId: 'stop', expectedVersion: before.snapshot.version, payload: { reason: '结束本轮' } });
    expect(closed.statusCode, closed.body).toBe(200);
    const reopened = await post('/reopen', { requestId: 'reopen', expectedVersion: closed.json().recordVersion, payload: { reason: '再核对', baselineId } });
    expect(reopened.statusCode, reopened.body).toBe(200);
    const proposal = await post('/acceptance-proposals', { requestId: 'again', expectedVersion: reopened.json().recordVersion, payload: { reason: '再次审阅' } });
    expect(proposal.statusCode, proposal.body).toBe(201);
    const review = await read();
    expect(review.criteria[0].evidence).toMatchObject([{ id: evidenceId, cycle: 1, matchesCycle: false, matchesBaseline: true, matchesTarget: true }]);
    expect(review.gate.gaps[0].reason).toBe('historical_only');
    expect(review.rechecks).toMatchObject([{ previousCycle: 1, status: 'required', evidenceId }]);
    const preview = (mode: string, reuseReason?: string) => post('/review/preview', {
      requestId: 'preview-' + mode + (reuseReason ?? ''), payload: { selections: [{ criterionId, evidenceIds: [evidenceId], mode, reuseReason }] },
    });
    const stale = await preview('new');
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().code).toBe('EVIDENCE_VERSION_MISMATCH');
    const attached = await post('/evidence', { requestId: 'relink', payload: { executionId, result: 'passed',
      criterion: { kind: 'baseline', baselineId, criterionId }, criterionIndex: 1, actualCommit: headSha } });
    expect(attached.statusCode, attached.body).toBe(409);
    expect(attached.json().code).toBe('EXECUTION_CYCLE_MISMATCH');
    expect((await preview('reuse')).statusCode).toBe(400);
    const explicit = await preview('reuse', '同一冻结提交和条件已重新核对');
    expect(explicit.statusCode, explicit.body).toBe(201);
    expect((await read()).snapshot.decisionCount).toBe(0);
  }, 30000);

  it('[review.rebaseline] keeps an undisposed failure when only the other criterion changes', async () => {
    const { app, base, changeId, workspaceId, ownerHeaders, specContent, headSha, post, read, criteria, criterionId, earlierPass, failureId } = await failedAfterPass();
    const before = await read();
    expect(before.criteria[0].blockingFailures).toMatchObject([{ id: failureId }]);
    const continued = await post('/review/continue', { requestId: 'continue', expectedVersion: before.snapshot.version });
    expect(continued.statusCode, continued.body).toBe(200);
    const edited = await app.inject({ method: 'PATCH', url: base, headers: ownerHeaders, payload: {
      requestId: 'edit-other', expectedVersion: continued.json().recordVersion,
      payload: { title: '审阅变更', goal: '', scope: '', nonGoals: '', criteria: ['功能通过', '文档包含安装示例'] },
    } });
    expect(edited.statusCode, edited.body).toBe(200);
    const frozen = await post('/baselines', { requestId: 'adopt', expectedVersion: edited.json().recordVersion, payload: {
      workspaceId, expectedBindingVersion: 1, path: 'spec.md', expectedSha256: createHash('sha256').update(specContent).digest('hex'),
      selection: '# 验收规格', criterionLinks: [criterionId, criteria[1].criterionId], previousSourceItemId: null,
    } });
    expect(frozen.statusCode, frozen.body).toBe(201);
    const proposed = await post('/acceptance-proposals', { requestId: 'review-again', expectedVersion: frozen.json().recordVersion, payload: { reason: '复核文档' } });
    expect(proposed.statusCode, proposed.body).toBe(201);
    const after = await read();
    expect(after.snapshot).toMatchObject({ targetId: before.snapshot.targetId, cycle: before.snapshot.cycle, dispositionCount: 0 });
    expect(after.snapshot.baselineId).not.toBe(before.snapshot.baselineId);
    expect(after.criteria[0].blockingFailures).toMatchObject([{ id: failureId }]);
    expect(after.gate.gaps[0].reason).toBe('blocking_failure');
    const freshPass = await formalEvidence(app, changeId, workspaceId, ownerHeaders, 'after-freeze', 1, criterionId, after.snapshot.baselineId, headSha);
    for (const selection of [
      { mode: 'reuse', evidenceIds: [earlierPass], reuseReason: '功能未改' },
      { mode: 'new', evidenceIds: [freshPass] },
    ]) {
      const preview = await post('/review/preview', { requestId: 'preview-' + selection.mode, payload: { selections: [{ criterionId, ...selection }] } });
      expect(preview.statusCode, preview.body).toBe(409);
      expect(preview.json().code).toBe('BLOCKED_BY_FAILURE');
    }
    expect((await read()).snapshot).toMatchObject({ decisionCount: 0, dispositionCount: 0 });
    const handoff = await post('/handoffs', { requestId: 'pending' });
    const render = await app.inject({ url: '/api/v1/handoffs/' + handoff.json().resourceId + '/render', headers: ownerHeaders });
    expect(render.json().markdown).toContain(failureId);
    expect(render.json().markdown).toContain(before.snapshot.baselineId);
    const dispose = await post('/review/failure-dispositions/preview', { requestId: 'retest', expectedVersion: after.snapshot.version,
      payload: { rows: [{ criterionId, failureEvidenceId: failureId, outcome: 'resolved', supportingEvidenceIds: [freshPass], reason: '新基线复测通过' }] } });
    expect(dispose.statusCode, dispose.body).toBe(201);
    const confirmed = await post('/review/failure-dispositions/confirm', { requestId: 'confirm-retest', payload: { previewId: dispose.json().resourceId } });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    expect((await read()).criteria[0]).toMatchObject({ blockingFailures: [], decision: null,
      dispositions: [{ baselineId: after.snapshot.baselineId, failureEvidenceId: failureId, supportingEvidenceIds: [freshPass] }] });
  }, 30000);

  it('[review.retest] rejects an earlier pass even if its execution is cited again after the failure', async () => {
    const { post, read, earlierPass, failureId, criterionId, baselineId, headSha } = await failedAfterPass();
    const { criteria, snapshot } = await read();
    const executionId = criteria[0].evidence[0].executionId;
    const late = await post('/evidence', { requestId: 'duplicate-old-pass', payload: { executionId,
      criterion: { kind: 'baseline', baselineId, criterionId }, criterionIndex: 1, result: 'passed', actualCommit: headSha } });
    expect(late.statusCode, late.body).toBe(201);
    for (const id of [earlierPass, late.json().resourceId]) {
      const preview = await post('/review/failure-dispositions/preview', { requestId: 'old-' + id, expectedVersion: snapshot.version,
        payload: { rows: [{ criterionId, failureEvidenceId: failureId, outcome: 'resolved', supportingEvidenceIds: [id], reason: '尝试使用旧记录' }] } });
      expect(preview.statusCode, preview.body).toBe(409);
      expect(preview.json().code).toBe('SUPPORT_NOT_QUALIFIED');
    }
    expect((await read()).criteria[0].blockingFailures).toMatchObject([{ id: failureId }]);
  }, 30000);

  it('[review.retest-restore] keeps the retest boundary between two failures across export, restore and clock changes', async () => {
    const { app, ownerHeaders, projectId, changeId, workspaceId, headSha, criterionId, baselineId, failureId, post, read, base } = await failedAfterPass();
    const oldTime = vi.spyOn(Date.prototype, 'toISOString').mockReturnValue('2000-01-01T00:00:00.000Z');
    let retest: string;
    try {
      retest = await formalEvidence(app, changeId, workspaceId, ownerHeaders, 'clock-retest', 1, criterionId, baselineId, headSha);
    } finally { oldTime.mockRestore(); }
    const run = await post('/executions', { requestId: 'again', workspaceId,
      payload: { method: 'check', result: 'failed', claimedCommit: headSha, claimedClean: true } });
    const second = await post('/evidence', { requestId: 'again-ev', payload: { executionId: run.json().resourceId,
      criterion: { kind: 'baseline', baselineId, criterionId }, criterionIndex: 1, result: 'failed', actualCommit: headSha } });
    expect(second.statusCode).toBe(201);
    const exported = await app.inject({ method: 'POST', url: '/api/v1/projects/' + projectId + '/exports', headers: ownerHeaders, payload: { requestId: 'clock-export' } });
    const archive = await app.inject({ url: '/api/v1/exports/' + exported.json().resourceId + '/download', headers: ownerHeaders });
    const dataDir = await mkdtemp(join(tmpdir(), 'specmill-retest-restore-')); dirs.push(dataDir);
    const other = await buildApp({ dataDir, port: 43220, ownerToken: 'owner-token', agentToken: testAgentToken }); apps.push(other);
    const login = await other.inject({ method: 'POST', url: '/api/v1/session', headers, payload: { token: 'owner-token' } });
    const owner = { ...ownerHeaders, cookie: login.headers['set-cookie'] as string };
    const restored = await other.inject({ method: 'POST', url: '/api/v1/restore?requestId=clock-restore',
      headers: { ...owner, 'content-type': 'application/octet-stream' }, payload: archive.rawPayload });
    expect(restored.statusCode, restored.body).toBe(201);
    const expectedVersion = (await read()).snapshot.version;
    const tryResolve = (ids: string[]) => other.inject({ method: 'POST', url: base + '/review/failure-dispositions/preview', headers: owner,
      payload: { requestId: ids.join('-'), expectedVersion, payload: { rows: ids.map(failureEvidenceId => ({
        criterionId, failureEvidenceId, outcome: 'resolved', supportingEvidenceIds: [retest], reason: '核对补测',
      })) } } });
    const mixed = await tryResolve([failureId, second.json().resourceId]);
    expect(mixed.statusCode).toBe(409);
    expect(mixed.json().code).toBe('SUPPORT_NOT_QUALIFIED');
    const correct = await tryResolve([failureId]);
    expect(correct.statusCode, correct.body).toBe(201);
    const confirmed = await other.inject({ method: 'POST', url: base + '/review/failure-dispositions/confirm', headers: owner,
      payload: { requestId: 'confirm-clock', payload: { previewId: correct.json().resourceId } } });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    const review = (await other.inject({ url: base + '/review', headers: owner })).json();
    expect(review.criteria[0].blockingFailures).toMatchObject([{ id: second.json().resourceId }]);
    expect(review.snapshot).toMatchObject({ decisionCount: 0, dispositionCount: 1 });
  }, 30000);

  it('binds waivers and failure disposition previews to the target shown before submission', async () => {
    const { post, read, git, confirmTarget, criteria, baselineId, workspaceId, headSha } = await reviewingFixture();
    const run = await post('/executions', { requestId: 'failed-run', workspaceId,
      payload: { method: 'check', result: 'failed', claimedCommit: headSha, claimedClean: true } });
    expect(run.statusCode).toBe(201);
    const failure = await post('/evidence', { requestId: 'failure', payload: { executionId: run.json().resourceId,
      criterion: { kind: 'baseline', baselineId, criterionId: criteria[0].criterionId }, criterionIndex: 1, result: 'failed', actualCommit: headSha } });
    expect(failure.statusCode).toBe(201);
    const old = (await read()).snapshot;
    git(['commit', '-q', '--allow-empty', '-m', 'second target']);
    await confirmTarget(git(['rev-parse', 'HEAD']).trim());
    const current = (await read()).snapshot;
    expect(current.version).toBe(old.version);
    expect(current.targetId).not.toBe(old.targetId);
    const disposition = { requestId: 'dispose', expectedVersion: old.version, expectedSnapshot: old,
      payload: { rows: [{ criterionId: criteria[0].criterionId, failureEvidenceId: failure.json().resourceId, outcome: 'not_applicable', reason: '与目标无关' }] } };
    const waiver = { requestId: 'waive', expectedVersion: old.version, expectedSnapshot: old,
      payload: { criterionId: criteria[1].criterionId, reason: '仅接受本目标的文档缺口' } };
    const cases = [['/review/failure-dispositions/preview', disposition], ['/review/waive', waiver]] as const;
    for (const [route, body] of cases) {
      const stale = await post(route, body);
      expect(stale.statusCode, stale.body).toBe(409);
      expect(stale.json().code).toBe('REVIEW_CHANGED');
    }
    expect((await read()).snapshot).toEqual(current);
    for (const [route, body] of cases) {
      const command = { ...body, expectedSnapshot: current };
      const saved = await post(route, command);
      expect(saved.statusCode, saved.body).toBe(body === waiver ? 200 : 201);
      expect((await post(route, command)).json().resourceId).toBe(saved.json().resourceId);
      expect((await post(route, body)).json().code).toBe('REQUEST_ID_CONFLICT');
    }
    expect((await read()).snapshot).toMatchObject({ decisionCount: 1, dispositionCount: 0 });
  }, 30000);

  it('rechecks the frozen commit on preview and confirmation after independent recovery', async () => {
    const { app, base, changeId, projectId, repoDir, git, workspaceId, headSha, ownerHeaders, criteria, baselineId, post } = await reviewingFixture();
    const selections: { criterionId: string; mode: 'new'; evidenceIds: string[] }[] = [];
    for (const index of [1, 2] as const) {
      const criterionId = criteria[index - 1].criterionId;
      const evidence = await formalEvidence(app, changeId, workspaceId, ownerHeaders, 'pass-' + index, index, criterionId, baselineId, headSha);
      selections.push({ criterionId, mode: 'new', evidenceIds: [evidence] });
    }
    const initial = await post('/review/preview', { requestId: 'before-export', payload: { selections } });
    expect(initial.statusCode).toBe(201);
    const project = '/api/v1/projects/' + projectId;
    const exported = await app.inject({ method: 'POST', url: project + '/exports', headers: ownerHeaders, payload: { requestId: 'export' } });
    const archive = await app.inject({ url: '/api/v1/exports/' + exported.json().resourceId + '/download', headers: ownerHeaders });
    expect(archive.statusCode).toBe(200);
    const dataDir = await mkdtemp(join(tmpdir(), 'specmill-restore-review-')); dirs.push(dataDir);
    const restored = await buildApp({ dataDir, port: 43220, ownerToken: 'owner-token', agentToken: testAgentToken }); apps.push(restored);
    const login = await restored.inject({ method: 'POST', url: '/api/v1/session', headers, payload: { token: 'owner-token' } });
    const owner = { ...headers, cookie: login.headers['set-cookie'] as string, 'x-specmill-request': '1' };
    const imported = await restored.inject({ method: 'POST', url: '/api/v1/restore?requestId=restore',
      headers: { ...owner, 'content-type': 'application/octet-stream' }, payload: archive.rawPayload });
    expect(imported.statusCode).toBe(201);
    const review = async () => (await restored.inject({ url: base + '/review', headers: owner })).json();
    const preview = () => restored.inject({ method: 'POST', url: base + '/review/preview', headers: owner,
      payload: { requestId: 'after-import', payload: { selections } } });
    const confirm = (previewId: string) => restored.inject({ method: 'POST', url: base + '/review/confirm', headers: owner,
      payload: { requestId: 'complete', payload: { previewId, complete: true } } });
    async function blocked(code: string) {
      for (const response of [await preview(), await confirm(initial.json().resourceId)]) {
        expect(response.statusCode, response.body).toBe(409);
        expect(response.json().code).toBe(code);
      }
      expect(await review()).toMatchObject({ accepted: false, snapshot: { decisionCount: 0 } });
      expect((await restored.inject({ url: base + '/handoffs', headers: owner })).json().snapshots).toEqual([]);
    }
    await blocked('WORKSPACE_CHANGED');
    const replay = await restored.inject({ method: 'POST', url: base + '/review/preview', headers: owner,
      payload: { requestId: 'before-export', payload: { selections } } });
    expect(replay.statusCode).toBe(201);
    expect(replay.json()).toMatchObject({ resourceId: initial.json().resourceId, stale: true, gate: { canComplete: false } });
    const copy = await mkdtemp(join(tmpdir(), 'specmill-review-copy-')); dirs.push(copy);
    git(['-C', copy, 'init', '-q']);
    git(['-C', copy, 'commit', '-q', '--allow-empty', '-m', 'unrelated HEAD']);
    const rebind = async (expectedVersion: number) => {
      const response = await restored.inject({ method: 'POST', url: project + '/workspaces', headers: owner,
        payload: { requestId: 'bind-' + expectedVersion, expectedVersion, payload: { workspaceId, path: copy } } });
      expect(response.statusCode, response.body).toBe(200);
    };
    await rebind(1);
    await blocked('COMMIT_UNVERIFIABLE');
    // The recovered repository contains the target, but neither HEAD nor the dirty files match it.
    git(['-C', copy, 'fetch', '-q', repoDir, 'HEAD']);
    await writeFile(join(copy, 'local.txt'), '未采用的本机文件');
    const verify = workspaceGit.containsCommits;
    const spy = vi.spyOn(workspaceGit, 'containsCommits');
    try {
      spy.mockImplementationOnce(async (...args) => { const result = await verify(...args); await rebind(2); return result; });
      expect((await preview()).json().code).toBe('WORKSPACE_CHANGED');
      const ready = await preview();
      expect(ready.statusCode, ready.body).toBe(201);
      expect(ready.json().gate.canComplete).toBe(true);
      spy.mockImplementationOnce(async (...args) => { const result = await verify(...args); await rebind(3); return result; });
      expect((await confirm(ready.json().resourceId)).json().code).toBe('WORKSPACE_CHANGED');
      expect((await review()).snapshot.decisionCount).toBe(0);
      const accepted = await confirm(ready.json().resourceId);
      expect(accepted.statusCode, accepted.body).toBe(200);
      expect(await review()).toMatchObject({ accepted: true, snapshot: { decisionCount: 2 } });
      spy.mockClear();
      expect((await confirm(ready.json().resourceId)).json()).toEqual(accepted.json());
      expect(spy).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); }
  }, 45000);

  it('only clears a failure for the target that was explicitly dispositioned', async () => {
    const { app, dataDir, projectId, workspaceId, changeId, ownerHeaders, headSha, specContent } = await setup();
    const baselineId = await freeze(app, changeId, workspaceId, ownerHeaders, 1, specContent);
    const criteria = (await app.inject({ url: `/api/v1/changes/${changeId}/baselines/${baselineId}`, headers: ownerHeaders })).json().criteria as { id: string }[];
    const run = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/executions`, headers: ownerHeaders, payload: { requestId: 'target-disposition-run', workspaceId, payload: { method: 'check', result: 'failed', claimedCommit: headSha, claimedClean: true } } });
    expect(run.statusCode).toBe(201);
    const failure = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/evidence`, headers: ownerHeaders, payload: { requestId: 'target-disposition-failure', payload: { executionId: run.json().resourceId, criterion: { kind: 'baseline', baselineId, criterionId: criteria[0].id }, criterionIndex: 1, result: 'failed', actualCommit: headSha } } });
    expect(failure.statusCode).toBe(201);
    const createTarget = (requestId: string) => app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: ownerHeaders, payload: { requestId, payload: { commit: headSha } } });
    const first = await createTarget('target-disposition-first');
    expect(first.statusCode).toBe(201);
    const proposal = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-proposals`, headers: ownerHeaders, payload: { requestId: 'target-disposition-proposal', expectedVersion: 2, payload: { reason: '审阅', targetId: first.json().resourceId } } });
    expect(proposal.statusCode).toBe(201);
    const confirmTarget = (id: string, requestId: string) => app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets/${id}/confirm`, headers: ownerHeaders, payload: { requestId } });
    expect((await confirmTarget(first.json().resourceId, 'target-disposition-confirm-first')).statusCode).toBe(200);
    const dispose = async (version: number, suffix: string) => {
      const preview = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/failure-dispositions/preview`, headers: ownerHeaders, payload: { requestId: `target-disposition-preview-${suffix}`, expectedVersion: version, payload: { rows: [{ criterionId: criteria[0].id, failureEvidenceId: failure.json().resourceId, outcome: 'not_applicable', reason: '核对后不适用' }] } } });
      expect(preview.statusCode).toBe(201);
      return app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/failure-dispositions/confirm`, headers: ownerHeaders, payload: { requestId: `target-disposition-commit-${suffix}`, payload: { previewId: preview.json().resourceId } } });
    };
    const capture = async (requestId: string) => {
      const created = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/handoffs`, headers: ownerHeaders, payload: { requestId } });
      expect(created.statusCode).toBe(201);
      const url = `/api/v1/handoffs/${created.json().resourceId}`;
      const snapshot = (await app.inject({ url, headers: ownerHeaders })).json();
      const render = async () => (await app.inject({ url: url + '/render', headers: ownerHeaders })).json();
      return { snapshot, render };
    };
    const before = await capture('handoff-before-disposition');
    const rendered = await before.render();
    expect(rendered.markdown).toContain(before.snapshot.criteria[0].text);
    expect(rendered.markdown).not.toContain('[object Object]');
    expect(before.snapshot.acceptance).toMatchObject({
      target: { id: first.json().resourceId, commitSha: headSha },
      openFailureIds: [failure.json().resourceId],
      evidence: [expect.objectContaining({ id: failure.json().resourceId, executionId: run.json().resourceId,
        actualCommit: headSha, criterionId: criteria[0].id, result: 'failed' })],
    });
    expect(rendered.markdown).toContain(headSha);
    expect(rendered.markdown).toContain(failure.json().resourceId);
    const firstDisposition = await dispose(3, 'first');
    expect(firstDisposition.statusCode).toBe(200);
    const passId = await formalEvidence(app, changeId, workspaceId, ownerHeaders, 'handoff-passing', 2, criteria[1].id, baselineId, headSha);
    const review = async () => (await app.inject({ url: `/api/v1/changes/${changeId}/review`, headers: ownerHeaders })).json();
    expect((await review()).criteria[0].blockingFailures).toHaveLength(0);
    const after = await capture('handoff-after-disposition');
    expect(after.snapshot.acceptance.openFailureIds).toEqual([]);
    expect((await after.render()).markdown).toContain(passId);
    expect(rendered.markdown).not.toContain(passId);
    expect(await before.render()).toEqual(rendered);
    const second = await createTarget('target-disposition-second');
    expect(second.statusCode).toBe(201);
    expect((await confirmTarget(second.json().resourceId, 'target-disposition-confirm-second')).statusCode).toBe(200);
    const changed = await review();
    expect(changed.criteria[0].blockingFailures.map((item: { id: string }) => item.id)).toContain(failure.json().resourceId);
    expect(changed.criteria[0].dispositions[0].targetId).toBe(first.json().resourceId);
    const switched = await capture('handoff-after-target-change');
    expect(switched.snapshot.acceptance.target.id).toBe(second.json().resourceId);
    expect(switched.snapshot.acceptance.openFailureIds).toEqual([failure.json().resourceId]);
    const secondDisposition = await dispose(firstDisposition.json().recordVersion, 'second');
    expect(secondDisposition.statusCode).toBe(200);
    const resolved = await review();
    expect(resolved.criteria[0].blockingFailures).toHaveLength(0);
    expect(resolved.criteria[0].dispositions.map((item: { targetId: string }) => item.targetId)).toEqual(expect.arrayContaining([first.json().resourceId, second.json().resourceId]));
    const exported = await app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}/exports`, headers: ownerHeaders, payload: { requestId: 'disposition-legacy-export' } });
    const archive = await app.inject({ url: `/api/v1/exports/${exported.json().resourceId}/download`, headers: ownerHeaders });
    const entries = parseZip(archive.rawPayload, () => true);
    const records = JSON.parse(entries.get('records.json')!.toString()) as {
      failureDispositions: Record<string, unknown>[]; handoffSnapshots: { id: string; content_json: string }[];
    };
    for (const row of records.failureDispositions) delete row.target_id;
    // Older snapshots may contain structured frozen criteria or plain text and no acceptance summary.
    for (const row of records.handoffSnapshots) {
      if (row.id === switched.snapshot.snapshotId) continue;
      const legacy = JSON.parse(row.content_json);
      delete legacy.acceptance;
      if (row.id === after.snapshot.snapshotId) legacy.criteria = legacy.criteria.map((criterion: { text: string }) => criterion.text);
      row.content_json = JSON.stringify(legacy);
    }
    const bytes = Buffer.from(JSON.stringify(records));
    const manifest = JSON.parse(entries.get('manifest.json')!.toString()) as { schemaVersion: number; files: { path: string; sha256: string; size: number }[] };
    manifest.schemaVersion = 17;
    const file = manifest.files.find(item => item.path === 'records.json')!;
    file.sha256 = createHash('sha256').update(bytes).digest('hex'); file.size = bytes.length;
    entries.set('records.json', bytes); entries.set('manifest.json', Buffer.from(JSON.stringify(manifest)));
    const restoreDir = await mkdtemp(join(tmpdir(), 'specmill-disposition-v17-')); dirs.push(restoreDir);
    const restoredApp = await buildApp({ dataDir: restoreDir, port: 43221, ownerToken: 'owner-token', agentToken: testAgentToken }); apps.push(restoredApp);
    const base = { host: '127.0.0.1:43221', origin: 'http://127.0.0.1:43221' };
    const login = await restoredApp.inject({ method: 'POST', url: '/api/v1/session', headers: base, payload: { token: 'owner-token' } });
    const restoredOwner = { ...base, cookie: login.headers['set-cookie'] as string, 'x-specmill-request': '1' };
    const imported = await restoredApp.inject({ method: 'POST', url: '/api/v1/restore?requestId=disposition-legacy-restore', headers: { ...restoredOwner, 'content-type': 'application/octet-stream' }, payload: buildZip([...entries].map(([name, data]) => ({ name, data }))) });
    expect(imported.statusCode).toBe(201);
    const restoredRender = async (id: string) => (await restoredApp.inject({ url: `/api/v1/handoffs/${id}/render`, headers: restoredOwner })).json();
    for (const snapshot of [before.snapshot, after.snapshot]) {
      const { markdown } = await restoredRender(snapshot.snapshotId);
      expect(markdown).toContain(before.snapshot.criteria[0].text);
      expect(markdown).not.toContain('[object Object]');
      expect(markdown).not.toContain('## 验收进展');
    }
    expect(await restoredRender(switched.snapshot.snapshotId)).toEqual(await switched.render());
    const legacyReview = (await restoredApp.inject({ url: `/api/v1/changes/${changeId}/review`, headers: restoredOwner })).json();
    expect(legacyReview.criteria[0].blockingFailures).toHaveLength(1);
    expect(legacyReview.criteria[0].dispositions.every((item: { targetId: string | null }) => item.targetId === null)).toBe(true);
    await app.close(); apps.splice(apps.indexOf(app), 1);
    const db = new Database(join(dataDir, 'specmill.db'));
    db.exec('DROP TABLE restore_receipts; ALTER TABLE failure_dispositions DROP COLUMN target_id; PRAGMA user_version = 17');
    db.close();
    const restarted = await buildApp({ dataDir, port: 43220, ownerToken: 'owner-token', agentToken: testAgentToken }); apps.push(restarted);
    expect((await readdir(join(dataDir, 'backups'))).some(name => name.startsWith('before-schema-18-'))).toBe(true);
    const renewed = await restarted.inject({ method: 'POST', url: '/api/v1/session', headers, payload: { token: 'owner-token' } });
    const renewedOwner = { ...headers, cookie: renewed.headers['set-cookie'] as string, 'x-specmill-request': '1' };
    const migrated = (await restarted.inject({ url: `/api/v1/changes/${changeId}/review`, headers: renewedOwner })).json();
    expect(migrated.criteria[0].blockingFailures).toHaveLength(1);
    expect(migrated.criteria[0].dispositions.every((item: { targetId: string | null }) => item.targetId === null)).toBe(true);
  }, 30000);
  it('uses confirmation order even when the clock stays still or moves backwards', async () => {
    const { app, projectId, workspaceId, changeId, ownerHeaders, headSha, specContent } = await setup();
    await freeze(app, changeId, workspaceId, ownerHeaders, 1, specContent);
    const targets = [];
    for (let i = 0; i < 3; i++) {
      const result = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: ownerHeaders, payload: { requestId: `order-target-${i}`, payload: { commit: headSha } } });
      expect(result.statusCode).toBe(201); targets.push(result.json().resourceId as string);
    }
    expect((await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-proposals`, headers: ownerHeaders, payload: { requestId: 'order-proposal', expectedVersion: 2, payload: { reason: '审阅', targetId: targets[0] } } })).statusCode).toBe(201);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (const [index, time] of ['2026-11-15T00:00:00.000Z', '2026-11-15T00:00:00.000Z', '2026-11-14T00:00:00.000Z'].entries()) {
        vi.setSystemTime(new Date(time));
        const result = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets/${targets[index]}/confirm`, headers: ownerHeaders, payload: { requestId: `order-confirm-${index}` } });
        expect(result.statusCode).toBe(200);
        const review = await app.inject({ url: `/api/v1/changes/${changeId}/review`, headers: ownerHeaders });
        expect(review.statusCode).toBe(200);
        expect(review.json().context.target.id).toBe(targets[index]);
      }
    } finally { vi.useRealTimers(); }
    const exported = await app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}/exports`, headers: agentHeaders, payload: { requestId: 'order-export' } });
    expect(exported.statusCode).toBe(201);
    const archive = await app.inject({ url: `/api/v1/exports/${exported.json().resourceId}/download`, headers: ownerHeaders });
    expect(archive.statusCode).toBe(200);
    const restoreDir = await mkdtemp(join(tmpdir(), 'specmill-order-restore-')); dirs.push(restoreDir);
    const restoredApp = await buildApp({ dataDir: restoreDir, port: 43221, ownerToken: 'owner-token', agentToken: testAgentToken }); apps.push(restoredApp);
    const base = { host: '127.0.0.1:43221', origin: 'http://127.0.0.1:43221' };
    const login = await restoredApp.inject({ method: 'POST', url: '/api/v1/session', headers: base, payload: { token: 'owner-token' } });
    const owner = { ...base, cookie: login.headers['set-cookie'] as string, 'x-specmill-request': '1' };
    const restored = await restoredApp.inject({ method: 'POST', url: '/api/v1/restore?requestId=order-restore', headers: { ...owner, 'content-type': 'application/octet-stream' }, payload: archive.rawPayload });
    expect(restored.statusCode).toBe(201);
    const review = await restoredApp.inject({ url: `/api/v1/changes/${changeId}/review`, headers: owner });
    expect(review.statusCode).toBe(200);
    expect(review.json().context.target.id).toBe(targets[2]);
  }, 30000);
  it('requires a new confirmation for ambiguous v16 targets without rewriting historical receipts', async () => {
    const { app, dataDir, workspaceId, changeId, ownerHeaders, headSha, specContent } = await setup();
    await freeze(app, changeId, workspaceId, ownerHeaders, 1, specContent);
    const targets: string[] = [];
    for (let i = 0; i < 2; i++) {
      const result = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: ownerHeaders, payload: { requestId: `legacy-order-target-${i}`, payload: { commit: headSha } } });
      expect(result.statusCode).toBe(201); targets.push(result.json().resourceId);
    }
    expect((await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-proposals`, headers: ownerHeaders, payload: { requestId: 'legacy-order-proposal', expectedVersion: 2, payload: { reason: '审阅', targetId: targets[0] } } })).statusCode).toBe(201);
    const receipts = [];
    for (const [index, id] of targets.entries()) {
      const response = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets/${id}/confirm`, headers: ownerHeaders, payload: { requestId: `legacy-order-confirm-${index}` } });
      expect(response.statusCode).toBe(200); receipts.push(response.json());
    }
    const projectId = (await app.inject({ url: `/api/v1/changes/${changeId}`, headers: ownerHeaders })).json().projectId as string;
    const exported = await app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}/exports`, headers: agentHeaders, payload: { requestId: 'legacy-order-export' } });
    expect(exported.statusCode).toBe(201);
    const zip = await app.inject({ url: `/api/v1/exports/${exported.json().resourceId}/download`, headers: ownerHeaders });
    expect(zip.statusCode).toBe(200);
    const entries = parseZip(zip.rawPayload, () => true);
    const records = JSON.parse(entries.get('records.json')!.toString()) as { acceptanceTargets: Record<string, unknown>[]; failureDispositions: Record<string, unknown>[] };
    for (const row of records.acceptanceTargets) delete row.confirmation_order;
    for (const row of records.failureDispositions) delete row.target_id;
    const oldRecords = Buffer.from(JSON.stringify(records));
    const manifest = JSON.parse(entries.get('manifest.json')!.toString()) as { schemaVersion: number; files: { path: string; sha256: string; size: number }[] };
    manifest.schemaVersion = 16;
    const file = manifest.files.find(item => item.path === 'records.json')!;
    file.sha256 = createHash('sha256').update(oldRecords).digest('hex'); file.size = oldRecords.length;
    entries.set('records.json', oldRecords); entries.set('manifest.json', Buffer.from(JSON.stringify(manifest)));
    const legacyZip = buildZip([...entries].map(([name, data]) => ({ name, data })));
    await app.close(); apps.splice(apps.indexOf(app), 1);
    const old = new Database(join(dataDir, 'specmill.db'));
    try { old.exec('DROP TABLE restore_receipts; ALTER TABLE failure_dispositions DROP COLUMN target_id; DROP INDEX target_confirmation_order; ALTER TABLE acceptance_targets DROP COLUMN confirmation_order; PRAGMA user_version = 16'); } finally { old.close(); }
    const restarted = await buildApp({ dataDir, port: 43220, ownerToken: 'owner-token', agentToken: testAgentToken }); apps.push(restarted);
    await restarted.listen({ host: '127.0.0.1', port: 43220 });
    const login = await restarted.inject({ method: 'POST', url: '/api/v1/session', headers, payload: { token: 'owner-token' } });
    const owner = { ...headers, cookie: login.headers['set-cookie'] as string, 'x-specmill-request': '1' };
    expect((await readdir(join(dataDir, 'backups'))).some(name => name.startsWith('before-schema-17-'))).toBe(true);
    const before = (await restarted.inject({ url: `/api/v1/changes/${changeId}/review`, headers: owner })).json();
    expect(before.context.target).toBeNull();
    expect(before.context.targetOrderUncertain).toBe(true);
    const preview = await restarted.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/preview`, headers: owner, payload: { requestId: 'legacy-order-preview', payload: { selections: [] } } });
    expect(preview.statusCode).toBe(409); expect(preview.json().code).toBe('TARGET_REQUIRED');
    for (const [index, receipt] of receipts.entries()) expect((await restarted.inject({ url: `/api/v1/receipts/legacy-order-confirm-${index}`, headers: owner })).json()).toEqual(receipt);
    const candidate = await restarted.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: owner, payload: { requestId: 'legacy-order-new-target', payload: { commit: headSha, workspaceId } } });
    expect(candidate.statusCode).toBe(201); expect(targets).not.toContain(candidate.json().resourceId);
    expect((await restarted.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets/${candidate.json().resourceId}/confirm`, headers: owner, payload: { requestId: 'legacy-order-new-confirm', expectedBindingVersion: 1 } })).statusCode).toBe(200);
    expect((await restarted.inject({ url: `/api/v1/changes/${changeId}/review`, headers: owner })).json().context.target.id).toBe(candidate.json().resourceId);
    const restoreDir = await mkdtemp(join(tmpdir(), 'specmill-legacy-order-restore-')); dirs.push(restoreDir);
    const restoredApp = await buildApp({ dataDir: restoreDir, port: 43221, ownerToken: 'owner-token', agentToken: testAgentToken }); apps.push(restoredApp);
    const restoreBase = { host: '127.0.0.1:43221', origin: 'http://127.0.0.1:43221' };
    const restoreLogin = await restoredApp.inject({ method: 'POST', url: '/api/v1/session', headers: restoreBase, payload: { token: 'owner-token' } });
    const restoreOwner = { ...restoreBase, cookie: restoreLogin.headers['set-cookie'] as string, 'x-specmill-request': '1' };
    const forgedEntries = parseZip(zip.rawPayload, () => true);
    const forgedRecords = JSON.parse(forgedEntries.get('records.json')!.toString()) as { acceptanceTargets: { confirmation_order: number | null }[] };
    forgedRecords.acceptanceTargets[1].confirmation_order = forgedRecords.acceptanceTargets[0].confirmation_order;
    const forgedBytes = Buffer.from(JSON.stringify(forgedRecords));
    const forgedManifest = JSON.parse(forgedEntries.get('manifest.json')!.toString()) as { files: { path: string; sha256: string; size: number }[] };
    const forgedFile = forgedManifest.files.find(item => item.path === 'records.json')!;
    forgedFile.sha256 = createHash('sha256').update(forgedBytes).digest('hex'); forgedFile.size = forgedBytes.length;
    forgedEntries.set('records.json', forgedBytes); forgedEntries.set('manifest.json', Buffer.from(JSON.stringify(forgedManifest)));
    const rejected = await restoredApp.inject({ method: 'POST', url: '/api/v1/restore?requestId=duplicate-order-restore', headers: { ...restoreOwner, 'content-type': 'application/octet-stream' }, payload: buildZip([...forgedEntries].map(([name, data]) => ({ name, data }))) });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.json().code).toBe('INVALID_PACKAGE');
    expect((await restoredApp.inject({ url: `/api/v1/changes/${changeId}`, headers: restoreOwner })).statusCode).toBe(404);
    forgedRecords.acceptanceTargets[1].confirmation_order = 42;
    const gapBytes = Buffer.from(JSON.stringify(forgedRecords));
    forgedFile.sha256 = createHash('sha256').update(gapBytes).digest('hex'); forgedFile.size = gapBytes.length;
    forgedEntries.set('records.json', gapBytes); forgedEntries.set('manifest.json', Buffer.from(JSON.stringify(forgedManifest)));
    const gap = await restoredApp.inject({ method: 'POST', url: '/api/v1/restore?requestId=gap-order-restore', headers: { ...restoreOwner, 'content-type': 'application/octet-stream' }, payload: buildZip([...forgedEntries].map(([name, data]) => ({ name, data }))) });
    expect(gap.statusCode).toBe(400); expect(gap.json().code).toBe('INVALID_PACKAGE');
    const forgedLegacyEntries = parseZip(legacyZip, () => true);
    const forgedLegacy = JSON.parse(forgedLegacyEntries.get('records.json')!.toString()) as { acceptanceTargets: Record<string, unknown>[] };
    forgedLegacy.acceptanceTargets[0].confirmation_order = 1;
    const forgedLegacyBytes = Buffer.from(JSON.stringify(forgedLegacy));
    const forgedLegacyManifest = JSON.parse(forgedLegacyEntries.get('manifest.json')!.toString()) as { files: { path: string; sha256: string; size: number }[] };
    const forgedLegacyFile = forgedLegacyManifest.files.find(item => item.path === 'records.json')!;
    forgedLegacyFile.sha256 = createHash('sha256').update(forgedLegacyBytes).digest('hex'); forgedLegacyFile.size = forgedLegacyBytes.length;
    forgedLegacyEntries.set('records.json', forgedLegacyBytes); forgedLegacyEntries.set('manifest.json', Buffer.from(JSON.stringify(forgedLegacyManifest)));
    const forgedOld = await restoredApp.inject({ method: 'POST', url: '/api/v1/restore?requestId=forged-v16-order', headers: { ...restoreOwner, 'content-type': 'application/octet-stream' }, payload: buildZip([...forgedLegacyEntries].map(([name, data]) => ({ name, data }))) });
    expect(forgedOld.statusCode).toBe(400); expect(forgedOld.json().code).toBe('INVALID_PACKAGE');
    const restored = await restoredApp.inject({ method: 'POST', url: '/api/v1/restore?requestId=legacy-order-restore', headers: { ...restoreOwner, 'content-type': 'application/octet-stream' }, payload: legacyZip });
    expect(restored.statusCode).toBe(201);
    const restoredReview = (await restoredApp.inject({ url: `/api/v1/changes/${changeId}/review`, headers: restoreOwner })).json();
    expect(restoredReview.context.target).toBeNull();
    expect(restoredReview.context.targetOrderUncertain).toBe(true);
    for (const [index, receipt] of receipts.entries()) expect((await restoredApp.inject({ url: `/api/v1/receipts/legacy-order-confirm-${index}`, headers: restoreOwner })).json()).toEqual(receipt);
  }, 30000);
  it('rolls back the schema upgrade if the new index cannot be created', async () => {
    const { app, dataDir } = await setup();
    await app.close(); apps.splice(apps.indexOf(app), 1);
    const old = new Database(join(dataDir, 'specmill.db'));
    try { old.exec('DROP TABLE restore_receipts; ALTER TABLE failure_dispositions DROP COLUMN target_id; DROP INDEX target_confirmation_order; ALTER TABLE acceptance_targets DROP COLUMN confirmation_order; CREATE INDEX target_confirmation_order ON acceptance_targets(change_id); PRAGMA user_version = 16'); } finally { old.close(); }
    await expect(buildApp({ dataDir, port: 43220, ownerToken: 'owner-token', agentToken: testAgentToken })).rejects.toThrow();
    const db = new Database(join(dataDir, 'specmill.db'));
    try {
      expect(db.pragma('user_version', { simple: true })).toBe(16);
      expect((db.pragma('table_info(acceptance_targets)') as { name: string }[]).some(column => column.name === 'confirmation_order')).toBe(false);
    } finally { db.close(); }
    expect((await readdir(join(dataDir, 'backups'))).some(name => name.startsWith('before-schema-17-'))).toBe(true);
  }, 30000);
  it('preserves accepted historical decisions when v16 target order is ambiguous', async () => {
    const { app, dataDir, projectId, workspaceId, changeId, ownerHeaders, headSha, specContent } = await setup(undefined, undefined, false);
    const baselineId = await freeze(app, changeId, workspaceId, ownerHeaders, 1, specContent);
    const criteria = (await app.inject({ url: `/api/v1/changes/${changeId}/baselines/${baselineId}`, headers: ownerHeaders })).json().criteria as { id: string }[];
    const targets: string[] = [];
    for (let index = 0; index < 2; index++) {
      const target = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: ownerHeaders, payload: { requestId: `accepted-legacy-target-${index}`, payload: { commit: headSha } } });
      expect(target.statusCode).toBe(201); targets.push(target.json().resourceId);
    }
    expect((await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-proposals`, headers: ownerHeaders, payload: { requestId: 'accepted-legacy-proposal', expectedVersion: 2, payload: { reason: '审阅', targetId: targets[0] } } })).statusCode).toBe(201);
    for (const [index, id] of targets.entries()) expect((await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets/${id}/confirm`, headers: ownerHeaders, payload: { requestId: `accepted-legacy-confirm-${index}` } })).statusCode).toBe(200);
    let version = 3;
    for (const [index, criterion] of criteria.entries()) {
      const waiver = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/waive`, headers: ownerHeaders, payload: { requestId: `accepted-legacy-waive-${index}`, expectedVersion: version, payload: { criterionId: criterion.id, reason: '接受历史风险', failureEvidenceIds: [] } } });
      expect(waiver.statusCode).toBe(200); version = waiver.json().recordVersion;
    }
    const preview = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/preview`, headers: ownerHeaders, payload: { requestId: 'accepted-legacy-preview', payload: { selections: [] } } });
    expect(preview.statusCode).toBe(201);
    const accepted = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/confirm`, headers: ownerHeaders, payload: { requestId: 'accepted-legacy-final', payload: { previewId: preview.json().resourceId, complete: true } } });
    expect(accepted.statusCode).toBe(200);
    const before = (await app.inject({ url: `/api/v1/changes/${changeId}/review`, headers: ownerHeaders })).json();
    expect(before.accepted).toBe(true);
    await app.close(); apps.splice(apps.indexOf(app), 1);
    const old = new Database(join(dataDir, 'specmill.db'));
    try { old.exec('DROP TABLE restore_receipts; ALTER TABLE failure_dispositions DROP COLUMN target_id; DROP INDEX target_confirmation_order; ALTER TABLE acceptance_targets DROP COLUMN confirmation_order; PRAGMA user_version = 16'); } finally { old.close(); }
    const restarted = await buildApp({ dataDir, port: 43220, ownerToken: 'owner-token', agentToken: testAgentToken }); apps.push(restarted);
    const login = await restarted.inject({ method: 'POST', url: '/api/v1/session', headers, payload: { token: 'owner-token' } });
    const owner = { ...headers, cookie: login.headers['set-cookie'] as string, 'x-specmill-request': '1' };
    const after = (await restarted.inject({ url: `/api/v1/changes/${changeId}/review`, headers: owner })).json();
    expect(after.accepted).toBe(true);
    expect(after.context.target).toBeNull();
    expect(after.context.targetOrderUncertain).toBe(true);
    expect(after.criteria.map((item: { decision: unknown }) => item.decision)).toEqual(before.criteria.map((item: { decision: unknown }) => item.decision));
    const list = await restarted.inject({ url: `/api/v1/projects/${projectId}/changes`, headers: owner });
    expect(list.json().changes[0].flow.acceptedWaivers).toBe(2);
    const acceptedReceipt = accepted.json();
    expect((await restarted.inject({ url: '/api/v1/receipts/accepted-legacy-final', headers: owner })).json()).toEqual({ requestId: acceptedReceipt.requestId, resourceId: acceptedReceipt.resourceId, recordVersion: acceptedReceipt.recordVersion, committedAt: acceptedReceipt.committedAt });
  }, 30000);
  it('rejects ambiguous historical receipt identifiers instead of returning the wrong operation', async () => {
    const { app, dataDir, projectId, ownerHeaders } = await setup();
    const uploaded = await app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}/attachments?requestId=old-attachment&filename=log.txt`, headers: { ...ownerHeaders, 'content-type': 'application/octet-stream' }, payload: Buffer.from('legacy collision') });
    expect(uploaded.statusCode).toBe(201);
    await app.close(); apps.splice(apps.indexOf(app), 1);
    const db = new Database(join(dataDir, 'specmill.db'));
    try { db.prepare('UPDATE attachment_requests SET request_id = ? WHERE request_id = ?').run('review-project', 'old-attachment'); } finally { db.close(); }
    const restarted = await buildApp({ dataDir, port: 43220, ownerToken: 'owner-token', agentToken: testAgentToken }); apps.push(restarted);
    const response = await restarted.inject({ url: '/api/v1/receipts/review-project', headers: agentHeaders });
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe('REQUEST_ID_CONFLICT');
    expect(response.json()).not.toHaveProperty('resourceId');
    const ordinary = await restarted.inject({ url: '/api/v1/receipts/review-change', headers: agentHeaders });
    expect(ordinary.statusCode).toBe(200);
  }, 30000);
  it('finds durable receipts for evidence and review commands after restart', async () => {
    const { app, dataDir, projectId, workspaceId, changeId, ownerHeaders, headSha, specContent } = await setup();
    const baselineId = await freeze(app, changeId, workspaceId, ownerHeaders, 1, specContent);
    const criteria = (await app.inject({ url: `/api/v1/changes/${changeId}/baselines/${baselineId}`, headers: ownerHeaders })).json().criteria as { id: string }[];
    const attachment = await app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}/attachments?requestId=lookup-attachment&filename=log.txt`, headers: { ...ownerHeaders, 'content-type': 'application/octet-stream' }, payload: Buffer.from('receipt evidence') });
    expect(attachment.statusCode).toBe(201);
    const run = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/executions`, headers: ownerHeaders, payload: { requestId: 'lookup-run', workspaceId, payload: { method: 'check', result: 'passed', claimedCommit: headSha, claimedClean: true } } });
    expect(run.statusCode).toBe(201);
    const evidence = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/evidence`, headers: ownerHeaders, payload: { requestId: 'lookup-evidence', payload: { executionId: run.json().resourceId, criterion: { kind: 'baseline', baselineId, criterionId: criteria[0].id }, criterionIndex: 1, result: 'passed', actualCommit: headSha, attachmentIds: [attachment.json().resourceId] } } });
    expect(evidence.statusCode).toBe(201);
    const handoff = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/handoffs`, headers: ownerHeaders, payload: { requestId: 'lookup-handoff' } });
    expect(handoff.statusCode).toBe(201);
    const target = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: ownerHeaders, payload: { requestId: 'lookup-target', payload: { commit: headSha } } });
    expect(target.statusCode).toBe(201);
    const proposal = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-proposals`, headers: ownerHeaders, payload: { requestId: 'lookup-proposal', expectedVersion: 2, payload: { reason: '审阅', targetId: target.json().resourceId } } });
    expect(proposal.statusCode).toBe(201);
    const confirmation = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets/${target.json().resourceId}/confirm`, headers: ownerHeaders, payload: { requestId: 'lookup-target-confirm', expectedBindingVersion: 1 } });
    expect(confirmation.statusCode).toBe(200);
    const preview = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/preview`, headers: ownerHeaders, payload: { requestId: 'lookup-preview', payload: { selections: [{ criterionId: criteria[0].id, mode: 'new', evidenceIds: [evidence.json().resourceId] }] } } });
    expect(preview.statusCode).toBe(201);
    const decision = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/confirm`, headers: ownerHeaders, payload: { requestId: 'lookup-decision', payload: { previewId: preview.json().resourceId, complete: false } } });
    expect(decision.statusCode).toBe(200);
    const expected = [attachment, run, evidence, handoff, target, proposal, preview, decision].map(response => response.json() as { requestId: string; resourceId: string; recordVersion: number; committedAt: string });
    await app.close(); apps.splice(apps.indexOf(app), 1);
    const restarted = await buildApp({ dataDir, port: 43220, ownerToken: 'owner-token', agentToken: testAgentToken }); apps.push(restarted);
    for (const receipt of expected) {
      const found = await restarted.inject({ url: `/api/v1/receipts/${receipt.requestId}`, headers: agentHeaders });
      expect(found.statusCode).toBe(200);
      expect(found.json()).toEqual({ requestId: receipt.requestId, resourceId: receipt.resourceId, recordVersion: receipt.recordVersion, committedAt: receipt.committedAt });
    }
    const foundConfirmation = await restarted.inject({ url: '/api/v1/receipts/lookup-target-confirm', headers: agentHeaders });
    expect(foundConfirmation.statusCode).toBe(200);
    expect(foundConfirmation.json()).toEqual(confirmation.json());
    const relogin = await restarted.inject({ method: 'POST', url: '/api/v1/session', headers, payload: { token: 'owner-token' } });
    const newOwnerHeaders = { ...headers, cookie: relogin.headers['set-cookie'] as string, 'x-specmill-request': '1' };
    const replay = await restarted.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets/${target.json().resourceId}/confirm`, headers: newOwnerHeaders, payload: { requestId: 'lookup-target-confirm', expectedBindingVersion: 1 } });
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(confirmation.json());
    expect((await restarted.inject({ url: '/api/v1/receipts/lookup-unknown', headers: agentHeaders })).statusCode).toBe(404);
  }, 30000);
  it('rolls back target confirmation and continuing implementation when project capacity is full', async () => {
    const { app, dataDir, projectId, workspaceId, changeId, ownerHeaders, headSha, specContent } = await setup();
    await freeze(app, changeId, workspaceId, ownerHeaders, 1, specContent);
    const target = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: ownerHeaders,
      payload: { requestId: 'budget-target', payload: { commit: headSha } } });
    expect(target.statusCode).toBe(201);
    const targetId = target.json().resourceId as string;
    const proposal = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-proposals`, headers: ownerHeaders,
      payload: { requestId: 'budget-proposal', expectedVersion: 2, payload: { reason: '准备审阅', targetId } } });
    expect(proposal.statusCode).toBe(201);
    const used = (await app.inject({ url: `/api/v1/projects/${projectId}/capacity`, headers: ownerHeaders })).json().records.used as number;
    await app.close(); apps.splice(apps.indexOf(app), 1);
    const limited = await buildApp({ dataDir, port: 43220, ownerToken: 'owner-token', agentToken: testAgentToken, maxProjectRecordsBytes: used }); apps.push(limited);
    await limited.listen({ host: '127.0.0.1', port: 43220 });
    const login = await limited.inject({ method: 'POST', url: '/api/v1/session', headers, payload: { token: 'owner-token' } });
    const owner = { ...headers, cookie: login.headers['set-cookie'] as string, 'x-specmill-request': '1' };
    const confirm = () => limited.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets/${targetId}/confirm`, headers: owner, payload: { requestId: 'budget-confirm' } });
    const resume = () => limited.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/continue`, headers: owner, payload: { requestId: 'budget-continue', expectedVersion: 3 } });
    expect((await confirm()).statusCode).toBe(413);
    expect((await confirm()).statusCode).toBe(413);
    expect((await resume()).statusCode).toBe(413);
    expect((await resume()).statusCode).toBe(413);
    const change = (await limited.inject({ url: `/api/v1/changes/${changeId}`, headers: owner })).json();
    expect(change.phase).toBe('Reviewing');
    expect(change.version).toBe(3);
    const targets = (await limited.inject({ url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: owner })).json().targets as { id: string; status: string }[];
    expect(targets.find(item => item.id === targetId)?.status).toBe('proposed');
  }, 30000);
  it('does not accept historical formal evidence whose condition ID and number disagree', async () => {
    const { app, dataDir, workspaceId, changeId, ownerHeaders, headSha, specContent } = await setup();
    const baselineId = await freeze(app, changeId, workspaceId, ownerHeaders, 1, specContent);
    const criteria = (await app.inject({ url: `/api/v1/changes/${changeId}/baselines/${baselineId}`, headers: ownerHeaders })).json().criteria as { id: string }[];
    const evidenceId = await formalEvidence(app, changeId, workspaceId, ownerHeaders, 'legacy-index', 1, criteria[0].id, baselineId, headSha);
    const target = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: ownerHeaders, payload: { requestId: 'legacy-target', payload: { commit: headSha } } });
    const proposal = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-proposals`, headers: ownerHeaders, payload: { requestId: 'legacy-proposal', expectedVersion: 2, payload: { reason: '审阅', targetId: target.json().resourceId } } });
    expect(proposal.statusCode).toBe(201);
    expect((await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets/${target.json().resourceId}/confirm`, headers: ownerHeaders, payload: { requestId: 'legacy-target-confirm' } })).statusCode).toBe(200);
    const priorPreview = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/preview`, headers: ownerHeaders,
      payload: { requestId: 'legacy-prior-preview', payload: { selections: [{ criterionId: criteria[0].id, mode: 'new', evidenceIds: [evidenceId] }] } } });
    expect(priorPreview.statusCode).toBe(201);
    expect((await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/confirm`, headers: ownerHeaders,
      payload: { requestId: 'legacy-prior-confirm', payload: { previewId: priorPreview.json().resourceId, complete: false } } })).statusCode).toBe(200);
    await app.close(); apps.splice(apps.indexOf(app), 1);
    const legacyDb = new Database(join(dataDir, 'specmill.db'));
    try { legacyDb.prepare('UPDATE evidence_records SET criterion_index = 2 WHERE id = ?').run(evidenceId); } finally { legacyDb.close(); }
    const restarted = await buildApp({ dataDir, port: 43220, ownerToken: 'owner-token', agentToken: testAgentToken }); apps.push(restarted);
    await restarted.listen({ host: '127.0.0.1', port: 43220 });
    const login = await restarted.inject({ method: 'POST', url: '/api/v1/session', headers, payload: { token: 'owner-token' } });
    const restartedOwner = { ...headers, cookie: login.headers['set-cookie'] as string, 'x-specmill-request': '1' };
    const rows = (await restarted.inject({ url: `/api/v1/changes/${changeId}/evidence`, headers: restartedOwner })).json().evidence as { id: string; formalEffective: boolean }[];
    expect(rows.find(row => row.id === evidenceId)?.formalEffective).toBe(false);
    const review = (await restarted.inject({ url: `/api/v1/changes/${changeId}/review`, headers: restartedOwner })).json() as { criteria: { decision: { valid: boolean } | null }[] };
    expect(review.criteria[0].decision?.valid).toBe(false);
    const preview = await restarted.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/preview`, headers: restartedOwner,
      payload: { requestId: 'legacy-preview', payload: { selections: [{ criterionId: criteria[0].id, mode: 'new', evidenceIds: [evidenceId] }] } } });
    expect(preview.statusCode).toBe(409);
    expect(preview.json().code).toBe('EVIDENCE_NOT_QUALIFIED');
    const emptyPreview = await restarted.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/preview`, headers: restartedOwner,
      payload: { requestId: 'legacy-empty-preview', payload: { selections: [] } } });
    expect(emptyPreview.statusCode).toBe(201);
    const final = await restarted.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/confirm`, headers: restartedOwner,
      payload: { requestId: 'legacy-final', payload: { previewId: emptyPreview.json().resourceId, complete: true } } });
    expect(final.statusCode).toBe(409);
    expect(final.json().code).toBe('EVIDENCE_NOT_QUALIFIED');
  }, 60000);
  it('does not let a waiver for a missing-evidence gap silently cover a later failure', async () => {
    const { app, dataDir, workspaceId, changeId, ownerHeaders, headSha, specContent } = await setup();
    const baselineId = await freeze(app, changeId, workspaceId, ownerHeaders, 1, specContent);
    const sessionResponse = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/writer-sessions`, headers: { ...agentHeaders, 'x-specmill-writer-token': 'a'.repeat(64) }, payload: { requestId: 'gap-session', expectedVersion: 2, payload: { workspaceId, expectedBindingVersion: 1, toolLabel: '审阅工具' } } });
    expect(sessionResponse.statusCode).toBe(201);
    const session = sessionResponse.json() as { resourceId: string; generation: number };
    const criteria = (await app.inject({ url: `/api/v1/changes/${changeId}/baselines/${baselineId}`, headers: ownerHeaders })).json().criteria as { id: string }[];
    const target = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: ownerHeaders,
      payload: { requestId: 'gap-target', payload: { commit: headSha } } });
    const targetId = target.json().resourceId as string;
    const proposal = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-proposals`, headers: ownerHeaders,
      payload: { requestId: 'gap-proposal', expectedVersion: 3, payload: { reason: '审阅缺口', targetId } } });
    expect(proposal.statusCode).toBe(201);
    expect((await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets/${targetId}/confirm`, headers: ownerHeaders, payload: { requestId: 'gap-target-confirm' } })).statusCode).toBe(200);
    const waiver = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/waive`, headers: ownerHeaders,
      payload: { requestId: 'gap-waiver', expectedVersion: 4, payload: { criterionId: criteria[1].id, reason: '接受当前缺少外部检查的风险', failureEvidenceIds: [] } } });
    expect(waiver.statusCode).toBe(200);
    const run = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/executions`, headers: ownerHeaders,
      payload: { requestId: 'gap-failed-run', workspaceId, payload: { method: '后续检查', result: 'failed', claimedCommit: headSha, claimedClean: true } } });
    expect(run.statusCode).toBe(201);
    const failure = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/evidence`, headers: ownerHeaders,
      payload: { requestId: 'gap-failed-evidence', payload: { executionId: run.json().resourceId, criterion: { kind: 'baseline', baselineId, criterionId: criteria[1].id }, criterionIndex: 2, result: 'failed', actualCommit: headSha } } });
    expect(failure.statusCode).toBe(201);
    const review = (await app.inject({ url: `/api/v1/changes/${changeId}/review`, headers: ownerHeaders })).json() as { criteria: { blockingFailures: { id: string }[] }[] };
    expect(review.criteria[1].blockingFailures.map(item => item.id)).toContain(failure.json().resourceId);
    const wrongFailure = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/waive`, headers: ownerHeaders,
      payload: { requestId: 'gap-wrong-failure', expectedVersion: waiver.json().recordVersion, payload: { criterionId: criteria[0].id, reason: '测试错误关联', failureEvidenceIds: [failure.json().resourceId] } } });
    expect(wrongFailure.statusCode).toBe(404);
    const otherWaiver = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/waive`, headers: ownerHeaders,
      payload: { requestId: 'gap-other-waiver', expectedVersion: waiver.json().recordVersion, payload: { criterionId: criteria[0].id, reason: '接受另一项缺口', failureEvidenceIds: [] } } });
    expect(otherWaiver.statusCode).toBe(200);
    const preview = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/preview`, headers: ownerHeaders, payload: { requestId: 'gap-preview', payload: { selections: [] } } });
    expect(preview.statusCode).toBe(201);
    const final = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/confirm`, headers: ownerHeaders, payload: { requestId: 'gap-final', payload: { previewId: preview.json().resourceId, complete: true } } });
    expect(final.statusCode).toBe(409);
    expect(final.json().code).toBe('GATE_INCOMPLETE');
    const explicitWaiver = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/waive`, headers: ownerHeaders,
      payload: { requestId: 'gap-explicit-waiver', expectedVersion: otherWaiver.json().recordVersion, payload: { criterionId: criteria[1].id, reason: '接受已明确列出的失败风险', failureEvidenceIds: [failure.json().resourceId] } } });
    expect(explicitWaiver.statusCode).toBe(200);
    const inOriginalContext = (await app.inject({ url: `/api/v1/changes/${changeId}/review`, headers: ownerHeaders })).json();
    expect(inOriginalContext.criteria[1].blockingFailures).toHaveLength(0);
    expect(inOriginalContext.snapshot).toEqual(expect.objectContaining({ targetId }));
    const newTarget = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: ownerHeaders, payload: { requestId: 'gap-new-target', payload: { commit: headSha } } });
    expect(newTarget.statusCode).toBe(201);
    expect((await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets/${newTarget.json().resourceId}/confirm`, headers: ownerHeaders, payload: { requestId: 'gap-new-target-confirm' } })).statusCode).toBe(200);
    const inNewContext = (await app.inject({ url: `/api/v1/changes/${changeId}/review`, headers: ownerHeaders })).json();
    expect(inNewContext.context.target.id).toBe(newTarget.json().resourceId);
    expect(inNewContext.criteria[1].blockingFailures.map((item: { id: string }) => item.id)).toContain(failure.json().resourceId);
    const staleContextPreview = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/preview`, headers: ownerHeaders, payload: { requestId: 'gap-stale-context-preview', expectedSnapshot: inOriginalContext.snapshot, payload: { selections: [] } } });
    expect(staleContextPreview.statusCode).toBe(409);
    expect(staleContextPreview.json().code).toBe('REVIEW_CHANGED');
    const currentContextPreview = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/preview`, headers: ownerHeaders, payload: { requestId: 'gap-current-context-preview', expectedSnapshot: inNewContext.snapshot, payload: { selections: [] } } });
    expect(currentContextPreview.statusCode).toBe(201);
    const changedEvidence = await formalEvidence(app, changeId, workspaceId, ownerHeaders, 'gap-new-evidence', 1, criteria[0].id, baselineId, headSha);
    expect(changedEvidence).toBeTruthy();
    const staleEvidencePreview = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/preview`, headers: ownerHeaders, payload: { requestId: 'gap-stale-evidence-preview', expectedSnapshot: inNewContext.snapshot, payload: { selections: [] } } });
    expect(staleEvidencePreview.statusCode).toBe(409);
    expect(staleEvidencePreview.json().code).toBe('REVIEW_CHANGED');
    const reviewFile = join(dataDir, 'review-test.json');
    const selectionFile = join(dataDir, 'review-selection-test.json');
    await writeFile(join(dataDir, 'cli-token'), await encodeSecret(testAgentToken));
    const grantFile = join(dataDir, 'gap-grant');
    await writeFile(grantFile, await encodeSecret(JSON.stringify({ sessionId: session.resourceId, generation: session.generation, writerToken: 'a'.repeat(64) })));
    await writeFile(reviewFile, JSON.stringify(inNewContext));
    await writeFile(selectionFile, '[]');
    const cliArgs = ['--import', 'tsx', resolve('src/cli/main.ts'), 'review', 'preview', '--change', changeId, '--grant-file', grantFile, '--file', selectionFile, '--review-file', reviewFile, '--request-id', 'gap-cli-snapshot', '--data-dir', dataDir, '--server', 'http://127.0.0.1:43220', '--json'];
    const runCli = promisify(execFile);
    await expect(runCli(process.execPath, cliArgs, { timeout: 20000 })).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('REVIEW_CHANGED') });
    await writeFile(reviewFile, JSON.stringify((await app.inject({ url: `/api/v1/changes/${changeId}/review`, headers: ownerHeaders })).json()));
    const cliPreview = JSON.parse((await runCli(process.execPath, cliArgs, { timeout: 20000 })).stdout);
    expect(cliPreview.requestId).toBe('gap-cli-snapshot');
    expect(cliPreview.resourceId).toBeTruthy();
    const change = (await app.inject({ url: `/api/v1/changes/${changeId}`, headers: ownerHeaders })).json() as { version: number };
    const agent = { ...agentHeaders, 'x-specmill-writer-token': 'a'.repeat(64) };
    const body = { requestId: 'gap-agent-disposition', writerSessionId: session.resourceId, generation: session.generation, expectedVersion: change.version, payload: { rows: [{ criterionId: criteria[1].id, failureEvidenceId: failure.json().resourceId, outcome: 'not_applicable', reason: '核对上下文' }] } };
    const disposition = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/failure-dispositions/preview`, headers: agent, payload: body });
    expect(disposition.statusCode).toBe(201);
    const upload = await app.inject({ method: 'POST', url: `/api/v1/projects/${(await app.inject({ url: `/api/v1/changes/${changeId}`, headers: ownerHeaders })).json().projectId}/attachments?requestId=gap-race-attachment&filename=log.txt`, headers: { ...ownerHeaders, 'content-type': 'application/octet-stream' }, payload: Buffer.from('preview race') });
    expect(upload.statusCode).toBe(201);
    const passing = await formalEvidence(app, changeId, workspaceId, ownerHeaders, 'gap-race', 1, criteria[0].id, baselineId, headSha, [upload.json().resourceId]);
    let releaseCheck = () => {}; let reportCheck = () => {};
    const gate = new Promise<void>(resolve => { releaseCheck = resolve; });
    const started = new Promise<void>(resolve => { reportCheck = resolve; });
    const actual = attachmentStorage.checkAttachmentHealth;
    const spy = vi.spyOn(attachmentStorage, 'checkAttachmentHealth').mockImplementationOnce(async (...args) => { reportCheck(); await gate; return actual(...args); });
    let release: Awaited<ReturnType<typeof app.inject>>;
    try {
      const pending = app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/preview`, headers: agent, payload: { requestId: 'gap-race-preview', writerSessionId: session.resourceId, generation: session.generation, payload: { selections: [{ criterionId: criteria[0].id, mode: 'new', evidenceIds: [passing] }] } } }).then(response => response);
      await started;
      release = await app.inject({ method: 'POST', url: `/api/v1/writer-sessions/${session.resourceId}/release`, headers: agent, payload: { requestId: 'gap-release', expectedVersion: change.version, generation: session.generation } });
      expect(release.statusCode).toBe(200);
      releaseCheck();
      expect((await pending).json().code).toBe('SESSION_EXPIRED');
    } finally { releaseCheck(); spy.mockRestore(); }
    expect((await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/failure-dispositions/preview`, headers: agent, payload: body })).json().code).toBe('SESSION_EXPIRED');
    await expect(runCli(process.execPath, cliArgs, { timeout: 20000 })).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('SESSION_EXPIRED') });
    const renewed = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/writer-sessions`, headers: agent, payload: { requestId: 'gap-renew', expectedVersion: release.json().recordVersion, payload: { workspaceId, expectedBindingVersion: 1, toolLabel: '新的审阅工具' } } });
    expect(renewed.statusCode).toBe(201);
    const newSession = renewed.json();
    const newPreview = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/failure-dispositions/preview`, headers: agent, payload: { ...body, requestId: 'gap-new-session-disposition', writerSessionId: newSession.resourceId, generation: newSession.generation, expectedVersion: newSession.recordVersion } });
    expect(newPreview.statusCode).toBe(201);
    const takeover = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/writer-sessions/takeover`, headers: ownerHeaders, payload: { requestId: 'gap-review-takeover', expectedVersion: newSession.recordVersion, payload: { writerSessionId: newSession.resourceId, expectedGeneration: newSession.generation, expectedCheckpointId: null, toolLabel: '用户审阅接管' } } });
    expect(takeover.statusCode).toBe(201);
    expect((await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/failure-dispositions/preview`, headers: agent, payload: { ...body, requestId: 'gap-new-session-disposition', writerSessionId: newSession.resourceId, generation: newSession.generation, expectedVersion: newSession.recordVersion } })).json().code).toBe('SESSION_EXPIRED');
  }, 60000);
  it('[review.recheck] distinguishes historical evidence from a missing test and requires explicit reuse after changing target', async () => {
    const { app, workspaceId, changeId, ownerHeaders, headSha, specContent, git } = await setup(undefined, ['[test:flow.happy,flow.error] 功能通过', '文档齐全']);
    const baselineId = await freeze(app, changeId, workspaceId, ownerHeaders, 1, specContent);
    const base = `/api/v1/changes/${changeId}`;
    const review = async () => (await app.inject({ url: base + '/review', headers: ownerHeaders })).json();
    const post = (path: string, payload: object) => app.inject({ method: 'POST', url: base + path, headers: ownerHeaders, payload });
    const initial = await review();
    expect(initial.gate).toMatchObject({ canComplete: false, gaps: [{ reason: 'target_required' }, { reason: 'target_required' }] });
    const criterionId = initial.criteria[0].criterionId;
    const run = await post('/executions', { requestId: 'old-sha', workspaceId, payload: {
      method: 'vitest JSON', result: 'passed', exitStatus: '0', claimedCommit: headSha, claimedClean: true,
      report: { framework: 'vitest', baselineId, sha256: 'a'.repeat(64), tests: [
        { key: 'flow.happy', file: 'flow.test.ts', result: 'passed' }, { key: 'flow.error', file: 'flow.test.ts', result: 'passed' },
      ] },
    } });
    expect(run.statusCode).toBe(201);
    const evidenceId = (await review()).criteria[0].evidence[0].id;
    git(['commit', '-q', '--allow-empty', '-m', 'next']);
    const nextHead = git(['rev-parse', 'HEAD']).trim();
    const targetId = (await post('/acceptance-targets', { requestId: 'next-target', payload: { commit: nextHead } })).json().resourceId;
    expect((await post('/acceptance-proposals', { requestId: 'next-proposal', expectedVersion: 2, payload: { reason: '核对新版本', targetId } })).statusCode).toBe(201);
    expect((await review()).rechecks).toEqual([]);
    expect((await post(`/acceptance-targets/${targetId}/confirm`, { requestId: 'next-confirm' })).statusCode).toBe(200);
    git(['commit', '-q', '--allow-empty', '-m', 'unadopted']);
    const state = await review();
    expect(state.gate).toMatchObject({ canComplete: false, gaps: [{ reason: 'historical_only' }, { reason: 'missing_evidence' }] });
    expect(state.criteria[0].evidence[0]).toMatchObject({ actualCommit: headSha, matchesTarget: false, matchesBaseline: true });
    expect(state.rechecks).toMatchObject([{
      criterionId, index: 1, status: 'required', testKeys: ['flow.happy', 'flow.error'],
      evidenceId, actualCommit: headSha, targetCommit: nextHead, baselineId, targetBaselineId: baselineId,
    }]);
    const invalid = await post('/review/preview', { requestId: 'wrong-target', payload: { selections: [
      { criterionId, mode: 'new', evidenceIds: [evidenceId] },
    ] } });
    expect(invalid.json().code).toBe('EVIDENCE_VERSION_MISMATCH');
    const preview = await post('/review/preview', { requestId: 'next-preview', payload: { selections: [
      { criterionId, mode: 'reuse', evidenceIds: [evidenceId], reuseReason: '核对后确认新提交没有修改实现' },
    ] } });
    expect(preview.json().gate).toMatchObject({ canComplete: false, gaps: [{ index: 2, reason: 'missing_evidence' }] });
    expect((await review()).rechecks[0].status).toBe('required');
    const confirmed = await post('/review/confirm', { requestId: 'next-commit', payload: { previewId: preview.json().resourceId, complete: false } });
    expect(confirmed.statusCode).toBe(200);
    expect((await review()).rechecks).toMatchObject([{ status: 'reused', evidenceId, actualCommit: headSha, targetCommit: nextHead }]);
  }, 30000);
  it('rechecks changed criteria on the same commit and keeps new evidence separate from approval', async () => {
    const { app, workspaceId, changeId, ownerHeaders, headSha, specContent } = await setup();
    const base = `/api/v1/changes/${changeId}`;
    const review = async () => (await app.inject({ url: base + '/review', headers: ownerHeaders })).json();
    const post = (path: string, payload: object) => app.inject({ method: 'POST', url: base + path, headers: ownerHeaders, payload });
    const baselineId = await freeze(app, changeId, workspaceId, ownerHeaders, 1, specContent);
    const criterionId = (await review()).criteria[0].criterionId;
    const evidenceId = await formalEvidence(app, changeId, workspaceId, ownerHeaders, 'old-base', 1, criterionId, baselineId, headSha);
    const updated = await app.inject({ method: 'PATCH', url: base, headers: ownerHeaders, payload: {
      requestId: 'edit-spec', expectedVersion: 2, payload: { title: '审阅变更', goal: '', scope: '', nonGoals: '', criteria: ['[test:window40] 核对前 40 条顺序'] },
    } });
    expect(updated.statusCode).toBe(200);
    const adopted = await post('/baselines', { requestId: 'new-base', expectedVersion: 3, payload: {
      workspaceId, expectedBindingVersion: 1, path: 'spec.md', expectedSha256: createHash('sha256').update(specContent).digest('hex'),
      selection: '# 验收规格', criterionLinks: [criterionId], previousSourceItemId: null,
    } });
    expect(adopted.statusCode).toBe(201);
    const targetBaselineId = adopted.json().resourceId;
    const targetId = (await post('/acceptance-targets', { requestId: 'same-sha', payload: { commit: headSha } })).json().resourceId;
    expect((await post('/acceptance-proposals', { requestId: 'same-proposal', expectedVersion: 4, payload: { reason: '复核新条件', targetId } })).statusCode).toBe(201);
    expect((await post(`/acceptance-targets/${targetId}/confirm`, { requestId: 'same-confirm' })).statusCode).toBe(200);
    const prior = await review();
    expect(prior.rechecks).toMatchObject([{
      criterionId, status: 'required', testKeys: ['window40'], previousText: '功能通过',
      evidenceId, actualCommit: headSha, targetCommit: headSha, baselineId, targetBaselineId,
    }]);
    expect(prior.gate.gaps).toMatchObject([{ reason: 'historical_only' }]);
    const run = await post('/executions', { requestId: 'retest', workspaceId, payload: {
      method: 'vitest JSON', result: 'passed', exitStatus: '0', claimedCommit: headSha, claimedClean: true,
      report: { framework: 'vitest', baselineId: targetBaselineId, sha256: 'b'.repeat(64), tests: [{ key: 'window40', file: 'profiles.test.ts', result: 'passed' }] },
    } });
    expect(run.statusCode).toBe(201);
    const checked = await review();
    expect(checked.rechecks).toMatchObject([{ status: 'current', evidenceId }]);
    expect(checked.gate).toMatchObject({ canComplete: false, gaps: [{ reason: 'unselected' }] });
    expect(checked.snapshot.decisionCount).toBe(0);
  }, 30000);
  it('[review.stale] previews, confirms per criterion, rejects stale previews and completes the final acceptance', async () => {
    const { app, dataDir, projectId, workspaceId, changeId, ownerHeaders, headSha, specContent } = await setup();
    const baselineId = await freeze(app, changeId, workspaceId, ownerHeaders, 1, specContent);
    const criteria = (await app.inject({ url: `/api/v1/changes/${changeId}/baselines/${baselineId}`, headers: ownerHeaders })).json().criteria as { id: string }[];
    const attachmentContent = Buffer.from('test evidence');
    const attachment = await app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}/attachments?requestId=review-att&filename=log.txt`, headers: { ...ownerHeaders, 'content-type': 'application/octet-stream' }, payload: attachmentContent });
    expect(attachment.statusCode).toBe(201);
    const attachmentPath = join(dataDir, 'attachments', projectId, createHash('sha256').update(attachmentContent).digest('hex'));
    const evidence1 = await formalEvidence(app, changeId, workspaceId, ownerHeaders, 'rev-e1', 1, criteria[0].id, baselineId, headSha, [attachment.json().resourceId]);
    const evidence2 = await formalEvidence(app, changeId, workspaceId, ownerHeaders, 'rev-e2', 2, criteria[1].id, baselineId, headSha, [attachment.json().resourceId]);
    const target = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: ownerHeaders,
      payload: { requestId: 'rev-target', payload: { commit: headSha } } });
    const targetId = target.json().resourceId as string;
    const proposal = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-proposals`, headers: ownerHeaders,
      payload: { requestId: 'rev-proposal', expectedVersion: 2, payload: { reason: '证据就绪', targetId } } });
    expect(proposal.statusCode).toBe(201);
    await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets/${targetId}/confirm`, headers: ownerHeaders, payload: { requestId: 'rev-confirm-target' } });
    const previewBoth = () => app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/preview`, headers: ownerHeaders,
      payload: { requestId: 'rev-preview-1', payload: { selections: [
        { criterionId: criteria[0].id, mode: 'new', evidenceIds: [evidence1] },
        { criterionId: criteria[1].id, mode: 'new', evidenceIds: [evidence2] },
      ] } } });
    const preview = await previewBoth();
    expect(preview.statusCode).toBe(201);
    expect(preview.json().gate).toEqual({ canComplete: true, gaps: [] });
    const previewId = preview.json().resourceId as string;
    // 预览之后新增证据：整批拒绝，无半批结果
    await formalEvidence(app, changeId, workspaceId, ownerHeaders, 'rev-e3', 1, criteria[0].id, baselineId, headSha);
    const stale = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/confirm`, headers: ownerHeaders,
      payload: { requestId: 'rev-confirm-stale', payload: { previewId, complete: false } } });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().code).toBe('PREVIEW_STALE');
    const staleFinal = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/confirm`, headers: ownerHeaders,
      payload: { requestId: 'rev-final-stale', payload: { previewId, complete: true } } });
    expect(staleFinal.statusCode).toBe(409);
    expect(staleFinal.json().code).toBe('PREVIEW_STALE');
    expect((await previewBoth()).json()).toMatchObject({ resourceId: previewId, stale: true, gate: { canComplete: false } });
    expect((await app.inject({ url: `/api/v1/changes/${changeId}/handoffs`, headers: ownerHeaders })).json().snapshots).toHaveLength(0);
    const decisionsAfterStale = (await app.inject({ url: `/api/v1/changes/${changeId}/review`, headers: ownerHeaders })).json().criteria as { decision: unknown }[];
    expect(decisionsAfterStale.every(item => item.decision === null)).toBe(true);
    // 重新预览并分批确认（不含最终验收）
    const preview2 = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/preview`, headers: ownerHeaders,
      payload: { requestId: 'rev-preview-2', payload: { selections: [
        { criterionId: criteria[0].id, mode: 'new', evidenceIds: [evidence1] },
      ] } } });
    expect(preview2.statusCode).toBe(201);
    const missingChoice = { canComplete: false, gaps: [{ criterionId: criteria[1].id, index: 2, text: '文档齐全', reason: 'unselected' }] };
    expect(preview2.json().gate).toEqual(missingChoice);
    const earlyFinal = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/confirm`, headers: ownerHeaders,
      payload: { requestId: 'rev-too-early', payload: { previewId: preview2.json().resourceId, complete: true } } });
    expect(earlyFinal.statusCode).toBe(409);
    expect(earlyFinal.json()).toMatchObject({ code: 'GATE_INCOMPLETE', message: expect.stringMatching(/条件 2.*文档齐全.*选择/), gate: missingChoice });
    const stillPending = (await app.inject({ url: `/api/v1/changes/${changeId}/review`, headers: ownerHeaders })).json();
    expect(stillPending.snapshot.decisionCount).toBe(0);
    expect(stillPending.gate.gaps).toEqual([
      { criterionId: criteria[0].id, index: 1, text: '功能通过', reason: 'unselected' },
      ...missingChoice.gaps,
    ]);
    expect(stillPending.criteria[1].evidence[0]).toMatchObject({ notes: '', matchesBaseline: true, matchesTarget: true });
    const agentConfirm = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/confirm`, headers: agentHeaders,
      payload: { requestId: 'rev-confirm-agent', payload: { previewId: preview2.json().resourceId, complete: false } } });
    expect(agentConfirm.statusCode).toBe(403);
    await rm(attachmentPath);
    const missingAttachment = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/confirm`, headers: ownerHeaders,
      payload: { requestId: 'rev-confirm-missing', payload: { previewId: preview2.json().resourceId, complete: false } } });
    expect(missingAttachment.statusCode).toBe(409);
    await writeFile(attachmentPath, attachmentContent);
    const confirmed = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/confirm`, headers: ownerHeaders,
      payload: { requestId: 'rev-confirm', payload: { previewId: preview2.json().resourceId, complete: false } } });
    expect(confirmed.statusCode).toBe(200);
    const conflictingReplay = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/confirm`, headers: ownerHeaders,
      payload: { requestId: 'rev-confirm', payload: { previewId: preview2.json().resourceId, complete: true } } });
    expect(conflictingReplay.statusCode).toBe(409);
    expect(conflictingReplay.json().code).toBe('REQUEST_ID_CONFLICT');
    const conflictingAction = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/preview`, headers: ownerHeaders,
      payload: { requestId: 'rev-confirm', payload: { selections: [] } } });
    expect(conflictingAction.statusCode).toBe(409);
    expect(conflictingAction.json().code).toBe('REQUEST_ID_CONFLICT');
    let releaseReviewRead = () => {};
    let reportReviewRead = () => {};
    const readGate = new Promise<void>(resolveGate => { releaseReviewRead = resolveGate; });
    const readStarted = new Promise<void>(resolveStarted => { reportReviewRead = resolveStarted; });
    const actualHealthCheck = attachmentStorage.checkAttachmentHealth;
    const delayedRead = vi.spyOn(attachmentStorage, 'checkAttachmentHealth').mockImplementationOnce(async (...args) => { reportReviewRead(); await readGate; return actualHealthCheck(...args); });
    try {
      const pending = app.inject({ url: `/api/v1/changes/${changeId}/review`, headers: ownerHeaders }).then(response => response);
      await readStarted;
      await formalEvidence(app, changeId, workspaceId, ownerHeaders, 'rev-during-read', 1, criteria[0].id, baselineId, headSha);
      releaseReviewRead();
      const raced = await pending;
      expect(raced.statusCode).toBe(409);
      expect(raced.json().code).toBe('REVIEW_CHANGED');
    } finally { releaseReviewRead(); delayedRead.mockRestore(); }
    const previewSnapshot = (await app.inject({ url: `/api/v1/changes/${changeId}/review`, headers: ownerHeaders })).json().snapshot;
    let releasePreviewCheck = () => {};
    let reportPreviewCheck = () => {};
    const previewCheckGate = new Promise<void>(resolveGate => { releasePreviewCheck = resolveGate; });
    const previewCheckStarted = new Promise<void>(resolveStarted => { reportPreviewCheck = resolveStarted; });
    const delayedPreview = vi.spyOn(attachmentStorage, 'checkAttachmentHealth').mockImplementationOnce(async (...args) => { reportPreviewCheck(); await previewCheckGate; return actualHealthCheck(...args); });
    try {
      const pending = app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/preview`, headers: ownerHeaders, payload: { requestId: 'rev-during-preview', expectedSnapshot: previewSnapshot, payload: { selections: [{ criterionId: criteria[0].id, mode: 'new', evidenceIds: [evidence1] }] } } }).then(response => response);
      await previewCheckStarted;
      await formalEvidence(app, changeId, workspaceId, ownerHeaders, 'rev-during-preview-evidence', 1, criteria[0].id, baselineId, headSha);
      releasePreviewCheck();
      const raced = await pending;
      expect(raced.statusCode).toBe(409);
      expect(raced.json().code).toBe('REVIEW_CHANGED');
    } finally { releasePreviewCheck(); delayedPreview.mockRestore(); }
    const healthCheck = vi.spyOn(attachmentStorage, 'checkAttachmentHealth');
    try {
      const current = (await app.inject({ url: `/api/v1/changes/${changeId}/review`, headers: ownerHeaders })).json();
      expect(current.criteria[0].decision.valid).toBe(true);
      expect(healthCheck).toHaveBeenCalledTimes(1);
      await writeFile(attachmentPath, 'corrupted evidence');
      const changed = (await app.inject({ url: `/api/v1/changes/${changeId}/review`, headers: ownerHeaders })).json();
      expect(changed.criteria[0].decision.valid).toBe(false);
      expect(changed.gate.gaps[0]).toMatchObject({ index: 1, reason: 'invalid_decision' });
      expect(changed.gate.gaps[1]).toMatchObject({ index: 2, reason: 'missing_evidence' });
      expect(healthCheck).toHaveBeenCalledTimes(2);
    } finally { healthCheck.mockRestore(); await writeFile(attachmentPath, attachmentContent); }
    const review1 = (await app.inject({ url: `/api/v1/changes/${changeId}/review`, headers: ownerHeaders })).json() as { criteria: { decision: { result: string } | null }[] };
    expect(review1.criteria[0].decision?.result).toBe('passed');
    expect(review1.criteria[1].decision).toBeNull();
    // 未选择完整集合时不能最终验收
    const partialPreview = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/preview`, headers: ownerHeaders,
      payload: { requestId: 'rev-preview-3', payload: { selections: [{ criterionId: criteria[0].id, mode: 'new', evidenceIds: [evidence1] }] } } });
    expect(partialPreview.statusCode).toBe(201);
    const incomplete = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/confirm`, headers: ownerHeaders,
      payload: { requestId: 'rev-confirm-incomplete', payload: { previewId: partialPreview.json().resourceId, complete: true } } });
    expect(incomplete.statusCode).toBe(409);
    expect(incomplete.json().code).toBe('GATE_INCOMPLETE');
    const afterIncomplete = (await app.inject({ url: `/api/v1/changes/${changeId}/review`, headers: ownerHeaders })).json() as { criteria: { decision: { result: string } | null }[] };
    expect(afterIncomplete.criteria).toEqual(review1.criteria);
    expect((await app.inject({ url: '/api/v1/receipts/rev-confirm-incomplete', headers: ownerHeaders })).statusCode).toBe(404);
    const retryIncomplete = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/confirm`, headers: ownerHeaders,
      payload: { requestId: 'rev-confirm-incomplete', payload: { previewId: partialPreview.json().resourceId, complete: true } } });
    expect(retryIncomplete.statusCode).toBe(409);
    // 最终验收：全部条件 + 无未处置失败
    const finalSnapshot = (await app.inject({ url: `/api/v1/changes/${changeId}/review`, headers: ownerHeaders })).json().snapshot as Record<string, unknown>;
    const finalPreview = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/preview`, headers: ownerHeaders,
      payload: { requestId: 'rev-preview-4', expectedSnapshot: finalSnapshot, payload: { selections: [{ criterionId: criteria[1].id, mode: 'new', evidenceIds: [evidence2] }] } } });
    expect(finalPreview.statusCode).toBe(201);
    const previewReplay = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/preview`, headers: ownerHeaders,
      payload: { requestId: 'rev-preview-4', expectedSnapshot: Object.fromEntries(Object.entries(finalSnapshot).reverse()), payload: { selections: [{ criterionId: criteria[1].id, mode: 'new', evidenceIds: [evidence2] }] } } });
    expect(previewReplay.statusCode).toBe(201);
    expect(previewReplay.json().resourceId).toBe(finalPreview.json().resourceId);
    expect(previewReplay.json().gate).toEqual({ canComplete: true, gaps: [] });
    await rm(attachmentPath);
    const missingPrior = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/confirm`, headers: ownerHeaders,
      payload: { requestId: 'rev-confirm-missing-prior', payload: { previewId: finalPreview.json().resourceId, complete: true } } });
    expect(missingPrior.statusCode).toBe(409);
    await writeFile(attachmentPath, attachmentContent);
    const complete = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/confirm`, headers: ownerHeaders,
      payload: { requestId: 'rev-confirm-final', payload: { previewId: finalPreview.json().resourceId, complete: true } } });
    expect(complete.statusCode).toBe(200);
    const changeRow = (await app.inject({ url: `/api/v1/changes/${changeId}`, headers: ownerHeaders })).json() as { phase: string; activeSession: { status: string } | null };
    expect(changeRow.phase).toBe('Accepted');
    expect(changeRow.activeSession).toBeNull();
    const completedSnapshots = (await app.inject({ url: `/api/v1/changes/${changeId}/handoffs`, headers: ownerHeaders })).json().snapshots;
    expect(completedSnapshots).toContainEqual(expect.objectContaining({ phase: 'Accepted', capturedVersion: complete.json().recordVersion }));
    // 已验收记录及其证据、附件和决定可在独立实例完整恢复。
    const exportStart = await app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}/exports`, headers: ownerHeaders, payload: { requestId: 'review-export' } });
    expect(exportStart.statusCode).toBe(201);
    const exportId = exportStart.json().resourceId as string;
    expect((await app.inject({ url: `/api/v1/exports/${exportId}`, headers: ownerHeaders })).json().status).toBe('ready');
    const archive = await app.inject({ url: `/api/v1/exports/${exportId}/download`, headers: ownerHeaders });
    expect(archive.statusCode).toBe(200);
    const restoreDir = await mkdtemp(join(tmpdir(), 'specmill-review-restore-')); dirs.push(restoreDir);
    const restoredApp = await buildApp({ dataDir: restoreDir, port: 43221, ownerToken: 'owner-token', agentToken: testAgentToken }); apps.push(restoredApp);
    await restoredApp.listen({ host: '127.0.0.1', port: 43221 });
    const restoreBase = { host: '127.0.0.1:43221', origin: 'http://127.0.0.1:43221' };
    const login = await restoredApp.inject({ method: 'POST', url: '/api/v1/session', headers: restoreBase, payload: { token: 'owner-token' } });
    const restoreHeaders = { ...restoreBase, cookie: login.headers['set-cookie'] as string, 'x-specmill-request': '1', 'content-type': 'application/octet-stream' };
    const badEntries = parseZip(archive.rawPayload, () => true);
    const badRecords = JSON.parse(badEntries.get('records.json')!.toString()) as { decisions: { evidence_ids_json: string }[] };
    badRecords.decisions[0].evidence_ids_json = JSON.stringify(['missing-evidence']);
    const badRecordsBytes = Buffer.from(JSON.stringify(badRecords));
    const badManifest = JSON.parse(badEntries.get('manifest.json')!.toString()) as { files: { path: string; sha256: string; size: number }[] };
    const recordFile = badManifest.files.find(file => file.path === 'records.json')!;
    recordFile.sha256 = createHash('sha256').update(badRecordsBytes).digest('hex'); recordFile.size = badRecordsBytes.length;
    badEntries.set('records.json', badRecordsBytes); badEntries.set('manifest.json', Buffer.from(JSON.stringify(badManifest)));
    const rejected = await restoredApp.inject({ method: 'POST', url: '/api/v1/restore?requestId=bad-review-restore', headers: restoreHeaders, payload: buildZip([...badEntries].map(([name, data]) => ({ name, data }))) });
    expect(rejected.statusCode).toBe(400);
    const previewEntries = parseZip(archive.rawPayload, () => true);
    const previewRecords = JSON.parse(previewEntries.get('records.json')!.toString()) as { reviewPreviews: { selections_json: string }[] };
    const selectionPreview = previewRecords.reviewPreviews.find(row => Array.isArray(JSON.parse(row.selections_json)))!;
    const selections = JSON.parse(selectionPreview.selections_json) as { evidenceIds: string[] }[];
    selections[0].evidenceIds = ['missing-evidence'];
    selectionPreview.selections_json = JSON.stringify(selections);
    const previewBytes = Buffer.from(JSON.stringify(previewRecords));
    const previewManifest = JSON.parse(previewEntries.get('manifest.json')!.toString()) as { files: { path: string; sha256: string; size: number }[] };
    const previewFile = previewManifest.files.find(file => file.path === 'records.json')!;
    previewFile.sha256 = createHash('sha256').update(previewBytes).digest('hex'); previewFile.size = previewBytes.length;
    previewEntries.set('records.json', previewBytes); previewEntries.set('manifest.json', Buffer.from(JSON.stringify(previewManifest)));
    const rejectedPreview = await restoredApp.inject({ method: 'POST', url: '/api/v1/restore?requestId=bad-preview-restore', headers: restoreHeaders, payload: buildZip([...previewEntries].map(([name, data]) => ({ name, data }))) });
    expect(rejectedPreview.statusCode).toBe(400);
    const restored = await restoredApp.inject({ method: 'POST', url: '/api/v1/restore?requestId=review-restore', headers: restoreHeaders, payload: archive.rawPayload });
    expect(restored.statusCode).toBe(201);
    const restoredReview = await restoredApp.inject({ url: `/api/v1/changes/${changeId}/review`, headers: restoreHeaders });
    expect(restoredReview.statusCode).toBe(200);
    expect(restoredReview.json().accepted).toBe(true);
    expect(restoredReview.json().criteria.map((item: { decision: { result: string } | null }) => item.decision?.result)).toEqual(['passed', 'passed']);
    const legacyEntries = parseZip(archive.rawPayload, () => true);
    const legacyRecords = JSON.parse(legacyEntries.get('records.json')!.toString()) as { acceptanceTargets: Record<string, unknown>[]; failureDispositions: Record<string, unknown>[] };
    for (const row of legacyRecords.acceptanceTargets) delete row.confirmation_order;
    for (const row of legacyRecords.failureDispositions) delete row.target_id;
    const legacyBytes = Buffer.from(JSON.stringify(legacyRecords));
    const legacyManifest = JSON.parse(legacyEntries.get('manifest.json')!.toString()) as { schemaVersion: number; files: { path: string; sha256: string; size: number }[] };
    legacyManifest.schemaVersion = 16;
    const legacyFile = legacyManifest.files.find(file => file.path === 'records.json')!;
    legacyFile.sha256 = createHash('sha256').update(legacyBytes).digest('hex'); legacyFile.size = legacyBytes.length;
    legacyEntries.set('records.json', legacyBytes); legacyEntries.set('manifest.json', Buffer.from(JSON.stringify(legacyManifest)));
    const legacyDir = await mkdtemp(join(tmpdir(), 'specmill-single-legacy-')); dirs.push(legacyDir);
    const legacyApp = await buildApp({ dataDir: legacyDir, port: 43222, ownerToken: 'owner-token', agentToken: testAgentToken }); apps.push(legacyApp);
    const legacyBase = { host: '127.0.0.1:43222', origin: 'http://127.0.0.1:43222' };
    const legacyLogin = await legacyApp.inject({ method: 'POST', url: '/api/v1/session', headers: legacyBase, payload: { token: 'owner-token' } });
    const legacyOwner = { ...legacyBase, cookie: legacyLogin.headers['set-cookie'] as string, 'x-specmill-request': '1' };
    const legacyRestored = await legacyApp.inject({ method: 'POST', url: '/api/v1/restore?requestId=single-legacy-restore', headers: { ...legacyOwner, 'content-type': 'application/octet-stream' }, payload: buildZip([...legacyEntries].map(([name, data]) => ({ name, data }))) });
    expect(legacyRestored.statusCode).toBe(201);
    const legacyReview = (await legacyApp.inject({ url: `/api/v1/changes/${changeId}/review`, headers: legacyOwner })).json();
    expect(legacyReview.accepted).toBe(true);
    expect(legacyReview.context.target.id).toBe(targetId);
    expect(legacyReview.context.targetOrderUncertain).toBe(false);
    // 已接受的变更不再接受写入；可由用户重新打开进入新周期
    const sessions = (await app.inject({ url: `/api/v1/changes/${changeId}/writer-sessions`, headers: agentHeaders })).json().sessions as { status: string }[];
    expect(sessions.every(item => item.status !== 'active')).toBe(true);
    const reopen = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/reopen`, headers: ownerHeaders,
      payload: { requestId: 'rev-reopen', expectedVersion: complete.json().recordVersion, payload: { baselineId, reason: '验收后发现新问题' } } });
    expect(reopen.statusCode).toBe(200);
    const reopened = (await app.inject({ url: `/api/v1/changes/${changeId}`, headers: ownerHeaders })).json() as { phase: string; cycle: number };
    expect(reopened.phase).toBe('Working');
    expect(reopened.cycle).toBe(2);
  }, 60000);

  it('[review.complete] blocks criteria with undisposed failures, supports waivers and evidence reuse with reason', async () => {
    const { app, workspaceId, changeId, ownerHeaders, headSha, specContent } = await setup();
    const baselineId = await freeze(app, changeId, workspaceId, ownerHeaders, 1, specContent);
    const criteria = (await app.inject({ url: `/api/v1/changes/${changeId}/baselines/${baselineId}`, headers: ownerHeaders })).json().criteria as { id: string }[];
    const evidence1 = await formalEvidence(app, changeId, workspaceId, ownerHeaders, 'blk-e1', 1, criteria[0].id, baselineId, headSha);
    // 失败证据挂在条件二上，阻塞其确认
    const failedRun = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/executions`, headers: ownerHeaders,
      payload: { requestId: 'blk-failed-run', workspaceId, payload: { method: 'node --test', result: 'failed', claimedCommit: headSha, claimedClean: true, notes: '条件二的用例失败' } } });
    const failedEvidence = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/evidence`, headers: ownerHeaders,
      payload: { requestId: 'blk-failed-ev', payload: { executionId: failedRun.json().resourceId, criterion: { kind: 'baseline', baselineId, criterionId: criteria[1].id }, criterionIndex: 2, result: 'failed', actualCommit: headSha } } });
    expect(failedEvidence.statusCode).toBe(201);
    const target = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: ownerHeaders,
      payload: { requestId: 'blk-target', payload: { commit: headSha } } });
    const targetId = target.json().resourceId as string;
    const proposal = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-proposals`, headers: ownerHeaders,
      payload: { requestId: 'blk-proposal', expectedVersion: 2, payload: { reason: '条件一就绪；条件二有失败', targetId } } });
    expect(proposal.statusCode).toBe(201);
    await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets/${targetId}/confirm`, headers: ownerHeaders, payload: { requestId: 'blk-confirm-target' } });
    // 被失败阻塞的条件不能进入预览
    const blocked = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/preview`, headers: ownerHeaders,
      payload: { requestId: 'blk-preview-blocked', payload: { selections: [{ criterionId: criteria[1].id, mode: 'new', evidenceIds: [evidence1] }] } } });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().code).toBe('BLOCKED_BY_FAILURE');
    // 条件一可确认（分批）
    const preview1 = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/preview`, headers: ownerHeaders,
      payload: { requestId: 'blk-preview-1', payload: { selections: [{ criterionId: criteria[0].id, mode: 'new', evidenceIds: [evidence1] }] } } });
    expect(preview1.statusCode).toBe(201);
    expect(preview1.json().gate).toEqual({ canComplete: false, gaps: [{ criterionId: criteria[1].id, index: 2, text: '文档齐全', reason: 'blocking_failure' }] });
    expect((await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/confirm`, headers: ownerHeaders,
      payload: { requestId: 'blk-confirm-1', payload: { previewId: preview1.json().resourceId, complete: false } } })).statusCode).toBe(200);
    // 复用历史证据必须说明理由
    const reusePreview = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/preview`, headers: ownerHeaders,
      payload: { requestId: 'blk-preview-reuse', payload: { selections: [{ criterionId: criteria[0].id, mode: 'reuse', evidenceIds: [evidence1] }] } } });
    expect(reusePreview.statusCode).toBe(400);
    expect(reusePreview.json().code).toBe('REUSE_REASON_REQUIRED');
    // 风险豁免：agent 不能豁免；用户豁免后条件二解除阻塞
    const agentWaive = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/waive`, headers: agentHeaders,
      payload: { requestId: 'blk-waive-agent', expectedVersion: 4, payload: { criterionId: criteria[1].id, reason: '工具越权' } } });
    expect(agentWaive.statusCode).toBe(403);
    const waiver = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/waive`, headers: ownerHeaders,
      payload: { requestId: 'blk-waive', expectedVersion: 4, payload: { criterionId: criteria[1].id, reason: `接受失败证据 ${failedEvidence.json().resourceId} 的风险：仅影响文档措辞`, failureEvidenceIds: [failedEvidence.json().resourceId] } } });
    expect(waiver.statusCode).toBe(200);
    // 豁免后可生成含条件二的预览并完成最终验收
    const emptyPreview = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/preview`, headers: ownerHeaders,
      payload: { requestId: 'blk-preview-2', payload: { selections: [] } } });
    expect(emptyPreview.statusCode).toBe(201);
    expect(emptyPreview.json().gate).toEqual({ canComplete: true, gaps: [] });
    const complete = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/confirm`, headers: ownerHeaders,
      payload: { requestId: 'blk-confirm-2', payload: { previewId: emptyPreview.json().resourceId, complete: true } } });
    expect(complete.statusCode).toBe(200);
    expect(((await app.inject({ url: `/api/v1/changes/${changeId}`, headers: ownerHeaders })).json() as { phase: string }).phase).toBe('Accepted');
  }, 60000);

  it('[review.failure] resolves failures through dispositions and reopens after acceptance', async () => {
    const { app, dataDir, projectId, workspaceId, changeId, ownerHeaders, headSha, specContent } = await setup();
    const baselineId = await freeze(app, changeId, workspaceId, ownerHeaders, 1, specContent);
    const criteria = (await app.inject({ url: `/api/v1/changes/${changeId}/baselines/${baselineId}`, headers: ownerHeaders })).json().criteria as { id: string }[];
    const evidence1 = await formalEvidence(app, changeId, workspaceId, ownerHeaders, 'dsp-e1', 1, criteria[0].id, baselineId, headSha);
    const failedRun = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/executions`, headers: ownerHeaders,
      payload: { requestId: 'dsp-failed-run', workspaceId, payload: { method: 'node --test', result: 'failed', claimedCommit: headSha, claimedClean: true } } });
    const failedEvidence = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/evidence`, headers: ownerHeaders,
      payload: { requestId: 'dsp-failed-ev', payload: { executionId: failedRun.json().resourceId, criterion: { kind: 'baseline', baselineId, criterionId: criteria[1].id }, criterionIndex: 2, result: 'failed', actualCommit: headSha } } });
    const target = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: ownerHeaders,
      payload: { requestId: 'dsp-target', payload: { commit: headSha } } });
    const targetId = target.json().resourceId as string;
    const proposal = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-proposals`, headers: ownerHeaders,
      payload: { requestId: 'dsp-proposal', expectedVersion: 2, payload: { reason: '条件一就绪；条件二失败待处置', targetId } } });
    expect(proposal.statusCode).toBe(201);
    const confirmedTarget = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets/${targetId}/confirm`, headers: ownerHeaders, payload: { requestId: 'dsp-confirm-target' } });
    expect(confirmedTarget.statusCode).toBe(200);
    // 补测证据：针对条件二的通过证据（版本与目标一致）
    const retestContent = Buffer.from('retest evidence');
    const retestAttachment = await app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}/attachments?requestId=dsp-att&filename=retest.txt`, headers: { ...ownerHeaders, 'content-type': 'application/octet-stream' }, payload: retestContent });
    expect(retestAttachment.statusCode).toBe(201);
    const retestPath = join(dataDir, 'attachments', projectId, createHash('sha256').update(retestContent).digest('hex'));
    const retest = await formalEvidence(app, changeId, workspaceId, ownerHeaders, 'dsp-retest', 2, criteria[1].id, baselineId, headSha, [retestAttachment.json().resourceId]);
    const afterRetest = (await app.inject({ url: `/api/v1/changes/${changeId}/review`, headers: ownerHeaders })).json();
    expect(afterRetest.gate).toMatchObject({ canComplete: false, gaps: [{ index: 1, reason: 'unselected' }, { index: 2, reason: 'blocking_failure' }] });
    // 处置预览：resolved 必须引用补测证据
    const emptyDisposition = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/failure-dispositions/preview`, headers: ownerHeaders,
      payload: { requestId: 'dsp-preview-empty', expectedVersion: 3, payload: { rows: [] } } });
    expect(emptyDisposition.statusCode).toBe(400);
    const missingSupport = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/failure-dispositions/preview`, headers: ownerHeaders,
      payload: { requestId: 'dsp-preview-nosupport', expectedVersion: 3, payload: { rows: [{ criterionId: criteria[1].id, failureEvidenceId: failedEvidence.json().resourceId, outcome: 'resolved', reason: '已修复' }] } } });
    expect(missingSupport.statusCode).toBe(400);
    const preview = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/failure-dispositions/preview`, headers: ownerHeaders,
      payload: { requestId: 'dsp-preview', expectedVersion: 3, payload: { rows: [{ criterionId: criteria[1].id, failureEvidenceId: failedEvidence.json().resourceId, outcome: 'resolved', supportingEvidenceIds: [retest], reason: '补测通过，失败已解决' }] } } });
    expect(preview.statusCode).toBe(201);
    const agentConfirm = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/failure-dispositions/confirm`, headers: agentHeaders,
      payload: { requestId: 'dsp-confirm-agent', payload: { previewId: preview.json().resourceId } } });
    expect(agentConfirm.statusCode).toBe(403);
    const wrongPreview = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/confirm`, headers: ownerHeaders,
      payload: { requestId: 'dsp-wrong-review', payload: { previewId: preview.json().resourceId, complete: true } } });
    expect(wrongPreview.statusCode).toBe(400);
    expect(wrongPreview.json().code).toBe('PREVIEW_KIND_MISMATCH');
    await rm(retestPath);
    const missingSupportAttachment = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/failure-dispositions/confirm`, headers: ownerHeaders,
      payload: { requestId: 'dsp-confirm-missing', payload: { previewId: preview.json().resourceId } } });
    expect(missingSupportAttachment.statusCode).toBe(409);
    await writeFile(retestPath, retestContent);
    const confirmed = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/failure-dispositions/confirm`, headers: { ...ownerHeaders, authorization: 'Bearer not-the-agent-token' },
      payload: { requestId: 'dsp-confirm', payload: { previewId: preview.json().resourceId } } });
    expect(confirmed.statusCode).toBe(200);
    const reviewAfterDisposition = (await app.inject({ url: `/api/v1/changes/${changeId}/review`, headers: ownerHeaders })).json();
    expect(reviewAfterDisposition.criteria[1].decision).toBeNull();
    expect(reviewAfterDisposition.gate).toMatchObject({ canComplete: false, gaps: [{ index: 1, reason: 'unselected' }, { index: 2, reason: 'unselected' }] });
    expect(reviewAfterDisposition.criteria[0].dispositions).toEqual([]);
    const history = reviewAfterDisposition.criteria[1].dispositions;
    expect(history).toEqual([expect.objectContaining({ id: confirmed.json().resourceId, cycle: 1, baselineId, failureEvidenceId: failedEvidence.json().resourceId, failureCommit: headSha, outcome: 'resolved', supportingEvidenceIds: [retest], reason: '补测通过，失败已解决', actor: 'user' })]);
    const healthCheck = vi.spyOn(attachmentStorage, 'checkAttachmentHealth');
    try {
      const historyOnly = await app.inject({ url: `/api/v1/changes/${changeId}/review/failure-dispositions`, headers: ownerHeaders });
      expect(historyOnly.statusCode).toBe(200);
      expect(historyOnly.json().criteria[1].dispositions).toEqual(history);
      expect(healthCheck).not.toHaveBeenCalled();
      expect((await app.inject({ url: `/api/v1/changes/${changeId}/review`, headers: ownerHeaders })).statusCode).toBe(200);
      expect(healthCheck).toHaveBeenCalled();
    } finally { healthCheck.mockRestore(); }
    // 处置后条件二解除阻塞，最终验收完成
    const finalReviewPreview = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/preview`, headers: ownerHeaders,
      payload: { requestId: 'dsp-review-preview', payload: { selections: [
        { criterionId: criteria[0].id, mode: 'new', evidenceIds: [evidence1] },
        { criterionId: criteria[1].id, mode: 'new', evidenceIds: [retest] },
      ] } } });
    expect(finalReviewPreview.statusCode).toBe(201);
    expect(finalReviewPreview.json().gate).toEqual({ canComplete: true, gaps: [] });
    const complete = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/confirm`, headers: ownerHeaders,
      payload: { requestId: 'dsp-confirm-final', payload: { previewId: finalReviewPreview.json().resourceId, complete: true } } });
    expect(complete.statusCode).toBe(200);
    // 处置不把失败改为通过；失败证据仍可追溯
    const rows = (await app.inject({ url: `/api/v1/changes/${changeId}/evidence`, headers: ownerHeaders })).json().evidence as { id: string; result: string }[];
    expect(rows.find(item => item.id === failedEvidence.json().resourceId)!.result).toBe('failed');
    const exportStart = await app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}/exports`, headers: ownerHeaders, payload: { requestId: 'dsp-export' } });
    const operationId = exportStart.json().resourceId as string;
    expect((await app.inject({ url: `/api/v1/exports/${operationId}`, headers: ownerHeaders })).json().status).toBe('ready');
    const archive = await app.inject({ url: `/api/v1/exports/${operationId}/download`, headers: ownerHeaders });
    const restoreDir = await mkdtemp(join(tmpdir(), 'specmill-disposition-restore-')); dirs.push(restoreDir);
    const restoredApp = await buildApp({ dataDir: restoreDir, port: 43221, ownerToken: 'owner-token', agentToken: testAgentToken }); apps.push(restoredApp);
    await restoredApp.listen({ host: '127.0.0.1', port: 43221 });
    const restoreBase = { host: '127.0.0.1:43221', origin: 'http://127.0.0.1:43221' };
    const login = await restoredApp.inject({ method: 'POST', url: '/api/v1/session', headers: restoreBase, payload: { token: 'owner-token' } });
    const restoreHeaders = { ...restoreBase, cookie: login.headers['set-cookie'] as string, 'x-specmill-request': '1', 'content-type': 'application/octet-stream' };
    const restored = await restoredApp.inject({ method: 'POST', url: '/api/v1/restore?requestId=dsp-restore', headers: restoreHeaders, payload: archive.rawPayload });
    expect(restored.statusCode).toBe(201);
    const restoredReview = (await restoredApp.inject({ url: `/api/v1/changes/${changeId}/review`, headers: restoreHeaders })).json();
    expect(restoredReview.accepted).toBe(true);
    expect(restoredReview.criteria[1].dispositions).toEqual(history);
    expect((await restoredApp.inject({ url: '/api/v1/receipts/dsp-confirm-target', headers: restoreHeaders })).json()).toEqual(confirmedTarget.json());
    for (const response of [retestAttachment, failedRun, failedEvidence, target, proposal, preview, confirmed, finalReviewPreview, complete]) {
      const receipt = response.json() as { requestId: string; resourceId: string; recordVersion: number; committedAt: string };
      const recoveredReceipt = await restoredApp.inject({ url: `/api/v1/receipts/${receipt.requestId}`, headers: restoreHeaders });
      expect(recoveredReceipt.statusCode).toBe(200);
      expect(recoveredReceipt.json()).toEqual({ requestId: receipt.requestId, resourceId: receipt.resourceId, recordVersion: receipt.recordVersion, committedAt: receipt.committedAt });
    }
    // 继续实现端点只对 Reviewing 有效
    const continueStale = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/review/continue`, headers: ownerHeaders,
      payload: { requestId: 'dsp-continue', expectedVersion: complete.json().recordVersion } });
    expect(continueStale.statusCode).toBe(409);
    const reopened = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/reopen`, headers: ownerHeaders, payload: { requestId: 'dsp-reopen', expectedVersion: complete.json().recordVersion, payload: { baselineId, reason: '调整验收条件' } } });
    expect(reopened.statusCode).toBe(200);
    const updated = await app.inject({ method: 'PATCH', url: `/api/v1/changes/${changeId}`, headers: ownerHeaders, payload: { requestId: 'dsp-new-criteria', expectedVersion: reopened.json().recordVersion, payload: { title: '审阅变更', goal: '', scope: '', nonGoals: '', criteria: ['新条件'] } } });
    expect(updated.statusCode).toBe(200);
    const newBaseline = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/baselines`, headers: ownerHeaders, payload: { requestId: 'dsp-new-baseline', expectedVersion: updated.json().recordVersion, payload: { workspaceId, expectedBindingVersion: 1, path: 'spec.md', expectedSha256: createHash('sha256').update(specContent).digest('hex'), selection: '# 验收规格', criterionLinks: [null], previousSourceItemId: null } } });
    expect(newBaseline.statusCode).toBe(201);
    const newReview = (await app.inject({ url: `/api/v1/changes/${changeId}/review`, headers: ownerHeaders })).json();
    expect(newReview.criteria[0].dispositions).toEqual([]);
    expect(newReview.retiredDispositions).toEqual([expect.objectContaining({ criterionId: criteria[1].id, criterionText: '文档齐全', failureEvidenceId: failedEvidence.json().resourceId, reason: '补测通过，失败已解决', baselineId })]);
    const retiredHistory = await app.inject({ url: `/api/v1/changes/${changeId}/review/failure-dispositions`, headers: ownerHeaders });
    expect(retiredHistory.statusCode).toBe(200);
    expect(retiredHistory.json().retiredDispositions).toEqual(newReview.retiredDispositions);
    expect((await app.inject({ url: `/api/v1/changes/${changeId}/review/failure-dispositions`, headers: { host: headers.host } })).statusCode).toBe(401);
    void evidence1;
  }, 60000);
});
