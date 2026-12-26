import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { buildApp } from '../../src/server/app.js';

const headers = { host: '127.0.0.1:43127', origin: 'http://127.0.0.1:43127' };
const agent = { host: headers.host, authorization: 'Bearer agent-token', 'x-specmill-writer-token': 'a'.repeat(64) };
const empty = { writerActive: false, hasCheckpoint: false, executionCount: 0, evidenceCount: 0, handoffCount: 0, criterionCount: 0, draftAhead: false, acceptedWaivers: 0 };
const draft = { title: '测试变更', goal: '核对记录', scope: '', nonGoals: '', criteria: ['条件一', '条件二'] };
const spec = '# 规格\n冻结的原文片段\n';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'specmill-flow-'));
  const app = await buildApp({ dataDir: join(root, 'data'), port: 43127, ownerToken: 'owner-token', agentToken: 'agent-token' });
  onTestFinished(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const login = await app.inject({ method: 'POST', url: '/api/v1/session', headers, payload: { token: 'owner-token' } });
  const owner = { ...headers, cookie: login.headers['set-cookie'] as string, 'x-specmill-request': '1' };
  async function post(url: string, payload: object, auth: Record<string, string> = owner) {
    const response = await app.inject({ method: 'POST', url, headers: auth, payload });
    expect([200, 201], response.body).toContain(response.statusCode);
    return response.json();
  }
  async function project(name: string) {
    const id = (await post('/api/v1/projects', { name, requestId: 'project-' + name })).resourceId;
    return '/api/v1/projects/' + id;
  }
  async function create(project: string, requestId: string, criteria: string[] = []) {
    return (await post(project + '/changes', { requestId, expectedVersion: null, payload: { ...draft, criteria } })).resourceId;
  }
  async function workspace(project: string) {
    const path = join(root, 'repo');
    await mkdir(path);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
    execFileSync('git', ['init', '-q'], { cwd: path, windowsHide: true,
      env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'empty-config') } });
    await writeFile(join(path, 'spec.md'), spec);
    return (await post(project + '/workspaces', {
      requestId: 'bind', expectedVersion: null, payload: { workspaceId: null, path },
    })).resourceId;
  }
  async function list(project: string) {
    const response = await app.inject({ url: project + '/changes', headers: owner });
    expect(response.statusCode).toBe(200);
    return response.json().changes;
  }
  return { app, owner, post, project, create, workspace, list };
}

it('keeps draft fields compatible and counts the frozen criteria when later edits diverge', async () => {
  const { app, owner, post, project, create, workspace, list } = await fixture();
  const first = await project('A');
  expect(await list(first)).toEqual([]);
  const id = await create(first, 'change', draft.criteria);
  expect(await list(first)).toEqual([expect.objectContaining({ id, ...draft, flow: { ...empty, criterionCount: 2 } })]);
  const workspaceId = await workspace(first);
  const url = '/api/v1/changes/' + id;
  const baseline = await post(url + '/baselines', {
    requestId: 'freeze', expectedVersion: 1, payload: { workspaceId, expectedBindingVersion: 1, path: 'spec.md',
      expectedSha256: createHash('sha256').update(spec).digest('hex'), selection: '冻结的原文片段',
      criterionLinks: [null, null], previousSourceItemId: null },
  });
  const edited = await app.inject({ method: 'PATCH', url, headers: owner, payload: {
    requestId: 'edit', expectedVersion: 2, payload: { ...draft, criteria: ['新条件'] },
  } });
  expect(edited.statusCode).toBe(200);
  const changes = await list(first);
  expect(changes).toEqual([expect.objectContaining({ id, phase: 'Working', baselineId: baseline.resourceId,
    version: 3, criteria: ['新条件'], flow: { ...empty, criterionCount: 2, draftAhead: true } })]);
  expect(JSON.stringify(changes)).not.toMatch(/冻结的原文片段|条件一/);
}, 20000);

it('reports active writers separately from checkpoints and counts historical records once per change', async () => {
  const { app, post, project, create, workspace, list } = await fixture();
  const first = await project('A');
  const second = await project('B');
  const id = await create(first, 'active', draft.criteria);
  const other = await create(first, 'other');
  const unrelated = await create(second, 'unrelated');
  const workspaceId = await workspace(first);
  const url = '/api/v1/changes/' + id;
  const session = await post(url + '/writer-sessions', { requestId: 'start', expectedVersion: 1,
    payload: { workspaceId, expectedBindingVersion: 1, toolLabel: '仅会话可见' } }, agent);
  const grant = { writerSessionId: session.resourceId, generation: session.generation };
  const observed = await post('/api/v1/workspaces/' + workspaceId + '/observations', {
    ...grant, requestId: 'observe', expectedBindingVersion: 1, selectedUntracked: [],
  }, agent);
  const save = { ...grant, requestId: 'save', expectedVersion: 2, payload: { observationId: observed.resourceId,
    done: '仅保存点可见', failures: '无', unverified: '未验证', blockers: '无', nextSteps: '继续' } };
  const rejected = await app.inject({ method: 'POST', url: url + '/checkpoints', headers: agent,
    payload: { ...save, generation: grant.generation + 1, requestId: 'stale' } });
  expect(rejected.statusCode).toBe(409);
  const [current] = (await list(first)).filter((change: { id: string }) => change.id === id);
  expect(current.flow).toEqual({ ...empty, writerActive: true, criterionCount: 2 });
  await post(url + '/checkpoints', save, agent);
  const run = await post(url + '/executions', { ...grant, workspaceId, requestId: 'run',
    payload: { method: '仅执行可见', result: 'failed' } }, agent);
  for (const index of [1, 2]) {
    await post(url + '/evidence', { ...grant, requestId: 'evidence-' + index, payload: { executionId: run.resourceId,
      criterion: { kind: 'draft', revisionId: current.revisionId }, criterionIndex: index, result: 'failed', notes: '仅证据可见' } }, agent);
  }
  for (const requestId of ['snapshot-1', 'snapshot-1', 'snapshot-2']) await post(url + '/handoffs', { requestId });
  const total = { ...empty, hasCheckpoint: true, writerActive: true, criterionCount: 2, executionCount: 1, evidenceCount: 2, handoffCount: 2 };
  const rows = await list(first);
  expect(rows).toHaveLength(2);
  expect(rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ id, version: 3, flow: total }), expect.objectContaining({ id: other, flow: empty }),
  ]));
  expect(JSON.stringify(rows)).not.toMatch(/仅.+可见|claim_hash|writerToken/);
  expect(await list(second)).toEqual([expect.objectContaining({ id: unrelated, flow: empty })]);
  await post(url + '/cancel', { requestId: 'cancel', expectedVersion: 3, payload: { reason: '暂缓' } });
  await post(url + '/reopen', { requestId: 'reopen', expectedVersion: 4, payload: {} });
  expect(await list(first)).toContainEqual(expect.objectContaining({
    id, phase: 'Draft', cycle: 2, version: 5, flow: { ...total, writerActive: false },
  }));
}, 30000);
