import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtemp, link, unlink, rename, mkdir, writeFile, readFile, realpath, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import type { Ask, StudioOptions } from '../../src/server/studio/agents.js';
import * as executor from '../../src/server/workflow/executor.js';
import type { TicketView } from '../../src/shared/studio.js';
import { developmentHandoff } from '../../src/shared/studio-handoff.js';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildApp } from '../../src/server/app.js';
import * as runners from '../../src/server/studio/testing.js';
import { event, StudioStore } from '../../src/server/studio/store.js';

let root: string;
let server: Awaited<ReturnType<typeof buildApp>>;
const host = '127.0.0.1:43408';
const origin = 'http://' + host;
let cookie: string;
let ask: Ask;

async function boot(studio: StudioOptions = { ask: (input, signal) => ask(input, signal) }) {
  server = await buildApp({ dataDir: join(root, 'data'), port: 43408, ownerToken: 'owner', agentToken: 'agent', studio });
  const login = await server.inject({ method: 'POST', url: '/api/v1/session', headers: { origin, host }, payload: { token: 'owner' } });
  expect(login.statusCode).toBe(200);
  cookie = String(login.headers['set-cookie']).split(';')[0];
}
async function call(path: string, payload?: Record<string, unknown>, expected = 200, agent = false) {
  const response = await server.inject({ method: payload ? 'POST' : 'GET', url: '/api/v1/studio' + path,
    headers: { origin, host, 'x-specmill-request': '1', ...(agent ? { authorization: 'Bearer agent' } : { cookie }) },
    payload: payload && { requestId: randomUUID(), ...payload } });
  expect(response.statusCode, response.body.slice(0, 300)).toBe(expected);
  return response.json();
}

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'specmill-studio-test-')); await boot(); });
afterEach(async () => { await server?.close(); await rm(root, { recursive: true, force: true, maxRetries: 3 }); });

describe('project console', () => {
  it('keeps the original request, clarifications and a portable Markdown handoff through restart', async () => {
    const project = await call('/projects', { name: '订单管理' }, 201);
    const request = { requestId: randomUUID(), title: '导出订单', brief: '需要一个下载入口' };
    const create = '/projects/' + project.id + '/issues';
    const ticket = await call(create, request, 201);
    expect(ticket).toMatchObject({ number: 1, stage: 'clarify', version: 1, title: request.title });
    expect((await call(create, request, 201)).id).toBe(ticket.id);
    expect((await call(create, { ...request, title: '另一条' }, 409)).code).toBe('REQUEST_ID_CONFLICT');
    const path = '/issues/' + ticket.id;
    const clarify = { goal: '按筛选结果导出', scope: '只导出已支付订单', criteria: ['空结果有表头'],
      questions: [{ prompt: '格式？', answer: '' }] };
    await call(path, { kind: 'edit', expectedVersion: 1, ...clarify });
    expect((await call(path, { kind: 'confirm', expectedVersion: 2 }, 409)).code).toBe('OPEN_QUESTIONS');
    const save = { kind: 'edit', expectedVersion: 2, ...clarify, questions: [{ prompt: '格式？', answer: 'CSV' }] };
    const edited = await call(path, save);
    expect((await call(path, save, 409)).code).toBe('STALE_VERSION');
    await call(path, { kind: 'confirm', expectedVersion: 3 }, 403, true);
    const next = await call(path, { kind: 'confirm', expectedVersion: edited.version });
    expect(next).toMatchObject({ stage: 'develop', version: 4 });
    const md = await readFile(join(next.folder, 'NEXT.md'), 'utf8');
    for (const text of ['下载入口', '空结果有表头', 'CSV', '下一步']) expect(md).toContain(text);
    expect(await readFile(join(next.folder, 'history/0001.md'), 'utf8')).toContain('需要一个下载入口');
    expect((await call('')).issues).toHaveLength(1);
    await server.close();
    await boot();
    expect((await call(path, undefined, 200, true)).documents['NEXT.md']).toBe(md);
    expect((await call(path)).events).toHaveLength(4);
  });
});

it('retains numbered requirements past thirty, reports overflow without truncating the draft and rejects more than sixty', async () => {
  const project = await call('/projects', { name: '跟踪历史验收' }, 201);
  const { id } = await call('/projects/' + project.id + '/issues', { title: '跨多轮表单校验' }, 201);
  const { act, run, path } = actionsFor('/issues/' + id);
  const criteria = Array.from({ length: 61 }, (_, i) => '表单验收 ' + (i + 1));
  const fields = { goal: '保留旧规则', scope: '表单', questions: [] };
  const received: number[] = [];
  ask = async input => {
    const { spec } = JSON.parse(input.prompt.split('\nDATA\n').at(-1)!);
    received.push(spec.criteria.length);
    return JSON.stringify({ ...fields, goal: '扩展校验', criteria: criteria.slice(spec.criteria.length, spec.criteria.length + 2) });
  };
  const ok = await run('refine', { ...fields, worker: 'pi', criteria: criteria.slice(0, 30) });
  expect(ok.criteria).toEqual(criteria.slice(0, 32));
  const full = await run('refine', { ...fields, worker: 'pi', criteria: criteria.slice(0, 59) }, true);
  expect(full.error).toMatch(/60/);
  expect(full.goal).toBe(fields.goal);
  expect(full.criteria).toEqual(criteria.slice(0, 59));
  await act('refine', { ...fields, worker: 'pi', criteria: criteria.slice(0, 60) }, 400);
  await act('confirm', { ...fields, criteria }, 400);
  expect((await call(path)).criteria).toEqual(full.criteria);
  const frozen = await act('confirm', { ...fields, criteria: criteria.slice(0, 60) });
  expect(frozen.revisions[0].criteria).toEqual(criteria.slice(0, 60));
  expect(received).toEqual([30, 59]);
});

function git(dir: string, ...args: string[]) {
  return execFileSync('git', ['-C', dir, '-c', 'core.autocrlf=false', '-c', 'user.name=Test',
    '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=disabled', ...args],
  { encoding: 'utf8', windowsHide: true }).trim();
}
const plans = [
  { title: '求和实现', worker: 'codex', files: ['sum.cjs'], instructions: '导出加法函数' },
  { title: '自动化测试', worker: 'pi', files: ['sum.test.cjs'], instructions: '使用 node:test' },
];
const panel = [{ worker: 'codex', role: '正确性' }, { worker: 'pi', role: '边界条件' }];
const testCode = "require('node:test')('sum', () => require('node:assert').equal(require('./sum.cjs')(1,2), 3));\n";
async function repoTicket(crlf = false) {
  const repo = join(root, '示例 项目'); await mkdir(repo); git(repo, 'init', '-q');
  await writeFile(join(repo, 'README.md'), 'test\n');
  if (crlf) git(repo, 'config', 'core.autocrlf', 'true');
  await writeFile(join(repo, 'sum.cjs'), 'module.exports = () => 0;' + (crlf ? '\r\n' : '\n'));
  git(repo, '-c', 'core.autocrlf=' + crlf, 'add', '.'); git(repo, '-c', 'core.autocrlf=' + crlf, 'commit', '-qm', 'initial');
  const base = git(repo, 'rev-parse', 'HEAD');
  const project = await call('/projects', { name: '计算', repo }, 201);
  const item = await call('/projects/' + project.id + '/issues', { title: '两个数求和' }, 201);
  const path = '/issues/' + item.id;
  await call(path, { kind: 'confirm', expectedVersion: 1, goal: '实现加法', scope: '整数', questions: [], criteria: ['1 + 2 = 3'] });
  return { base, repo, project, ...actionsFor(path) };
}
function actionsFor(path: string) {
  async function act(kind: string, fields: Record<string, unknown> = {}, status = 200): Promise<TicketView> {
    const ticket = await call(path);
    return call(path, { kind, expectedVersion: ticket.version, ...fields }, status);
  }
  async function wait() {
    for (let i = 0; i < 400; i++) {
      const state: TicketView = await call(path);
      if (!state.job) return state;
      await delay(55);
    }
    throw Error('job timed out');
  }
  async function run(kind: string, data: Record<string, unknown> = {}, allowError = false) {
    const started = await act(kind, data);
    expect(started.job?.kind).toBe(kind);
    const state = await wait();
    if (!allowError) expect(state.error).toBeUndefined();
    return state;
  }
  return { path, act, run, wait };
}
async function practice() {
  await call('/example', {});
  const { issues } = await call('');
  const test = issues.find((i: TicketView) => i.stage === 'test');
  expect(test).toBeDefined();
  const ops = actionsFor('/issues/' + test.id);
  const issue: TicketView = await call(ops.path);
  const { directory, target } = issue.rounds[0];
  return { ...ops, directory: directory!, target: target! };
}

function flowAgent(calls: string[]): Ask {
  return async ({ purpose, worker }) => {
    calls.push(purpose + ':' + worker);
    if (purpose === 'develop') return JSON.stringify({ summary: '已完成', edits: [worker === 'codex'
      ? { path: 'sum.cjs', content: 'module.exports = (a,b) => a+b;\n' }
      : { path: 'sum.test.cjs', content: testCode.replace("'sum'", "'[S-001.V1.C1] sum'") }] });
    if (purpose === 'review') return JSON.stringify({ summary: '独立检查', findings: [] });
    if (purpose === 'discuss') return JSON.stringify({ reasoning: '核对完成', fix: [] });
    throw new Error('unexpected call');
  };
}

describe('continuous delivery preparation', () => {
  it('shares a single retry across concurrent tasks and never replenishes it on resume', async () => {
    const { act, wait, base } = await repoTicket();
    const permit = { base, runner: 'node', trusted: true, review: true };
    let calls = 0;
    ask = async () => { calls++; return 'bad'; };
    await act('startFlow', { ...permit, tasks: plans, retryInvalid: true });
    const blocked = await wait();
    expect(calls).toBe(3);
    expect(blocked.pausedFlow?.retry).toBe('used');
    expect(blocked.rounds[0].tasks.map(t => t.status)).toEqual(['error', 'error']);
    await act('resumeFlow', { ...permit, retryInvalid: true }, 409);
    await act('resumeFlow', permit);
    const retried = await wait();
    expect(calls).toBe(5);
    expect(retried.events.filter(e => e.title.includes('自动重试'))).toHaveLength(1);
  }, 45000);

  it.each(['unknown', 'scope', 'edited'])('does not autonomously repeat a call after %s', async kind => {
    const { act, wait, base } = await repoTicket();
    let calls = 0;
    ask = async ({ repo }) => {
      calls++;
      if (kind === 'unknown') throw new Error('request may have been processed');
      if (kind === 'scope') return JSON.stringify({ summary: 'wrong', edits: [{ path: 'README.md', content: 'bad' }] });
      await writeFile(join(repo, 'sum.cjs'), 'local edit');
      return 'not JSON';
    };
    await act('startFlow', { runner: 'node', base, trusted: true, review: true, retryInvalid: true, tasks: [plans[0]] });
    const state = await wait();
    expect(state.error).toBeTruthy();
    if (kind !== 'unknown') expect(state.errorCode).toBe(kind === 'scope' ? 'OUT_OF_SCOPE' : 'DIRTY');
    expect(state.rounds[0].tasks[0].commit).toBeUndefined();
    expect(calls).toBe(1);
    expect(state.events.filter(e => e.title.includes('自动重试'))).toHaveLength(0);
  }, 30000);

  it('retries one rejected reply with the same inputs, counts both receipts, and never stores the raw reply', async () => {
    const { act, wait, base } = await repoTicket();
    await server.close();
    const pi = join(root, 'pi.js');
    await writeFile(pi, '');
    vi.stubEnv('SPECMILL_CODEX_BIN', process.execPath);
    vi.stubEnv('SPECMILL_PI_BIN', pi);
    vi.stubEnv('SPECMILL_PI_MODEL', 'test/local');
    const received: string[] = [];
    const agent = flowAgent([]);
    const cli = vi.spyOn(executor, 'askAgent').mockImplementation(async ({ executor: worker, prompt, repo }) => {
      if (!worker) throw Error('Missing executor');
      const packet = prompt.split('\nDATA\n').at(-1)!;
      const purpose = packet.includes('"opinions":') ? 'discuss' : packet.includes('"role":') ? 'review' : 'develop';
      const invalid = worker === 'pi' && purpose === 'develop' && !received.length;
      if (worker === 'pi' && purpose === 'develop') received.push(packet);
      const output = invalid ? 'private invalid JSON' : await agent({ purpose, worker, prompt, repo }, new AbortController().signal);
      return { output, evidence: { executor: worker, protocol: 1, durationMs: 120, usage: { inputTokens: 4, outputTokens: 5 } } };
    });
    try {
      await boot({});
      await act('startFlow', { runner: 'node', base, trusted: true, review: true, retryInvalid: true, tasks: plans });
      const state = await wait();
      expect(state.error).toBeUndefined();
      expect(state.stage).toBe('accept');
      expect(received).toHaveLength(2);
      expect(received[0]).toBe(received[1]);
      expect(cli).toHaveBeenCalledTimes(7);
      expect(state.events.filter(e => e.run)).toHaveLength(7);
      expect(state.events.filter(e => e.title.includes('自动重试'))).toHaveLength(1);
      expect(JSON.stringify(state)).not.toContain('private invalid JSON');
    } finally { cli.mockRestore(); vi.unstubAllEnvs(); }
  }, 50000);

  it('protects uncollected work and retires recovery when the owner changes the plan', async () => {
    const { base, act, path, wait } = await repoTicket();
    const permit = { runner: 'node', trusted: true, review: true, base };
    const calls: string[] = [];
    const agent = flowAgent(calls);
    ask = async (input, signal) => input.worker === 'pi' ? 'invalid' : agent(input, signal);
    await act('startFlow', { ...permit, tasks: plans });
    const paused = await wait();
    const dir = paused.rounds[0].tasks[1].directory!;
    const local = join(dir, 'sum.test.cjs');
    await writeFile(local, '// someone is working here\n');
    ask = agent;
    await act('resumeFlow', permit);
    const blocked = await wait();
    expect(blocked.errorCode).toBe('DIRTY');
    expect(calls).toEqual(['develop:codex']);
    expect(blocked.rounds[0].tasks[1].directory).toBe(dir);
    expect(await readFile(local, 'utf8')).toContain('someone');
    await act('replan', { reason: '改为手动处理' });
    expect((await call(path)).pausedFlow).toBeUndefined();
    await act('resumeFlow', permit, 409);
  }, 45000);

  it.each(['review', 'discuss'])('recovers a partial %s wave without repeating saved replies or the tests', async phase => {
    const { base, act, path, wait } = await repoTicket();
    const permit = { runner: 'node', trusted: true, review: true, base };
    const calls: string[] = [];
    const agent = flowAgent(calls);
    ask = async (input, signal) => {
      if (input.worker === 'pi' && input.purpose === phase) {
        calls.push(phase + ':pi');
        return 'not JSON';
      }
      return agent(input, signal);
    };
    await act('startFlow', { ...permit, tasks: plans });
    const partial = await wait();
    expect(partial.errorCode).toBe('BAD_AGENT_REPLY');
    const panel = partial.rounds[0].review!;
    expect(phase === 'review' ? panel.opinions[0]?.withheld : panel.votes[0][0]?.withheld).toBe(true);
    await server.close(); await boot();
    const saved = await call(path);
    expect(saved.rounds[0].review).toEqual(panel);
    expect(saved.job).toBeUndefined();
    ask = agent;
    await act('resumeFlow', permit);
    const done = await wait();
    expect(done.error).toBeUndefined();
    expect(done.stage).toBe('accept');
    expect(done.rounds[0].tests).toEqual(partial.rounds[0].tests);
    expect(done.rounds[0].review!.votes).toHaveLength(1);
    expect(calls.filter(x => x === phase + ':codex')).toHaveLength(1);
    expect(calls.filter(x => x === phase + ':pi')).toHaveLength(2);
    expect(calls).toHaveLength(7);
  }, 45000);

  it('leaves completed commits intact and resumes only an interrupted branch after a restart', async () => {
    const { base, path, act, wait } = await repoTicket();
    const calls: string[] = [];
    const agent = flowAgent(calls);
    let arrived!: () => void;
    const ready = new Promise<void>(resolve => { arrived = resolve; });
    ask = async (input, signal) => {
      if (input.worker === 'pi') {
        arrived();
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      }
      return agent(input, signal);
    };
    const permit = { runner: 'node', trusted: true, review: true, base };
    const start = await act('startFlow', { ...permit, tasks: [plans[0], { ...plans[1], inputs: ['sum.cjs'] }] });
    await ready;
    await act('cancel', { jobId: start.job!.id });
    await server.close();
    ask = agent;
    await boot();
    const stopped: TicketView = await call(path);
    expect(stopped.job).toBeUndefined();
    expect(stopped.pausedFlow).toMatchObject({ runner: 'node', base, revision: 1 });
    const [saved, interrupted] = stopped.rounds[0].tasks;
    expect(saved.commit).toBeTruthy();
    expect(interrupted.status).toBe('error');
    expect(interrupted.commit).toBeUndefined();
    expect(calls).toEqual(['develop:codex', 'develop:pi']);
    await act('resumeFlow', { ...permit, base: '0'.repeat(40) }, 409);
    await act('resumeFlow', { ...permit, runner: 'npm' }, 409);
    await act('resumeFlow', { ...permit, trusted: false }, 400);
    await act('resumeFlow', { ...permit, tasks: plans }, 400);
    const resume = { ...permit, kind: 'resumeFlow', expectedVersion: stopped.version, requestId: randomUUID() };
    await call(path, resume, 403, true);
    const next = await call(path, resume);
    expect(next.job.id).not.toBe(start.job!.id);
    expect((await call(path, resume)).job.id).toBe(next.job.id);
    await act('cancel', { jobId: start.job!.id }, 409);
    const end = await wait();
    expect(end.error).toBeUndefined();
    expect(end.pausedFlow).toBeUndefined();
    expect(end.stage).toBe('accept');
    expect(end.rounds[0].tasks[0].commit).toBe(saved.commit);
    expect(end.rounds[0].tasks[1].directory).not.toBe(interrupted.directory);
    expect(end.rounds[0].tests).toHaveLength(1);
    expect(calls.slice(0, 3)).toEqual(['develop:codex', 'develop:pi', 'develop:pi']);
    expect(calls).toHaveLength(7);
    await act('resumeFlow', permit, 409);
  }, 60000);

  it('ties consent to one visible plan, retains a readable checkpoint per event, and never accepts CLI approval', async () => {
    const { base, repo, path, act, wait } = await repoTicket();
    const fields = { tasks: plans, base, runner: 'node', trusted: true, review: true };
    const calls: string[] = [];
    ask = flowAgent(calls);
    await call(path, { ...fields, kind: 'startFlow', expectedVersion: 2 }, 403, true);
    for (const invalid of [{ trusted: false }, { review: false }, { runner: 'manual' }, { runner: 'shell' },
      { tasks: [{ ...plans[0], worker: 'manual' }] }]) {
      await act('startFlow', { ...fields, ...invalid }, 400);
    }
    await writeFile(join(repo, 'README.md'), 'new\n');
    git(repo, 'commit', '-qam', 'changed');
    expect((await call(path, { ...fields, expectedVersion: 2, kind: 'startFlow' }, 409)).code).toBe('BASE_MOVED');
    expect(calls).toEqual([]);
    expect((await call(path)).rounds[0].tasks).toEqual([]);
    const { job } = await act('startFlow', { ...fields, runner: 'npm', base: git(repo, 'rev-parse', 'HEAD') });
    expect(job?.flow?.runner).toBe('npm');
    const paused = await wait();
    expect(paused.stage).toBe('test');
    expect(paused.rounds[0].tests).toEqual([]);
    expect(paused.events.at(-1)?.detail).toContain('测试方式');
    expect(calls).toHaveLength(2);
    for (const e of paused.events) {
      expect((await call(path + '/history/' + e.version)).markdown).toContain('两个数求和');
    }
  }, 45000);

  it('runs the explicitly approved plan, tests and two review waves under one operation and stops at acceptance', async () => {
    const { repo, path, base, wait } = await repoTicket();
    const calls: string[] = [];
    ask = flowAgent(calls);
    const input = { kind: 'startFlow', requestId: randomUUID(), expectedVersion: 2, base,
      tasks: plans, runner: 'node', trusted: true, review: true };
    const started = await call(path, input);
    expect(started.job.kind).toBe('develop');
    expect((await call(path, input)).job.id).toBe(started.job.id);
    const ready = await wait();
    expect(ready.error).toBeUndefined();
    expect(ready.stage).toBe('accept');
    expect(ready.rounds).toHaveLength(1);
    const round = ready.rounds[0];
    expect(round.tests).toMatchObject([{ command: 'node --test', passed: true, target: round.target }]);
    expect(round.evidence).toMatchObject([{ criterion: 1, via: 'case' }]);
    expect(round.review).toMatchObject({ target: round.target, state: 'approved' });
    expect(round.deliveredAt).toBeUndefined();
    expect(ready.applied).toBeUndefined();
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(base);
    expect((await call(path, input)).version).toBe(ready.version);
    expect(calls.sort()).toEqual(['develop:codex', 'develop:pi', 'discuss:codex', 'discuss:pi', 'review:codex', 'review:pi']);
  }, 45000);
});

describe('test recommendations', () => {
  it.each([
    ['npm', { 'package.json': JSON.stringify({ scripts: { test: 'node --test --test-name-pattern=private-value' } }) }, 'sum.cjs'],
    ['node', { 'package.json': '{"scripts":{"test":"echo \\"Error: no test specified\\" && exit 1"}}', 'sum.test.cjs': testCode }, 'sum.cjs'],
    ['python', { 'test_sum.py': 'import unittest\n', 'pyproject.toml': '' }, 'test_sum.py'],
    ['python', { 'tests/__init__.py': '', 'tests/test_sum.py': 'from unittest import TestCase' }, 'tests/test_sum.py'],
    ['maven', { 'pom.xml': '<project/>', 'package.json': '{"scripts":{"test":"vitest run"}}', 'App.java': '' }, 'App.java'],
    ['npm', { 'pom.xml': '<project/>', 'package.json': '{"scripts":{"test":"vitest run"}}' }, 'sum.cjs'],
    [undefined, { 'pom.xml': '<project/>', 'package.json': '{"scripts":{"test":"vitest run"}}' }, 'README.md'],
    [undefined, { 'package.json': '{', 'sub/pom.xml': '', 'test_sum.py': 'import pytest\n' }, 'sum.cjs'],
    [undefined, { 'package.json': JSON.stringify({ scripts: { test: 'npm run private-value' }, pad: 'x'.repeat(140000) }) }, 'sum.cjs'],
  ] as const)('uses the frozen tree for %s (#%#) and never infers permission', async (expected, extra, focus) => {
    const { repo, run, act } = await repoTicket();
    for (const [file, text] of Object.entries(extra)) {
      if (file.includes('/')) await mkdir(join(repo, file.split('/')[0]), { recursive: true });
      await writeFile(join(repo, file), text);
    }
    git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'test configuration');
    const base = git(repo, 'rev-parse', 'HEAD');
    await writeFile(join(repo, 'package.json'), '{}');
    await writeFile(join(repo, 'pom.xml'), 'local only');
    const state = await run('baseline', { base, files: [focus] });
    expect(state.rounds[0].suggestedRunner).toBe(expected);
    expect(state.rounds[0].tests).toEqual([]);
    expect(JSON.stringify(state)).not.toContain('private-value');
    if (expected === 'npm') expect(state.documents['NEXT.md']).toContain('npm test');
    if (expected) expect(await act('test', { runner: expected }, 400)).toMatchObject({ code: 'NEED_TRUST' });
  });
});

it('verifies an existing feature on the selected commit without manufacturing a patch or sending unrelated files', async () => {
  const { repo, path, project, act, run } = await repoTicket();
  await writeFile(join(repo, 'sum.cjs'), 'module.exports = (x,y) => x+y;\n');
  await writeFile(join(repo, 'sum.test.cjs'), testCode.replace("'sum'", "'1 + 2 = 3'"));
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'existing implementation');
  const base = git(repo, 'rev-parse', 'HEAD');
  const files = ['sum.cjs', 'sum.test.cjs'];
  await writeFile(join(repo, 'sum.cjs'), 'uncommitted local edits\n');
  const checked = await run('baseline', { base, files });
  expect(checked.stage).toBe('test');
  expect(checked.rounds[0]).toMatchObject({ baseline: true, parent: base, target: base, tasks: [], files, tests: [] });
  expect(checked.rounds[0].directory).not.toBe(repo);
  expect(await call(path + '/diff')).toMatchObject({ diff: '', target: base, files });
  expect((await call(path + '/files')).base).toBe(base);
  const tested = await run('test', { runner: 'node', trusted: true });
  expect(tested.rounds[0].tests[0]).toMatchObject({ target: base, passed: true });
  const messages: string[] = [];
  ask = async ({ purpose, prompt }) => {
    messages.push(prompt);
    return JSON.stringify(purpose === 'review' ? { summary: '检查现有功能', findings: [] } : { reasoning: '一致', fix: [] });
  };
  await run('review', { panel });
  expect(messages).toHaveLength(4);
  for (const prompt of messages) {
    expect(prompt).toContain('module.exports = (x,y) => x+y;');
    expect(prompt).not.toMatch(/README\.md|uncommitted local edits/);
  }
  const done = await act('accept', { target: base, spec: { mode: 'add', edition: 0 } });
  expect(done.documents['07-交付.md']).toContain('核验已有功能');
  expect((await act('apply', { target: base, confirmed: true }, 409))).toMatchObject({ code: 'NO_CHANGES' });
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(base);
  expect(await readFile(join(repo, 'sum.cjs'), 'utf8')).toBe('uncommitted local edits\n');
  const handoff = await call('/projects/' + project.id + '/handoff');
  expect(handoff.comparison.differences['S-001-R1']).toEqual([]);
  const next = await call('/projects/' + project.id + '/issues', {
    title: '扩大加法范围', fromIssue: done.id, expectedVersion: done.version, previous: { checks: [] },
  }, 201);
  expect(next.previous.checks).toEqual([{ text: '1 + 2 = 3', regression: {
    command: 'node --test', cases: [{ name: '1 + 2 = 3' }],
  } }]);
  expect(next.rounds).toEqual([]);
  const follow = actionsFor('/issues/' + next.id);
  await follow.act('confirm', { goal: '支持负数', scope: '', questions: [], criteria: ['1 + 2 = 3', '1 + 2 = 3'] }, 400);
  await follow.act('confirm', { goal: '支持负数', scope: '', questions: [], criteria: ['负数求和', '1 + 2 = 3'] });
  ask = async ({ prompt }) => {
    const data = JSON.parse(prompt.split('\nDATA\n').at(-1)!);
    expect(data).toMatchObject({ newCriteria: [1], spec: { regressionCriteria: [2] } });
    return JSON.stringify({ tasks: [{ ...plans[0], checks: [2, 1] }, { ...plans[1], checks: [2] }] });
  };
  const plan = await follow.run('plan', { worker: 'codex', base, includePaths: true });
  expect(plan.suggestions?.map(t => t.checks)).toEqual([[1], undefined]);
  expect(plan.rounds[0].tasks).toEqual([]);
  const assigned = await follow.act('savePlan', { base, tasks: [{ ...plans[0], checks: [2] }] });
  expect(assigned.suggestions?.[0].checks).toEqual([2]);
  await server.close(); await boot();
  expect((await call(follow.path)).previous).toEqual(next.previous);
  expect((await call(follow.path)).documents['NEXT.md']).toContain('本轮需重跑');
}, 45000);

it('can verify revised criteria until development or verification actually starts', async () => {
  const { act, run, base, repo } = await repoTicket();
  const files = ['sum.cjs'];
  await act('savePlan', { tasks: plans });
  await act('revise', { reason: '先核验仓库现状' });
  await act('confirm', { goal: '记录初始行为', scope: '', questions: [], criteria: ['起始值为 0'] });
  const ready = await run('baseline', { base, files });
  expect(ready.rounds).toHaveLength(2);
  expect(ready.rounds[0].target).toBeUndefined();
  expect(ready.rounds[1]).toMatchObject({ revision: 2, target: base, baseline: true, tasks: [], tests: [] });
  expect(ready.revisions.map(r => r.criteria)).toEqual([['1 + 2 = 3'], ['起始值为 0']]);
  await act('return', { reason: '补测试' });
  expect(await act('baseline', { base, files }, 409)).toMatchObject({ code: 'BASELINE_LOCKED' });
  expect(git(repo, 'status', '--porcelain')).toBe('');
}, 35000);

it('cannot switch a started task to verification by reconfirming requirements', async () => {
  const { act, run, base } = await repoTicket();
  const started = await run('develop', { base, tasks: [{ ...plans[0], worker: 'manual' }] });
  expect(started.rounds[0].tasks[0].directory).toBeTruthy();
  await act('revise', { reason: '明确输入' });
  await act('confirm');
  expect(await act('baseline', { base, files: ['sum.cjs'] }, 409)).toMatchObject({ code: 'BASELINE_LOCKED' });
}, 35000);

it('rejects a stale checkout, missing files and unsafe paths before verifying existing code', async () => {
  const { act, run, repo, base, path } = await repoTicket();
  const files = ['sum.cjs'];
  await act('baseline', { base, files: [] }, 400);
  await act('baseline', { base, files: ['.env', ...files] }, 400);
  await act('baseline', { base, files: ['../outside'] }, 400);
  await act('baseline', { base, files: [...files, ...files] }, 400);
  await call(path, { kind: 'baseline', base, files, expectedVersion: 2 }, 403, true);
  git(repo, 'commit', '--allow-empty', '-qm', 'new base');
  expect((await run('baseline', { base, files }, true)).errorCode).toBe('BASE_MOVED');
  const head = git(repo, 'rev-parse', 'HEAD');
  const missing = await run('baseline', { base: head, files: ['gone.cjs'] }, true);
  expect(missing).toMatchObject({ errorCode: 'MISSING_REFERENCE', stage: 'develop', base: '' });
  expect(missing.rounds[0].target).toBeUndefined();
  await writeFile(join(repo, 'gone.cjs'), 'module.exports = 3;\n');
  git(repo, 'add', 'gone.cjs'); git(repo, 'commit', '-qm', 'add missing file');
  const latest = git(repo, 'rev-parse', 'HEAD');
  const ready = await run('baseline', { base: latest, files: ['gone.cjs'] });
  expect(ready.rounds[0].target).toBe(latest);
  await act('return', { reason: '还需要覆盖负数' });
  await act('baseline', { base: head, files }, 409);
}, 45000);

it('uses only the selected result of a peer task and merges each change exactly once', async () => {
  const { base, repo, run } = await repoTicket();
  const sequence: string[] = [];
  let request = '';
  ask = async ({ worker, prompt }) => {
    sequence.push(worker);
    if (worker === 'codex') return JSON.stringify({ summary: '已实现', edits: [
      { path: 'sum.cjs', content: 'module.exports = (x,y) => x+y;\n' },
      { path: 'README.md', content: 'private implementation note\n' },
    ] });
    request = prompt;
    return JSON.stringify({ summary: '补测试', edits: [{ path: 'sum.test.cjs', content: testCode }] });
  };
  // Display order is independent of execution order. The consumer is listed first.
  const developed = await run('develop', { base, tasks: [
    { ...plans[1], inputs: ['sum.cjs'] },
    { ...plans[0], files: ['sum.cjs', 'README.md'] },
  ] });
  expect(sequence).toEqual(['codex', 'pi']);
  const [tests, implementation] = developed.rounds[0].tasks;
  const packet = JSON.parse(request.split('\nDATA\n').at(-1)!);
  expect(packet.files).toContainEqual({ path: 'sum.cjs', writable: false, content: 'module.exports = (x,y) => x+y;\n' });
  expect(request).not.toContain('private implementation note');
  expect(tests.directory).not.toBe(implementation.directory);
  expect(await readFile(join(tests.directory!, 'README.md'), 'utf8')).toBe('test\n');
  expect(git(tests.directory!, 'rev-parse', 'HEAD^')).toBe(tests.start);
  expect(git(tests.directory!, 'diff', '--name-only', tests.start!, 'HEAD')).toBe('sum.test.cjs');
  const merged = (await run('integrate')).rounds[0];
  expect(merged.files?.sort()).toEqual(['README.md', 'sum.cjs', 'sum.test.cjs']);
  expect(await readFile(join(merged.directory!, 'README.md'), 'utf8')).toBe('private implementation note\n');
  expect((await run('test', { runner: 'node', trusted: true })).stage).toBe('review');
  expect(git(repo, 'status', '--porcelain')).toBe('');
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(base);
}, 60000);

it('rejects ambiguous or cyclical dependencies before saving or starting any work', async () => {
  const { path, act } = await repoTicket();
  const current = await call(path);
  let calls = 0;
  ask = async () => { calls++; throw Error('unexpected call'); };
  const consumer = { ...plans[1], inputs: ['sum.cjs'] };
  for (const tasks of [
    [consumer], [{ ...plans[0], inputs: ['sum.cjs'] }],
    [plans[0], { ...consumer, inputs: ['sum.cjs', 'sum.cjs'] }],
    [plans[0], { ...consumer, context: ['SUM.cjs'] }],
    [{ ...plans[0], inputs: ['sum.test.cjs'] }, consumer],
    [{ ...plans[0], inputs: ['README.md'] }, consumer, { ...plans[1], files: ['README.md'], inputs: ['sum.test.cjs'] }],
  ]) {
    for (const kind of ['savePlan', 'develop']) {
      expect(await act(kind, { tasks }, 400)).toMatchObject({ code: 'INVALID_DEPENDENCY' });
    }
  }
  expect(await act('develop', { tasks: [plans[0], { ...consumer, inputs: ['.env'] }] }, 400)).toMatchObject({ code: 'UNSAFE_PATH' });
  expect(await act('develop', { tasks: [plans[0], { ...consumer, files: ['SUM.cjs'] }] }, 400)).toMatchObject({ code: 'FILE_OVERLAP' });
  expect(await act('develop', { tasks: plans, index: 0 }, 409)).toMatchObject({ code: 'NO_TASKS' });
  expect((await call(path)).version).toBe(current.version);
  expect(calls).toBe(0);
});

it('waits for confirmation after manual collection and uses the saved commit across restart', async () => {
  const { act, path, run } = await repoTicket();
  const prompts: string[] = [];
  ask = async ({ prompt }) => {
    prompts.push(prompt);
    return JSON.stringify({ summary: '测试', edits: [{ path: 'sum.test.cjs', content: testCode }] });
  };
  const inputs = ['sum.cjs', 'spec/api.md'];
  const tasks = [{ ...plans[0], worker: 'manual', files: inputs }, { ...plans[1], inputs }];
  const saved = await act('savePlan', { tasks });
  expect(saved.documents['03-开发.md']).toContain('本轮只读');
  const start = await run('develop', { tasks: saved.suggestions });
  expect(start.events.find(e => e.title === '正在开发')?.detail).toBe('任务 1 · 只准备目录，不调用 Agent');
  const [producer, consumer] = start.rounds[0].tasks;
  expect(producer.status).toBe('manual');
  expect(consumer).toMatchObject({ status: 'waiting', inputs });
  expect(consumer.directory).toBeUndefined();
  await act('develop', { index: 1, worker: 'manual' }, 409);
  await act('collect', { index: 1 }, 409);
  await act('develop', { resume: true }, 409);
  const dir = producer.directory!;
  await mkdir(join(dir, 'spec'));
  await writeFile(join(dir, 'spec/api.md'), 'approved interface\n');
  await writeFile(join(dir, 'sum.cjs'), 'module.exports = (x, y) => x + y;\n');
  const ready = await run('collect', { index: 0 });
  const commit = ready.rounds[0].tasks[0].commit!;
  await writeFile(join(dir, 'spec/api.md'), 'uncommitted note');
  await server.close(); await boot();
  expect((await call('')).issues[0]).toMatchObject({ next: '继续开发', attention: 'decision', progress: '1/2' });
  const state: TicketView = await call(path);
  expect(state.documents['NEXT.md']).toContain('继续开发');
  expect(state.documents['NEXT.md']).toContain('任务 1 · ' + commit);
  await act('develop', {}, 409);
  expect(prompts).toEqual([]);
  const done = await run('develop', { resume: true });
  expect(done.events.filter(e => e.title === '正在开发').at(-1)?.detail).toBe('任务 2 · 最多调用 Agent 1 次');
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain('approved interface');
  expect(prompts[0]).not.toContain('uncommitted note');
  expect(done.rounds[0].tasks[0].commit).toBe(commit);
  expect(done.rounds[0].tasks[1].status).toBe('done');
  await act('develop', { resume: true }, 409);
  expect(prompts).toHaveLength(1);
}, 60000);

it('retains independent results on failure and limits recovery to the chosen task until resumed', async () => {
  const { act, run } = await repoTicket();
  const calls: string[] = [];
  let fail = true;
  ask = async ({ prompt }) => {
    const { title } = JSON.parse(prompt.split('\nDATA\n').at(-1)!);
    calls.push(title);
    if (title === '说明') return JSON.stringify({ summary: '文档', edits: [{ path: 'README.md', content: 'new docs' }] });
    if (fail) throw Error('failed provider');
    return JSON.stringify({ summary: '实现', edits: [{ path: 'sum.cjs', content: 'module.exports = (x, y) => x + y;\n' }] });
  };
  const failed = await run('develop', { tasks: [
    plans[0], { ...plans[1], inputs: ['sum.cjs', 'README.md'] },
    { ...plans[0], title: '说明', files: ['README.md'] },
  ] }, true);
  const rows = failed.rounds[0].tasks;
  expect(rows.map(t => t.status)).toEqual(['error', 'waiting', 'done']);
  expect(calls.sort()).toEqual(['求和实现', '说明']);
  await act('develop', { resume: true }, 409);
  await act('develop', {}, 409);
  fail = false;
  const retry = await run('develop', { index: 0 });
  expect(retry.rounds[0].tasks.map(t => t.status)).toEqual(['done', 'waiting', 'done']);
  expect(retry.rounds[0].tasks[2].commit).toBe(rows[2].commit);
  expect(calls).toHaveLength(3);
  const bad = await run('develop', { resume: true }, true);
  expect(bad.errorCode).toBe('OUT_OF_SCOPE');
  expect(calls.at(-1)).toBe('自动化测试');
  const manual = await run('develop', { index: 1, worker: 'manual' });
  const task = manual.rounds[0].tasks[1];
  const handoff = developmentHandoff(manual, task);
  expect(handoff).toContain('起点 ' + task.start);
  expect(handoff).toContain('任务 3 · ' + rows[2].commit);
  expect(handoff).not.toContain(rows[2].directory);
  const dir = task.directory!;
  expect(await readFile(join(dir, 'README.md'), 'utf8')).toBe('new docs');
  await writeFile(join(dir, 'sum.test.cjs'), testCode);
  await writeFile(join(dir, 'README.md'), 'changed');
  expect((await run('collect', { index: 1 }, true)).errorCode).toBe('OUT_OF_SCOPE');
  await writeFile(join(dir, 'README.md'), 'new docs');
  await run('collect', { index: 1 });
  expect((await run('integrate')).stage).toBe('test');
  expect(calls).toHaveLength(4);
}, 90000);

it('stops a chain mid-flight, ignores a late reply and keeps unrelated inputs at the original round version', async () => {
  const { act, path, run } = await repoTicket();
  const calls: string[] = [];
  let paused = true;
  let reached!: () => void;
  const ready = new Promise<void>(resolve => { reached = resolve; });
  ask = async ({ prompt }, signal) => {
    const { title } = JSON.parse(prompt.split('\nDATA\n').at(-1)!);
    calls.push(title);
    if (title === '求和实现') return JSON.stringify({ summary: '实现', edits: [
      { path: 'sum.cjs', content: 'module.exports = (x,y) => x+y;\n' },
    ] });
    if (title === '自动化测试') {
      if (paused) {
        reached();
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      }
      return JSON.stringify({ summary: '完成测试', edits: [{ path: 'sum.test.cjs', content: testCode }] });
    }
    expect(prompt).toContain('module.exports = () => 0;');
    expect(prompt).not.toContain('=> x+y;');
    expect(prompt).toContain("require('node:test')");
    return JSON.stringify({ summary: '已说明', edits: [{ path: 'README.md', content: 'docs' }] });
  };
  const tasks = [plans[0], { ...plans[1], inputs: ['sum.cjs'] },
    { ...plans[0], title: '说明', files: ['README.md'], inputs: ['sum.test.cjs'], context: ['sum.cjs'] }];
  const start = await act('develop', { tasks });
  await ready;
  const original = (await call(path)).rounds[0].tasks[0].commit;
  await act('cancel', { jobId: start.job!.id });
  await server.close(); await boot();
  const stopped: TicketView = await call(path);
  const [done, interrupted, waiting] = stopped.rounds[0].tasks;
  expect(done.commit).toBe(original);
  expect(interrupted.status).toBe('error');
  expect(interrupted.commit).toBeUndefined();
  expect(git(interrupted.directory!, 'status', '--porcelain')).toBe('');
  expect(waiting.status).toBe('waiting');
  expect(waiting.directory).toBeUndefined();
  expect(calls).toEqual(['求和实现', '自动化测试']);
  paused = false;
  const retry = await run('develop', { index: 1 });
  expect(retry.rounds[0].tasks[1].directory).not.toBe(interrupted.directory);
  expect(retry.rounds[0].tasks[2].status).toBe('waiting');
  const resumed = await run('develop', { resume: true });
  expect(resumed.rounds[0].tasks[0].commit).toBe(original);
  expect(calls).toEqual(['求和实现', '自动化测试', '自动化测试', '说明']);
  const replanned = await act('replan', { reason: '另行安排' });
  expect(replanned.suggestions?.[2]).toMatchObject({ inputs: ['sum.test.cjs'], context: ['sum.cjs'] });
  expect(replanned.suggestions?.[2]).not.toHaveProperty('start');
}, 90000);

it('does not send a consumer prompt when the promised new file is absent', async () => {
  const { run } = await repoTicket();
  const calls: string[] = [];
  ask = async ({ worker }) => {
    calls.push(worker);
    return JSON.stringify({ summary: '实现', edits: [{ path: 'sum.cjs', content: 'module.exports = (x,y) => x+y;' }] });
  };
  const bad = await run('develop', { tasks: [{ ...plans[0], files: ['sum.cjs', 'missing.md'] },
    { ...plans[1], inputs: ['missing.md'] }] }, true);
  expect(bad.errorCode).toBe('MISSING_REFERENCE');
  expect(bad.error).toContain('missing.md');
  expect(bad.rounds[0].tasks.map(t => t.status)).toEqual(['done', 'error']);
  expect(calls).toEqual(['codex']);
}, 30000);

it('publishes only owner-confirmed rules, atomically replaces a version and keeps earlier deliveries readable', async () => {
  const { target, act, run, path } = await practice();
  const issue: TicketView = await call(path);
  const rootPath = '/projects/' + issue.projectId;
  const book = () => call(rootPath + '/specs');
  ask = async ({ purpose }) => JSON.stringify(purpose === 'review' ? { summary: '符合要求', findings: [] } : { reasoning: '同意', fix: [] });
  await run('test', { runner: 'node', trusted: true });
  const approval = await run('review', { panel });
  expect(await book()).toMatchObject({ edition: 0, history: [] });
  const spec = { edition: 0, mode: 'add', topic: '订单金额' };
  const decision = { kind: 'accept', target, spec, expectedVersion: approval.version, requestId: randomUUID() };
  await call(path, decision, 403, true);
  await act('accept', { target, spec: { ...spec, mode: 'replace', basis: 'S-001-R1' } }, 409);
  expect((await call(path)).stage).toBe('accept');
  const accepted: TicketView = await call(path, decision);
  expect((await call(path, decision)).version).toBe(accepted.version);
  const first = (await book()).history[0];
  expect(first).toMatchObject({ key: 'S-005-R1', topic: '订单金额', target, revision: 1, files: ['total.cjs'] });
  expect(first.checks).toMatchObject([{ text: '空购物车金额为 0', via: 'case', run: 1 }, { via: 'case' }]);
  const guide = await call(rootPath + '/handoff');
  const file = join(guide.path, '..', 'requirements', first.key + '.md');
  expect(guide.markdown).toContain('requirements/S-005-R1.md');
  expect(accepted.documents['07-交付.md']).toContain('requirements/S-005-R1.md');
  const md = await readFile(file, 'utf8');
  expect(md).toContain('空购物车金额为 0');
  expect(md).toContain('../S-005/04-测试.md');
  expect(md).toContain(target);
  // Reading a ticket should leave unchanged files alone, restore missing
  // or edited output, and never trust a substituted link in a warm cache.
  await call(path);
  await writeFile(file, md.replace('订单金额', '手动改写'));
  expect((await call(path)).documentError).toBeUndefined();
  expect(await readFile(file, 'utf8')).toBe(md);
  await unlink(file);
  await call(path);
  expect(await readFile(file, 'utf8')).toBe(md);
  const privateFile = join(root, 'keep.md');
  await writeFile(privateFile, 'private');
  await unlink(file);
  await link(privateFile, file);
  expect((await call(path)).documentError).toBeTruthy();
  expect(await readFile(privateFile, 'utf8')).toBe('private');
  await unlink(file);
  await act('rebuild');
  expect(await readFile(file, 'utf8')).toBe(md);
  await act('archive');
  expect((await book()).history[0].key).toBe(first.key);
  await act('restore');
  await act('revise', { reason: '支持空输入' });
  await act('confirm', { goal: '空输入按空购物车计算', title: '空值处理', scope: '', questions: [], criteria: ['空输入返回 0'] });
  expect((await book()).history).toEqual([first]);
  const start = await run('develop', { base: target, tasks: [{ title: '计算空值', worker: 'manual', files: ['total.cjs'] }] });
  expect(start.documents['NEXT.md']).toContain('可能影响的现行规则');
  expect(start.documents['NEXT.md']).toContain('S-005-R1');
  const dir = start.rounds.at(-1)!.tasks[0].directory!;
  await writeFile(join(dir, 'total.cjs'), 'module.exports = (items = []) => items.reduce((sum, i) => sum + i.price * i.qty, 0);\n');
  await run('collect', { index: 0 });
  const next = await run('integrate');
  const newTarget = next.rounds[1].target!;
  expect(next.impacts).toMatchObject([{ key: first.key, files: ['total.cjs'], checks: first.checks }]);
  expect(next.documents['NEXT.md']).toContain('空购物车金额为 0');
  expect(git(dir, 'rev-parse', 'HEAD')).toBe(next.rounds[1].tasks[0].commit);
  const verified = execFileSync(process.execPath, ['-e', 'console.log(require("./total.cjs")())'],
    { cwd: next.rounds[1].directory, windowsHide: true, encoding: 'utf8' }).trim();
  expect(verified).toBe('0');
  await run('test', { runner: 'manual', command: 'total()', passed: true, output: verified, target: newTarget, checks: [1] });
  await run('review', { panel });
  const replacement = { mode: 'replace', basis: first.key, edition: 1 };
  for (const extra of [{}, { spec: { ...replacement, mode: 'extend' } },
    { impact: { edition: 1, keys: ['S-000-R1'] } }]) {
    expect(await act('accept', { target: newTarget, ...extra }, 409)).toMatchObject({ code: 'IMPACT_REVIEW' });
  }
  expect(await act('accept', { target: newTarget, impact: { edition: 0, keys: [first.key] } }, 409))
    .toMatchObject({ code: 'STALE_SPECS' });
  const stale = await act('accept', { target: newTarget, spec: { ...replacement, edition: 0 } }, 409);
  expect(stale).toMatchObject({ code: 'STALE_SPECS' });
  expect((await call(path)).stage).toBe('accept');
  expect(await readFile(file, 'utf8')).toBe(md);
  const replaced = await act('accept', { target: newTarget, spec: replacement });
  expect(replaced.rounds[1].impacts).toEqual([{ key: first.key, root: first.root, topic: first.topic, files: ['total.cjs'] }]);
  expect(replaced.documents['07-交付.md']).toContain('已核对关联规则');
  await server.close(); await boot();
  const second = await book();
  expect(second.edition).toBe(2);
  expect(second.history[1]).toMatchObject({ key: 'S-005-R2', root: first.key, target: newTarget, basis: first.key, topic: first.topic });
  await unlink(file);
  await act('rebuild');
  const published = await readFile(file, 'utf8');
  expect(published.split('## 版本记录')[0]).toContain('空输入返回 0');
  expect(published.split('## 版本记录')[0]).not.toContain('空购物车金额为 0');
  expect(published.split('## 版本记录')[1]).toContain('空购物车金额为 0');
  expect((await call(rootPath + '/handoff')).markdown).not.toContain('空购物车金额为 0');
  const other = await call('/projects', { name: '空项目' }, 201);
  expect(await call('/projects/' + other.id + '/specs')).toEqual({ edition: 0, history: [] });
}, 60000);

it('serializes concurrent decisions on the same rules and allows an explicit supplement without retiring its parent', async () => {
  const seed = await practice();
  ask = async ({ purpose }) => JSON.stringify(purpose === 'review' ? { summary: '检查实现', findings: [] } : { reasoning: '一致', fix: [] });
  await seed.run('test', { runner: 'node', trusted: true });
  await seed.run('review', { panel });
  const done = await seed.act('accept', { target: seed.target });
  const project = '/projects/' + done.projectId;
  expect((await call(project + '/specs')).history).toEqual([]);
  const add = { target: seed.target, spec: { mode: 'add', edition: 0 } };
  await seed.act('publish', add);
  await seed.act('publish', add, 409);
  const [first] = (await call(project + '/specs')).history;
  const approved = async (name: string) => {
    const source: TicketView = await call(seed.path);
    const next = await call(project + '/issues', { title: name, fromIssue: source.id, expectedVersion: source.version }, 201);
    const { path, act, run } = actionsFor('/issues/' + next.id);
    await act('confirm', {});
    await run('chooseStart', { from: 'delivery', base: seed.target });
    const task = { title: name, files: [name + '.md', 'total.cjs'], worker: 'manual' };
    const prepared = await run('develop', { base: seed.target, tasks: [task] });
    expect(prepared.impacts).toMatchObject([{ key: first.key, files: ['total.cjs'] }]);
    await writeFile(join(prepared.rounds[0].tasks[0].directory!, name + '.md'), '# ' + name);
    if (name === 'B') {
      const code = join(prepared.rounds[0].tasks[0].directory!, 'total.cjs');
      await writeFile(code, (await readFile(code, 'utf8')) + '// reviewed\n');
    }
    await run('collect', { index: 0 });
    const merged = await run('integrate');
    expect(merged.impacts).toHaveLength(name === 'B' ? 1 : 0);
    await run('test', { runner: 'node', trusted: true });
    const ready = await run('review', { panel });
    const target = ready.rounds[0].target!;
    await act('accept', { target, spec: { mode: 'add', edition: 1 } }, 409);
    return { path, act, ready, target };
  };
  const candidates = [await approved('A'), await approved('B')];
  const attempts = await Promise.all(candidates.map(({ path, ready, target }) => server.inject({
    method: 'POST', url: '/api/v1/studio' + path,
    headers: { origin, host, cookie, 'x-specmill-request': '1' },
    payload: { requestId: randomUUID(), kind: 'accept', target, expectedVersion: ready.version,
      spec: { mode: 'replace', edition: 1, basis: first.key } },
  })));
  expect(attempts.map(a => a.statusCode).sort()).toEqual([200, 409]);
  const rejected = attempts.findIndex(a => a.statusCode === 409);
  expect(attempts[rejected].json().code).toBe('STALE_SPECS');
  const second = (await call(project + '/specs')).history[1];
  const retry = candidates[rejected];
  expect((await call(retry.path)).stage).toBe('accept');
  await retry.act('accept', { target: retry.target, spec: { mode: 'replace', edition: 2, basis: first.key } }, 409);
  const extra = { mode: 'extend', edition: 2, basis: second.key };
  const actual = (await call(retry.path)).impacts;
  if (actual.length) {
    expect(actual).toMatchObject([{ key: second.key, files: ['total.cjs'] }]);
    await retry.act('accept', { target: retry.target, spec: extra }, 409);
  }
  const confirmed = await retry.act('accept', { target: retry.target, spec: extra,
    impact: { edition: 2, keys: actual.map((s: { key: string }) => s.key) } });
  expect(confirmed.rounds[0].impacts ?? []).toHaveLength(actual.length);
  const book = await call(project + '/specs');
  expect(book.edition).toBe(3);
  expect(book.history[2].root).toBe(book.history[2].key);
  const current = (await call(project + '/handoff')).markdown;
  expect(current).toContain('requirements/' + first.root + '.md');
  expect(current).toContain('requirements/' + book.history[2].root + '.md');
}, 80000);

it('detects a missing earlier delivery when only a later patch was applied in a chain of follow-ups', async () => {
  const seed = await practice();
  ask = async ({ purpose }) => JSON.stringify(purpose === 'review' ? { summary: '检查实现', findings: [] } : { reasoning: '一致', fix: [] });
  await seed.run('test', { runner: 'node', trusted: true });
  await seed.run('review', { panel });
  const first = await seed.act('accept', { target: seed.target, spec: { mode: 'add', edition: 0 } });
  const project = '/projects/' + first.projectId;
  const repo = (await call('')).projects.find((p: { id: string }) => p.id === first.projectId).repo;
  async function follow(source: TicketView, title: string) {
    const draft = await call(project + '/issues', { fromIssue: source.id, expectedVersion: source.version, title }, 201);
    const actions = actionsFor('/issues/' + draft.id);
    await actions.act('confirm');
    return actions;
  }
  const second = await follow(first, '补充金额规则文档');
  await second.run('chooseStart', { from: 'delivery', base: seed.target });
  const tasks = [{ title: '补充说明', files: ['pricing.md'], worker: 'manual' }];
  const prepared = await second.run('develop', { base: seed.target, tasks });
  await writeFile(join(prepared.rounds[0].tasks[0].directory!, 'pricing.md'), '# Pricing\n');
  await second.run('collect', { index: 0 });
  const merged = await second.run('integrate');
  const target = merged.rounds[0].target;
  expect(merged.rounds[0].files).toEqual(['pricing.md']);
  await second.run('test', { runner: 'node', trusted: true });
  await second.run('review', { panel });
  const delivered = await second.act('accept', { target,
    spec: { mode: 'replace', edition: 1, basis: first.rounds[0].publication!.key } });
  const key = delivered.rounds[0].publication!.key;
  expect(delivered.rounds[0].inheritedFiles).toEqual(['total.cjs']);
  expect(delivered.documents['07-交付.md']).toContain('沿用的交付文件');
  expect((await call(second.path + '/diff')).files).toEqual(['pricing.md']);
  const third = await follow(delivered, '继续计算');
  // A person copied only the second patch into the original repository.
  await writeFile(join(repo, 'pricing.md'), '# Pricing\n');
  git(repo, 'add', 'pricing.md'); git(repo, 'commit', '-qm', 'docs only');
  const partial = await call(third.path + '/files');
  expect(partial.continuation).toBe('different');
  expect((await call(project + '/handoff')).comparison.differences[key]).toEqual(['total.cjs']);
  expect(await third.act('develop', { base: partial.base, tasks }, 409)).toMatchObject({ code: 'CHOOSE_START' });
  // Explicitly choosing the original project starts a new comparison baseline.
  const separate = await follow(await call(second.path), '以原项目为准');
  await separate.run('chooseStart', { from: 'project', base: partial.base });
  const reset = await separate.run('develop', { base: partial.base, tasks });
  await writeFile(join(reset.rounds[0].tasks[0].directory!, 'pricing.md'), '# Current project\n');
  await separate.run('collect', { index: 0 });
  const independent = await separate.run('integrate');
  expect(independent.rounds[0].files).toEqual(['pricing.md']);
  expect(independent.rounds[0].inheritedFiles ?? []).toEqual([]);
  await writeFile(join(repo, 'total.cjs'), await readFile(join(seed.directory, 'total.cjs')));
  git(repo, 'add', 'total.cjs'); git(repo, 'commit', '-qm', 'apply missing first delivery');
  expect((await call(third.path + '/files')).continuation).toBe('included');
  expect((await call(project + '/handoff')).comparison.differences[key]).toEqual([]);
}, 70000);

it('keeps stale tags, duplicate case names, skipped checks and unlinked passes out of the current criteria', async () => {
  const { act, run } = await repoTicket();
  await act('revise', { reason: '扩充范围' });
  await act('confirm', { goal: '加法', scope: '', questions: [], criteria: ['正数', '负数', '零', '乘法', '分数'] });
  const tasks = await run('develop', { tasks: [{ ...plans[1], worker: 'manual' }] });
  await writeFile(join(tasks.rounds[1].tasks[0].directory!, 'sum.test.cjs'), [
    "const test = require('node:test');",
    "test('[S-001.V1.C1] 旧版', () => {});",
    "test('[S-001.V2.C2] 重名', () => {});",
    "test('[S-001.V2.C2] 重名', () => {});",
    "test('[S-001.V2.C3] 零值', () => {});",
    "test.skip('[S-001.V2.C3] 左操作数为零', () => {});",
    "test('[S-001.V2.C4]partial', () => {});",
    "test('分数', () => require('node:assert/strict').equal(0.25 + 0.25, 0.5));",
  ].join('\n'));
  await run('collect', { index: 0 });
  await run('integrate');
  const tested = await run('test', { runner: 'node', trusted: true });
  expect(tested.rounds[1].evidence).toMatchObject([{ criterion: 5, via: 'case', run: 1 }]);
  expect(tested.documents['NEXT.md']).toContain('已关联 1/5');
  const link = { target: tested.rounds[1].target, checks: [3], run: 1, reason: '用例不存在' };
  expect(await act('linkEvidence', link, 409)).toMatchObject({ code: 'SKIPPED_CHECK' });
  await act('revise', { reason: '只保留整数' });
  const draft = await act('edit', { goal: '整数加法', scope: '', questions: [], criteria: ['新草案'] });
  expect(draft.documents['04-测试.md']).toEqual(tested.documents['04-测试.md']);
  expect(draft.documents['NEXT.md']).not.toContain('已关联 1/5');
}, 24000);

it('requires each criterion to have current evidence even after unanimous approval, with explicit supplementary review', async () => {
  const { target, act, run, path } = await practice();
  const manual = { runner: 'manual', command: '核对购物车', output: 'local-only-output', passed: true, target };
  ask = async ({ purpose, prompt }) => {
    expect(prompt).not.toContain('local-only');
    expect(prompt).not.toContain('核对购物车');
    return purpose === 'review' ? JSON.stringify({ summary: '确认实现', findings: [] }) :
      JSON.stringify({ reasoning: '检查完毕', fix: [] });
  };
  const first = await run('test', { ...manual, checks: [1] });
  await run('review', { panel });
  expect(await act('accept', { target }, 409)).toMatchObject({ code: 'MISSING_EVIDENCE' });
  expect(first.documents['NEXT.md']).toContain('已关联 1/2');
  await act('supplement', { target: 'other' }, 409);
  const again = await act('supplement', { target });
  expect(again.stage).toBe('test');
  expect(again.rounds[0].review).toBeUndefined();
  expect(again.documents['05-评审.md']).toContain('补测前');
  expect(again.documents['NEXT.md']).not.toContain('评审一致通过');
  await act('test', { ...manual, checks: [0] }, 400);
  await act('test', { ...manual, checks: [1, 1] }, 400);
  await act('test', { ...manual, checks: [1], target: 'old' }, 409);
  await act('test', { runner: 'node', trusted: true, checks: [2] }, 400);
  await act('test', { ...manual, passed: false, checks: [2] }, 400);
  const tested = await run('test', { ...manual, checks: [2], output: 'local-only-output-2' });
  expect(tested.documents['NEXT.md']).toContain('已关联 1/2');
  await act('accept', { target }, 409);
  const link = { target, run: 2, checks: [1], reason: 'local-only verification' };
  await act('linkEvidence', { ...link, reason: '  ' }, 400);
  await act('linkEvidence', { ...link, run: 1 }, 409);
  await act('linkEvidence', { ...link, target: 'moved' }, 409);
  await call(path, { ...link, kind: 'linkEvidence', expectedVersion: tested.version }, 403, true);
  const linked = await act('linkEvidence', link);
  expect(linked.documents['NEXT.md']).toContain('已关联 2/2');
  await call(path, { ...link, kind: 'linkEvidence', expectedVersion: tested.version }, 409);
  const approved = await run('review', { panel });
  expect(approved.stage).toBe('accept');
  const done = await act('accept', { target });
  expect(done.documents['07-交付.md']).toContain('local-only verification');
  expect(done.documents['07-交付.md']).toContain('手动验证');
  await server.close(); await boot();
  const revised = await act('revise', { reason: '换一种算法' });
  expect(revised.documents['NEXT.md']).not.toContain('已关联 2/2');
  expect(revised.documents['07-交付.md']).toBe(done.documents['07-交付.md']);
}, 45000);

it('develops in parallel, tests a real integration, resolves disagreements, repairs, retests and delivers', async () => {
  const { act, run, base, repo, path } = await repoTicket();
  const dirs: string[] = [];
  const votes: string[] = [];
  const independent: string[] = [];
  let active = 0, peak = 0, repair = false;
  ask = async ({ worker, purpose, repo, prompt }) => {
    active++; peak = Math.max(active, peak); await delay(160); active--;
    if (purpose === 'develop') {
      dirs.push(repo);
      if (repair) expect(prompt).toContain('缺少负数用例');
      const file = worker === 'codex' ? 'sum.cjs' : 'sum.test.cjs';
      const content = worker === 'codex' ? 'module.exports = (a,b) => a+b;\n' :
        testCode.replace("'sum'", "'[S-001.V1.C1] sum'") + (repair ? testCode.replace("'sum'", "'negative'").replace('1,2), 3', '-1,1), 0') : '');
      return JSON.stringify({ summary: '已完成 ' + file, edits: [{ path: file, content }] });
    }
    if (purpose === 'review') {
      independent.push(prompt);
      return JSON.stringify({ summary: worker === 'pi' ? '完成边界分析' : '实现正确', findings: !repair && worker === 'pi' ? ['缺少负数用例'] : [] });
    }
    votes.push(prompt);
    const fix = !repair && (worker === 'pi' || prompt.includes('加入负数')) ? ['B1'] : [];
    return JSON.stringify({ reasoning: fix.length ? '同意补全用例' : '满足标准', fix });
  };
  await act('review', { panel }, 409);
  await act('develop', { tasks: [plans[0], { ...plans[1], files: ['SUM.cjs'] }] }, 400);
  const dev = await run('develop', { tasks: plans });
  expect(peak).toBe(2);
  expect(dev.base).toBe(base);
  expect(new Set(dirs).size).toBe(2);
  expect(git(dirs[0], 'worktree', 'list')).toContain(dirs[1].replaceAll('\\', '/'));
  expect(dev.rounds[0].tasks.map(task => task.status)).toEqual(['done', 'done']);
  expect(git(repo, 'worktree', 'list')).not.toContain('detached');
  expect(git(repo, 'status', '--porcelain')).toBe('');
  const merged = await run('integrate');
  const target = merged.rounds[0].target!;
  expect(merged.stage).toBe('test');
  expect(target).toMatch(/^[a-f0-9]{40}$/);
  expect((await call(path + '/diff')).diff).toContain('a+b');
  await act('test', { runner: 'node' }, 400);
  expect(await act('test', { runner: 'node', target: base, trusted: true }, 409)).toMatchObject({ code: 'WRONG_TARGET' });
  expect((await call(path)).rounds[0].tests).toEqual([]);
  await act('review', { panel }, 409);
  const tested = await run('test', { runner: 'node', trusted: true, target });
  expect(tested.rounds[0].tests[0]).toMatchObject({ passed: true, target, source: 'runner' });
  expect(tested.rounds[0].evidence).toMatchObject([{ criterion: 1, run: 1, via: 'case', names: ['[S-001.V1.C1] sum'] }]);
  peak = 0;
  const dispute = await run('review', { panel });
  expect(peak).toBe(2);
  expect(dispute.rounds[0].review?.state).toBe('disputed');
  expect(independent).toHaveLength(2);
  for (const prompt of independent) {
    expect(prompt).toContain(target); expect(prompt).toContain('a+b');
    expect(prompt).not.toContain('缺少负数用例');
  }
  expect(votes).toHaveLength(2);
  for (const prompt of votes) {
    for (const part of ['实现正确', '缺少负数用例', 'B1', target]) expect(prompt).toContain(part);
  }
  await act('accept', {}, 409);
  const changes = await run('discuss', { guidance: '加入负数，防止回归' });
  expect(changes.rounds[0].review?.state).toBe('changes');
  expect(changes.stage).toBe('develop');
  expect(changes.rounds[1].reason).toContain('缺少负数用例');
  expect(changes.rounds[1].parent).toBe(target);
  expect(changes.documents['05-评审.md']).toContain('同意补全用例');
  repair = true;
  await run('develop', { base: target, tasks: [plans[1]] });
  const fixed = await run('integrate');
  expect(fixed.rounds[1].target).not.toBe(target);
  await act('accept', {}, 409);
  await run('test', { runner: 'node', trusted: true });
  const approved = await run('review', { panel });
  expect(approved.stage).toBe('accept');
  expect(approved.rounds[1].review?.state).toBe('approved');
  const done = await act('accept', { target: fixed.rounds[1].target });
  expect(done.stage).toBe('done');
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(base);
  expect(git(repo, 'status', '--porcelain')).toBe('');
  expect(await readFile(join(done.folder, '04-测试.md'), 'utf8')).toContain(target);
  expect(await readFile(join(done.folder, 'NEXT.md'), 'utf8')).toContain('已完成');
  const applied = await run('apply', { target: fixed.rounds[1].target, confirmed: true });
  expect(applied.applied).toBe(true);
  expect(await readFile(join(repo, 'sum.test.cjs'), 'utf8')).toContain('negative');
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(base);
}, 60000);

it('creates the local example only once and exercises authentic manual votes without starting agents', async () => {
  ask = async () => { throw Error('example must not invoke a provider'); };
  const example = await call('/example', {});
  expect((await call('/example', {})).id).toBe(example.id);
  const board = await call('');
  expect(board.issues).toHaveLength(5);
  const target = board.issues.find((item: TicketView) => item.stage === 'test');
  expect(target).toBeDefined();
  const path = '/issues/' + target.id;
  const step = async (kind: string, payload: Record<string, unknown> = {}, expected = 200) => {
    let issue = await call(path, { kind, expectedVersion: (await call(path)).version, ...payload }, expected);
    for (let n = 0; issue.job && n < 180; n++) { await delay(60); issue = await call(path); }
    expect(issue.job).toBeUndefined();
    expect(issue.error).toBeUndefined();
    return issue as TicketView;
  };
  const tested = await step('test', { runner: 'node', trusted: true });
  expect(tested.rounds[0].evidence).toMatchObject([{ criterion: 1, via: 'case' }, { criterion: 2, via: 'case' }]);
  const sha = tested.rounds[0].target;
  expect(tested.stage).toBe('review');
  const people = [{ worker: 'manual', role: '产品' }, { worker: 'manual', role: '开发' }];
  await step('review', { panel: people });
  const note = { index: 0, target: sha, summary: '验证了样本金额', findings: [] };
  const firstOpinion = await step('opinion', note);
  expect(JSON.stringify(firstOpinion)).not.toContain('验证了样本金额');
  expect(JSON.stringify(await call(path, undefined, 200, true))).not.toContain('验证了样本金额');
  await step('opinion', note, 409);
  await step('discuss', {}, 409);
  await step('opinion', { ...note, index: 1 });
  await step('discuss');
  await step('vote', { ...note, fix: ['A2'], reasoning: '无此项' }, 400);
  const waiting = await step('vote', { ...note, fix: [], reasoning: 'A 的本轮依据' });
  expect(JSON.stringify(await call(path, undefined, 200, true))).not.toContain('A 的本轮依据');
  expect(JSON.stringify(waiting)).not.toContain('A 的本轮依据');
  for (const name of ['05-评审.md', 'NEXT.md', '06-变更记录.md']) {
    expect(waiting.documents[name]).not.toContain('A 的本轮依据');
  }
  await step('accept', { target: sha }, 409);
  const closed = await step('vote', { ...note, index: 1, fix: [], reasoning: '同意交付' });
  expect((await call('')).issues.find((i: TicketView) => i.id === closed.id)).toMatchObject({ attention: 'delivery' });
  expect(closed.documents['05-评审.md']).toContain('A 的本轮依据');
  await step('accept', { target: 'stale' }, 409);
  expect((await step('accept', { target: sha })).stage).toBe('done');
  await writeFile(join(example.repo, 'notes.txt'), 'local changes');
  const pending = await call(path, { kind: 'apply', target: sha, confirmed: true, expectedVersion: (await call(path)).version });
  expect(pending.job.kind).toBe('apply');
  for (let n = 0; n < 100 && (await call(path)).job; n++) await delay(60);
  const stopped = await call(path);
  expect(stopped.error).toContain('工作区');
  expect(stopped.applied).not.toBe(true);
  expect(await readFile(join(example.repo, 'notes.txt'), 'utf8')).toBe('local changes');
}, 45000);

it('prevents edits outside the assigned files and preserves successful tasks for a manual handoff', async () => {
  const { act, run, path, project, repo } = await repoTicket();
  const files = await call('/projects/' + project.id + '/files');
  expect(files.paths).toContain('sum.cjs');
  for (const path of ['../hidden', 'c:\\escape', '.git/config', 'nested/.env.local', 'AUX', 'id_rsa', 'file.txt:ads', '/tmp/a']) {
    await act('develop', { tasks: [{ ...plans[0], files: [path] }] }, 400);
  }
  ask = async ({ worker }) => worker === 'codex' ? JSON.stringify({ summary: 'wrong', edits: [
    { path: 'sum.cjs', content: 'first' }, { path: 'README.md', content: 'wrong' },
  ] }) : JSON.stringify({ summary: 'tests', edits: [{ path: 'sum.test.cjs', content: testCode }] });
  const failed = await run('develop', { tasks: plans }, true);
  expect(failed.error).toContain('范围外');
  const [broken, done] = failed.rounds[0].tasks;
  expect(done.status).toBe('done');
  expect(await readFile(join(broken.directory!, 'sum.cjs'), 'utf8')).toContain('() => 0');
  await act('integrate', {}, 409);
  const hand = await run('develop', { index: 0, worker: 'manual' });
  expect(hand.rounds[0].tasks[1].commit).toBe(done.commit);
  const dir = hand.rounds[0].tasks[0].directory!;
  expect(hand.documents['NEXT.md']).toContain(dir);
  const note = await call(path + '/notes', { expectedVersion: hand.version, message: '外部接手进行中' }, 200, true);
  expect(note.events.at(-1).actor).toBe('外部 Agent');
  await writeFile(join(dir, 'README.md'), 'outside');
  expect((await run('collect', { index: 0 }, true)).error).toContain('范围以外');
  await writeFile(join(dir, 'README.md'), 'test\n');
  await writeFile(join(dir, 'sum.cjs'), 'module.exports = () => 1;\n');
  await run('collect', { index: 0 });
  const merged = await run('integrate');
  const test = await run('test', { runner: 'node', trusted: true });
  expect(test.stage).toBe('test');
  expect(test.rounds[0].tests[0].passed).toBe(false);
  await act('review', { panel }, 409);
  const returned = await act('return', { reason: '自动化测试不通过' });
  expect(returned.rounds.at(-1)?.parent).toBe(merged.rounds[0].target);
  const revised = await act('revise', { reason: '补充计算范围' });
  expect(revised.revision).toBe(2);
  expect(revised.documents['06-变更记录.md']).toContain('补充计算范围');
  expect(git(repo, 'status', '--porcelain')).toBe('');
}, 40000);

it('rejects missing read-only files before a development prompt is sent', async () => {
  const { run } = await repoTicket();
  let called = false;
  ask = async () => { called = true; throw Error('unexpected prompt'); };
  const issue = await run('develop', { tasks: [{ ...plans[0], context: ['absent.txt'] }] }, true);
  expect(called).toBe(false);
  expect(issue.errorCode).toBe('MISSING_REFERENCE');
}, 15000);

it('deduplicates an active generation and rejects stale writes across cancellation and restart', async () => {
  const { act, path } = await repoTicket();
  const revised = await act('revise', { reason: '更新目标' });
  let invocations = 0;
  ask = async (_, signal) => {
    invocations++;
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    return JSON.stringify({ goal: 'stale', criteria: ['wrong'], questions: [] });
  };
  const start = { kind: 'refine', worker: 'codex', requestId: randomUUID(), expectedVersion: revised.version };
  const job = await call(path, start);
  expect((await call(path, start)).job.id).toBe(job.job.id);
  await act('archive', {}, 409);
  await act('cancel', { jobId: job.job.id });
  await server.close(); await boot();
  const stopped = await call(path);
  expect(stopped.job).toBeUndefined();
  expect(stopped.goal).not.toBe('stale');
  expect(stopped.error).toBeTruthy();
  expect(invocations).toBe(1);
  const old = await call(path + '/history/1');
  expect(old.markdown).toContain('两个数求和');
  await call(path + '/notes', { message: '进展', expectedVersion: stopped.version - 1 }, 409, true);
}, 20000);

it('prioritizes requested paths in a bounded planning prompt and preserves the last usable plan', async () => {
  const { act, run, repo } = await repoTicket();
  await mkdir(join(repo, 'docs'));
  for (let n = 0; n < 650; n += 50) {
    await Promise.all(Array.from({ length: 50 }, (_, i) => writeFile(join(repo, 'docs', n + i + '.md'), 'internal-only')));
  }
  await writeFile(join(repo, '.env'), 'excluded');
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'many unrelated paths');
  const base = git(repo, 'rev-parse', 'HEAD');
  await act('revise', { reason: '明确范围' });
  await act('confirm', { goal: '在 sum.cjs 中实现整数求和', scope: '只读 README.md', questions: [], criteria: ['求和正确'] });
  const prompts: string[][] = [];
  let context = ['README.md'];
  ask = async ({ prompt }) => {
    const data = JSON.parse(prompt.split('\nDATA\n').at(-1)!);
    expect(prompt).not.toContain('internal-only');
    prompts.push(data.files);
    return JSON.stringify({ tasks: [{ ...plans[0], context }] });
  };
  const propose = () => run('plan', { worker: 'pi', base, includePaths: true }, true);
  const first = await propose();
  expect(first.error).toBeUndefined();
  expect(prompts[0]).toHaveLength(600);
  expect(prompts[0]).toEqual(expect.arrayContaining(['README.md', 'sum.cjs']));
  expect(prompts[0]).not.toContain('.env');
  for (context of [['ghost.cjs'], ['README.md', 'README.md'], ['sum.cjs']]) {
    const failed = await propose();
    expect(failed.errorCode).toBe(context[0] === 'ghost.cjs' ? 'MISSING_REFERENCE' : 'INVALID_DEPENDENCY');
    expect(failed.suggestions).toEqual(first.suggestions);
    expect(failed.rounds.at(-1)?.tasks).toEqual([]);
    expect(failed.base).toBe('');
  }
  expect(prompts).toHaveLength(4);
}, 30000);

it('uses a peer result once when the planner also lists its starting file, keeping owner input strict', async () => {
  const { act, run, base } = await repoTicket();
  const tasks = [plans[0], { ...plans[1], context: ['README.md', 'sum.cjs'], inputs: ['sum.cjs', 'sum.cjs'] }];
  let calls = 0;
  ask = async () => { calls++; return JSON.stringify({ tasks }); };
  const propose = () => run('plan', { worker: 'pi', base, includePaths: true }, true);
  const plan = await propose();
  expect(plan.error).toBeUndefined();
  expect(plan.suggestions?.[1]).toMatchObject({ context: ['README.md'], inputs: ['sum.cjs'] });
  expect(plan.rounds[0].tasks).toEqual([]);
  expect(calls).toBe(1);
  for (const kind of ['savePlan', 'develop'])
    expect(await act(kind, { tasks, base }, 400)).toMatchObject({ code: 'INVALID_DEPENDENCY' });
  tasks[1] = { ...plans[1], context: ['Sum.cjs'], inputs: ['sum.cjs'] };
  expect((await propose()).errorCode).toBe('INVALID_DEPENDENCY');
  tasks[1] = { ...plans[1], context: ['README.md'], inputs: ['README.md'] };
  expect((await propose()).errorCode).toBe('INVALID_DEPENDENCY');
  tasks[1] = { ...plans[1], context: ['sum.cjs'], inputs: ['sum.cjs'] };
  tasks[0] = { ...plans[0], context: [], inputs: ['sum.test.cjs'] };
  const cyclic = await propose();
  expect(cyclic.errorCode).toBe('INVALID_DEPENDENCY');
  expect(cyclic.suggestions).toEqual(plan.suggestions);
  expect(calls).toBe(4);
});

it('counts completed planner calls even if their reply cannot be used, without counting rejections before sending', async () => {
  const { base, run, act, path } = await repoTicket();
  await server.close();
  vi.stubEnv('SPECMILL_CODEX_BIN', process.execPath);
  const evidence = { executor: 'codex', protocol: 1, durationMs: 123, usage: { inputTokens: 42, outputTokens: 7 } } as const;
  const cli = vi.spyOn(executor, 'askAgent').mockResolvedValue({ output: JSON.stringify({ tasks: plans }), evidence });
  try {
    await boot({});
    await act('plan', { worker: 'codex', base, includePaths: false }, 400);
    expect(cli).not.toHaveBeenCalled();
    const propose = () => run('plan', { worker: 'codex', base, includePaths: true }, true);
    const first = await propose();
    expect(first.error).toBeUndefined();
    for (const output of ['bad-json', JSON.stringify({ tasks: [{ ...plans[0], inputs: ['ghost.cjs'] }] })]) {
      cli.mockResolvedValueOnce({ output, evidence });
      const failed = await propose();
      expect(failed.error).toBeTruthy();
      expect(failed.events.at(-1)?.run).toEqual(evidence);
      expect(failed.suggestions).toEqual(first.suggestions);
      expect(failed.rounds[0].tasks).toEqual([]);
    }
    await server.close(); await boot();
    const next: TicketView = await call(path);
    expect(next.events.flatMap(event => event.run ?? [])).toEqual([evidence, evidence, evidence]);
    expect(cli).toHaveBeenCalledTimes(3);
  } finally { cli.mockRestore(); vi.unstubAllEnvs(); }
});

it('keeps planned criteria separate from evidence across planning, editing and execution', async () => {
  const { base, act, run, path } = await repoTicket();
  const tasks = [{ ...plans[0], checks: [1] }, { ...plans[1], inputs: ['sum.cjs'], checks: [1] }];
  const calls: string[] = [];
  ask = async ({ purpose, prompt, worker }) => {
    calls.push(purpose);
    const data = JSON.parse(prompt.split('\nDATA\n').at(-1)!);
    if (purpose === 'plan') {
      expect(data).toMatchObject({ newCriteria: [1], requiredFixes: '' });
      return JSON.stringify({ tasks });
    }
    expect(data.checks).toEqual([1]);
    if (worker === 'pi') expect(data.files).toContainEqual({ path: 'sum.cjs', writable: false, content: 'module.exports = (a,b) => a+b;\n' });
    return JSON.stringify({ summary: '修改完成', edits: [worker === 'pi' ? { path: 'sum.test.cjs', content: testCode } :
      { path: 'sum.cjs', content: 'module.exports = (a,b) => a+b;\n' }] });
  };
  const proposed = await run('plan', { worker: 'codex', includePaths: true, base });
  expect(proposed.suggestions).toMatchObject(tasks);
  expect(proposed.documents['03-开发.md']).toContain('负责标准 1');
  expect(proposed.rounds[0].tasks).toEqual([]);
  expect(calls).toEqual(['plan']);
  for (const checks of [[0], [1, 1], [2], ['1'], [0.5], null]) {
    for (const kind of ['savePlan', 'develop']) await act(kind, { tasks: [{ ...plans[0], checks }], base }, 400);
  }
  await act('savePlan', { tasks, base });
  const stored = await call(path);
  expect(stored.suggestions).toMatchObject(tasks);
  const started = await run('develop', { tasks: stored.suggestions, base });
  expect(started.rounds[0].tasks).toMatchObject(tasks);
  expect(started.documents['03-开发.md']).toContain('负责标准 1');
  expect(started.rounds[0].evidence ?? []).toEqual([]);
  expect(calls).toEqual(['plan', 'develop', 'develop']);
}, 20000);

it('pins the planned files before sharing and keeps a changed starting point editable', async () => {
  const { base, repo, path, act, run } = await repoTicket();
  let calls = 0;
  const tasks = [{ ...plans[0], worker: 'manual', checks: [1] }];
  ask = async () => { calls++; return JSON.stringify({ tasks }); };
  await act('plan', { worker: 'codex', base }, 400);
  const propose = () => run('plan', { worker: 'codex', base, includePaths: true }, true);
  const first = await propose();
  expect(first.rounds[0]).toMatchObject({ planBase: base });
  expect(first.documents['NEXT.md']).toContain(base);
  await writeFile(join(repo, 'later.cjs'), 'new');
  git(repo, 'add', 'later.cjs'); git(repo, 'commit', '-qm', 'change catalog');
  const next = git(repo, 'rev-parse', 'HEAD');
  expect((await propose()).errorCode).toBe('BASE_MOVED');
  expect(calls).toBe(1);
  for (const request of [{ tasks }, { base, tasks }, { base: next, tasks }]) {
    expect(await act('develop', request, 409)).toMatchObject({ code: 'BASE_MOVED' });
  }
  expect(await act('savePlan', { base, tasks }, 409)).toMatchObject({ code: 'BASE_MOVED' });
  const untouched = await call(path);
  expect(untouched.rounds[0].tasks).toEqual([]);
  expect(untouched.suggestions).toEqual(first.suggestions);
  expect((await act('savePlan', { base: next, tasks })).rounds[0]).toMatchObject({ planBase: next });
  const started = await run('develop', { base: next, tasks });
  expect(started.base).toBe(next);
  expect(started.rounds[0].tasks[0].status).toBe('manual');
  expect(calls).toBe(1);
}, 20000);

it('plans from the confirmed scope, persists editable assignments, and keeps indexed Markdown for each revision', async () => {
  const { act, run, path, project } = await repoTicket();
  ask = async ({ purpose, prompt }) => {
    expect(purpose).toBe('plan');
    expect(prompt).toContain('sum.cjs');
    expect(prompt).toContain('实现加法');
    expect(prompt).not.toContain('module.exports');
    return JSON.stringify({ tasks: plans });
  };
  const proposed = await run('plan', { worker: 'pi', includePaths: true });
  expect(proposed.suggestions?.length).toBe(2);
  expect(proposed.rounds[0].tasks.length).toBe(0);
  const saved = await act('savePlan', { tasks: [{ ...plans[0], worker: 'manual', title: '外部 Agent 接手加法任务' }] });
  expect(saved.documents['03-开发.md']).toContain('外部 Agent 接手加法任务');
  const revision = await act('revise', { reason: '增加负数验收' });
  expect(revision.suggestions).toBeUndefined();
  const confirmed = await act('confirm', { title: '支持负数的加法', goal: '可以处理负数', scope: '整数',
    questions: [{ prompt: '最小值', answer: '-10' }], criteria: ['-1 + 1 = 0'] });
  for (const item of ['两个数求和', '1 + 2 = 3', '-1 + 1 = 0', '增加负数验收']) {
    expect(confirmed.documents['01-需求.md']).toContain(item);
  }
  expect(confirmed.documents['NEXT.md']).toContain('--server http://127.0.0.1:43408');
  const projectMd = await call('/projects/' + project.id + '/handoff');
  expect(projectMd.markdown).toContain('[S-001](S-001/NEXT.md)');
  expect(await readFile(projectMd.path, 'utf8')).toContain('支持负数的加法');
  await server.close(); await boot();
  expect((await call(path)).documents['01-需求.md']).toEqual(confirmed.documents['01-需求.md']);
}, 15000);

it('keeps failed review work through priority and archive changes, retries missing responses and supports takeover', async () => {
  const { target, act, run, directory, path } = await practice();
  await run('test', { runner: 'manual', command: 'local-only-command', output: 'local-only-output', passed: true, target, checks: [1, 2] });
  const calls: string[] = [];
  ask = async ({ worker, purpose, prompt }) => {
    calls.push(worker + ':' + purpose);
    expect(prompt).not.toContain('local-only');
    if (purpose === 'review') {
      if (worker === 'pi' && calls.length === 2) return 'invalid';
      return JSON.stringify({ summary: worker + ' completed', findings: worker === 'pi' ? ['请检查边界'] : [] });
    }
    expect(prompt).toContain('请检查边界');
    return JSON.stringify({ reasoning: '范围内满足要求', fix: worker === 'pi' ? ['Z9'] : [] });
  };
  const interrupted = await run('review', { panel }, true);
  expect(interrupted.rounds[0].review?.opinions[0]?.worker).toBe('codex');
  expect(Object.values(interrupted.documents).join(' ')).not.toContain('codex completed');
  expect(interrupted.error).toBeTruthy();
  expect((await act('priority', { priority: 'urgent' })).error).toBe(interrupted.error);
  await act('archive');
  expect((await act('restore')).error).toBe(interrupted.error);
  await act('takeover', { target, index: 0 }, 409);
  const retried = await run('review', {}, true);
  expect(calls.sort()).toEqual(['codex:discuss', 'codex:review', 'pi:discuss', 'pi:review', 'pi:review']);
  expect(retried.error).toContain('未知问题');
  expect(retried.rounds[0].review?.state).toBe('discussing');
  expect(retried.documents['05-评审.md']).toContain('codex completed');
  expect(Object.values(retried.documents).join(' ')).not.toContain('范围内满足要求');
  await act('accept', { target }, 409);
  await act('takeover', { target, index: 0 }, 409);
  await act('takeover', { target: 'wrong', index: 1 }, 409);
  const changed = await act('takeover', { target, index: 1 });
  expect(changed.rounds[0].review?.panel[1].worker).toBe('manual');
  expect(changed.documents['05-评审.md']).toContain('边界条件 · Pi');
  await act('vote', { target, index: 1, reasoning: '核对', fix: ['B1', 'B1'] }, 400);
  const accepted = await act('vote', { target, index: 1, reasoning: '已确认范围', fix: [] });
  expect(accepted.stage).toBe('accept');
  expect(accepted.documents['05-评审.md']).toContain('手动接手');
  expect(accepted.documents['05-评审.md']).toContain('范围内满足要求');
  await writeFile(join(directory, 'untracked.txt'), 'later');
  await act('accept', { target }, 409);
  const fresh = await run('refresh', { target });
  expect(fresh.rounds[0].directory).not.toBe(directory);
  expect(await readFile(join(directory, 'untracked.txt'), 'utf8')).toBe('later');
  expect(fresh.rounds[0].review?.target).toBe(target);
  const delivered = await act('accept', { target });
  expect(delivered.stage).toBe('done');
  const newer = await act('revise', { reason: '支持折扣' });
  expect(newer.documents['07-交付.md']).toContain(target);
  expect(newer.documents['07-交付.md']).toContain('第 1 版');
  expect(newer.documents['07-交付.md']).toBe(await readFile(join(newer.folder, '07-交付.md'), 'utf8'));
  expect((await call(path)).stage).toBe('clarify');
}, 40000);

async function mavenProject(tracked = false) {
  const { run, act, repo } = await repoTicket();
  await writeFile(join(repo, 'pom.xml'), '<project/>');
  await mkdir(join(repo, 'billing'));
  await writeFile(join(repo, 'billing', 'pom.xml'), '<project/>');
  if (tracked) {
    const classes = join(repo, 'target', 'test-classes', 'shop');
    await mkdir(classes, { recursive: true });
    await writeFile(join(classes, 'StockTests.class'), 'tracked');
  } else await writeFile(join(repo, '.gitignore'), 'target/\n.cache/\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'Maven project');
  const task = await run('develop', { tasks: [{ ...plans[0], worker: 'manual' }] });
  await writeFile(join(task.rounds[0].tasks[0].directory!, 'sum.cjs'), 'module.exports = (a,b) => a+b;\n');
  await run('collect', { index: 0 });
  const initial = (await run('integrate')).rounds[0];
  return { run, act, initial };
}

const javaCode = 'billing/src/main/java/shop/Add.java';
const javaTest = 'billing/src/test/java/shop/AddTest.java';
const addCase = { suite: 'billing:shop.AddTest', name: 's001v1c1_addsTwoNumbers' };
async function javaProject() {
  const project = await repoTicket();
  const { repo } = project;
  for (const source of ['main', 'test']) await mkdir(join(repo, 'billing/src', source, 'java/shop'), { recursive: true });
  for (const pom of ['pom.xml', 'billing/pom.xml']) await writeFile(join(repo, pom), '<project/>');
  await writeFile(join(repo, '.gitignore'), 'target/\n');
  await writeFile(join(repo, javaCode), 'original\n');
  await writeFile(join(repo, javaTest), 'void s001v1c1_fromAnotherWorkbench() {}\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'Maven baseline');
  return { ...project, base: git(repo, 'rev-parse', 'HEAD') };
}

async function javaFlow() {
  const project = await javaProject();
  const tasks = [
    { ...plans[0], files: [javaCode], checks: [1] },
    { ...plans[1], files: [javaTest], checks: [1], inputs: [javaCode] },
  ];
  const calls: string[] = [];
  const review = flowAgent(calls);
  const agent: Ask = async (input, signal) => {
    if (input.purpose !== 'develop') return review(input, signal);
    calls.push('develop:' + input.worker);
    return JSON.stringify({ summary: '完成', edits: [input.worker === 'codex' ?
      { path: javaCode, content: 'fixed\n' } : { path: javaTest, content: 'new test\n' }] });
  };
  ask = agent;
  return { ...project, agent, calls, fields: { tasks, base: project.base, runner: 'maven', trusted: true, review: true } };
}

function javaReport(target: string, passed: boolean) {
  return { source: 'runner' as const, target, command: 'mvn test', at: 'now', output: 'private output', passed,
    report: { passed: +passed, failed: +!passed, skipped: 0, expected: 0, todo: 0, cases: [
      { ...addCase, status: passed ? 'passed' as const : 'failed' as const, failureKind: passed ? undefined : 'assertion' as const },
    ] } };
}

it.each([true, false])('only continues to review after a conclusive Maven comparison (old fails: %s)', async oldFails => {
  const { act, wait, fields, calls } = await javaFlow();
  const targets: string[] = [];
  const runner = vi.spyOn(runners, 'testCode').mockImplementation(async (dir, target) => {
    targets.push(target);
    if (targets.length === 2) {
      expect(git(dir, 'rev-parse', 'HEAD^')).toBe(fields.base);
      expect(git(dir, 'diff', '--name-only', fields.base, target)).toBe(javaTest);
    }
    return javaReport(target, targets.length === 1 || !oldFails);
  });
  try {
    await act('startFlow', fields);
    const result = await wait();
    const round = result.rounds[0];
    expect(result.error).toBeUndefined();
    expect(targets).toHaveLength(2);
    expect(targets[0]).toBe(round.target);
    expect(round.comparisons).toMatchObject([{ base: fields.base, checkout: targets[1], target: targets[0],
      cases: [{ criterion: 1, status: oldFails ? 'assertion' : 'same' }] }]);
    expect(round.comparisons![0].decision).toBeUndefined();
    expect(result.stage).toBe(oldFails ? 'accept' : 'review');
    expect(calls).toHaveLength(oldFails ? 6 : 2);
  } finally { runner.mockRestore(); }
}, 45000);

it.each(['same', 'changed', 'reactor'])('narrows only the old run on a verified matching tree (%s)', async mode => {
  const { repo, project, act, run } = await repoTicket();
  const code = 'src/main/java/shop/Add.java', test = 'src/test/java/shop/AddTest.java';
  for (const group of ['main', 'test']) await mkdir(join(repo, 'src', group, 'java/shop'), { recursive: true });
  await writeFile(join(repo, 'pom.xml'), '<project/>');
  if (mode === 'reactor') {
    await mkdir(join(repo, 'more'));
    await writeFile(join(repo, 'more/pom.xml'), '<project/>');
  }
  await writeFile(join(repo, code), 'original\n');
  await writeFile(join(repo, test), 'original test\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'baseline');
  const base = git(repo, 'rev-parse', 'HEAD');
  const suite = 'shop.AddTest', legacy = { name: '1 + 2 = 3', suite, status: 'passed' as const };
  const selected: string[][] = [];
  const runs: string[] = [];
  async function report(dir: string, target: string) {
    const old = target !== base && await readFile(join(dir, code), 'utf8') === 'original\n';
    const result = javaReport(target, !old);
    result.report.cases = target === base ? [] : [{ ...result.report.cases[0], name: 's002v1c2_negative', suite }];
    result.report.cases.push({ ...legacy, failureKind: undefined });
    result.report.passed = target === base || old ? 1 : 2;
    return result;
  }
  const full = vi.spyOn(runners, 'testCode').mockImplementation(async (dir, target) => {
    runs.push(target);
    return report(dir, target);
  });
  const focused = vi.spyOn(runners, 'compareClasses').mockImplementation(async (dir, target, suites) => {
    selected.push(suites);
    expect(await readFile(join(dir, code), 'utf8')).toBe('original\n');
    return { ...await report(dir, target), command: 'mvn -Dtest=shop.AddTest test' };
  });
  const review = flowAgent([]);
  ask = async (input, signal) => input.purpose === 'develop' ? JSON.stringify({ summary: '完成', edits: [
    input.worker === 'codex' ? { path: code, content: 'fixed\n' } : { path: test, content: 'new test\n' },
  ] }) : review(input, signal);
  try {
    const initial = await run('baseline', { base, files: [code, test] });
    expect(initial.rounds[0].tree).toBe(git(repo, 'rev-parse', 'HEAD^{tree}'));
    await run('test', { runner: 'maven', trusted: true, suites: ['ignored'] });
    await run('review', { panel });
    const done = await act('accept', { target: base });
    const item = await call('/projects/' + project.id + '/issues', {
      title: '支持负数', fromIssue: done.id, expectedVersion: done.version,
    }, 201);
    if (mode === 'changed') await writeFile(join(repo, 'README.md'), 'different\n');
    git(repo, 'commit', '--allow-empty', '-qam', 'new commit');
    const flow = actionsFor('/issues/' + item.id);
    await flow.act('confirm', { goal: '支持负数', scope: '', questions: [], criteria: [legacy.name, '负数'] });
    const tasks = [{ ...plans[0], files: [code], checks: [2] }, { ...plans[1], files: [test], inputs: [code], checks: [2] }];
    const launched = await flow.act('startFlow', { base: git(repo, 'rev-parse', 'HEAD'), tasks, runner: 'maven',
      trusted: true, review: true, focusComparison: true, suites: ['ignored'] });
    expect(launched.job).toMatchObject({ kind: 'develop', flow: { focusComparison: true } });
    const final = await flow.wait();
    expect(final.error).toBeUndefined();
    expect(final.stage).toBe('accept');
    const round = final.rounds[0];
    expect(runs.slice(0, 2)).toEqual([base, round.target]);
    expect(runs).toHaveLength(mode === 'same' ? 2 : 3);
    expect(selected).toEqual(mode === 'same' ? [[suite]] : []);
    expect(round.comparisons?.[0].suites).toEqual(selected[0]);
    const steps = final.events.flatMap(e => e.step ? [e.step] : []);
    expect(steps.map(s => s.kind)).toEqual(['develop', 'integrate', 'test', 'compare', 'review']);
    expect(steps.every(s => s.durationMs >= 0 && !s.stopped)).toBe(true);
    expect(round.tests).toHaveLength(1);
    expect(round.tests[0].command).toBe('mvn test');
    expect(final.documents['04-测试.md'].includes('旧版仅对照相关测试类')).toBe(mode === 'same');
  } finally { focused.mockRestore(); full.mockRestore(); }
}, 60000);

it.each([false, true])('keeps early Maven feedback out of evidence on a late failure or cancellation (cancel=%s)', async cancel => {
  const { act, path, wait, fields, calls } = await javaFlow();
  const feedback = { elapsedMs: 1234, suites: [addCase.suite], passed: 1, failed: 0, skipped: 0 };
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const runner = vi.spyOn(runners, 'testCode').mockImplementation(async (_dir, target, _data, signal, progress) => {
    expect(progress?.files).toContain(javaTest);
    progress!.update(feedback);
    await hold;
    signal.throwIfAborted();
    const result = javaReport(target, true);
    result.passed = false;
    result.report.failed = 1;
    result.report.cases.push({ ...addCase, name: 'anotherTest', status: 'failed', failureKind: 'assertion' });
    return result;
  });
  try {
    await act('startFlow', fields);
    await vi.waitFor(async () => expect((await call(path)).liveTest).toEqual(feedback), { timeout: 15000, interval: 150 });
    const view: TicketView = await call(path);
    expect(view.job?.kind).toBe('test');
    expect(view.rounds[0].tests).toEqual([]);
    expect(view.rounds[0].evidence).toBeUndefined();
    expect(JSON.stringify(view.documents)).not.toContain('elapsedMs');
    expect((await call(path)).version).toBe(view.version);
    await act('accept', { target: view.rounds[0].target }, 409);
    if (cancel) await act('cancel', { jobId: view.job!.id });
    release();
    const done = await wait();
    expect(done.liveTest).toBeUndefined();
    const tests = done.events.filter(e => e.step?.kind === 'test');
    expect(tests).toHaveLength(1);
    expect(!!tests[0].step?.stopped).toBe(cancel);
    expect(done.stage).toBe('test');
    expect(done.rounds[0].tests).toHaveLength(cancel ? 0 : 1);
    expect(done.rounds[0].evidence).toBeUndefined();
    expect(calls).toHaveLength(2);
    if (!cancel) expect(done.rounds[0].tests[0].report?.failed).toBe(1);
  } finally { release(); runner.mockRestore(); }
}, 45000);

it.each(['test', 'compare'])('resumes an interrupted Maven %s in another checkout and never reuses a partial report', async step => {
  const { act, path, wait, fields, calls } = await javaFlow();
  let arrived!: () => void;
  const ready = new Promise<void>(resolve => { arrived = resolve; });
  const directories: string[] = [];
  const runner = vi.spyOn(runners, 'testCode').mockImplementation(async (dir, target, _data, signal) => {
    directories.push(dir);
    const current = await readFile(join(dir, javaCode), 'utf8') === 'fixed\n';
    if (directories.length === (step === 'test' ? 1 : 2)) {
      arrived();
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    }
    return javaReport(target, current);
  });
  try {
    const started = await act('startFlow', fields);
    await ready;
    expect((await call(path)).job).toMatchObject({ kind: step, id: started.job!.id });
    await server.close(); await boot();
    const paused: TicketView = await call(path);
    expect(paused.job).toBeUndefined();
    expect(paused.rounds[0].tests).toHaveLength(step === 'test' ? 0 : 1);
    expect(paused.rounds[0].comparisons?.[0]?.checkout).toBeUndefined();
    expect(calls).toHaveLength(2);
    await act('resumeFlow', { base: fields.base, runner: 'maven', review: true, trusted: true, focusComparison: true }, 409);
    await act('resumeFlow', { base: fields.base, runner: 'maven', review: true, trusted: true });
    const final = await wait();
    expect(final.error).toBeUndefined();
    expect(final.stage).toBe('accept');
    const round = final.rounds[0];
    expect(round.target).toBe(paused.rounds[0].target);
    expect(round.tests).toHaveLength(1);
    expect(round.comparisons).toHaveLength(step === 'test' ? 1 : 2);
    expect(round.comparisons!.at(-1)!.cases).toMatchObject([{ status: 'assertion' }]);
    expect(directories).toHaveLength(3);
    expect(new Set(directories).size).toBe(3);
    expect(calls).toHaveLength(6);
  } finally { runner.mockRestore(); }
}, 60000);

it('repairs just the proven Maven implementation, reruns original tests and waits for one pinned owner decision', async () => {
  const { act, path, wait, fields, calls, agent } = await javaFlow();
  const permit = { base: fields.base, runner: 'maven', review: true, trusted: true };
  const runner = vi.spyOn(runners, 'testCode').mockImplementation(async (dir, target) =>
    javaReport(target, await readFile(join(dir, javaCode), 'utf8') === 'corrected\n'));
  ask = async (input, signal) => {
    if (input.purpose !== 'develop' || input.worker !== 'codex' || !input.prompt.includes('fixed\\n')) return agent(input, signal);
    const task = JSON.parse(input.prompt.split('\nDATA\n').at(-1)!);
    expect(task.files.map((f: { path: string; writable: boolean }) => [f.path, f.writable])).toEqual([[javaCode, true], [javaTest, false]]);
    expect(task.requiredFixes).toContain(addCase.name);
    expect(task.checks).toEqual([1]);
    expect(input.prompt).not.toContain('private output');
    calls.push('fix:' + input.worker);
    return JSON.stringify({ summary: '只修实现', edits: [{ path: javaCode, content: 'corrected\n' }] });
  };
  try {
    await act('startFlow', { ...fields, repair: true });
    const checked = await wait();
    expect(checked.error).toBeUndefined();
    expect(checked.rounds).toHaveLength(2);
    const [before, after] = checked.rounds;
    expect(checked.stage).toBe('test');
    expect(checked.pausedFlow?.repair).toBe('used');
    expect(before.tests[0].passed).toBe(false);
    expect(after.parent).toBe(before.target);
    expect(after.tests[0].passed).toBe(true);
    expect(after.resolutions).toBeUndefined();
    expect(calls).toEqual(['develop:codex', 'develop:pi', 'fix:codex']);
    expect(git(after.directory!, 'diff', '--name-only', before.target!, after.target!)).toBe(javaCode);
    await act('resumeFlow', permit, 409);
    const choice = { ...permit, target: after.target, run: 1, failures: ['1/1'] };
    for (const invalid of [{ failures: [] }, { failures: ['1/1', '1/1'] }, { run: 2 }, { target: before.target }]) {
      await act('confirmFlow', { ...choice, ...invalid }, 409);
    }
    const payload = { kind: 'confirmFlow', ...choice, expectedVersion: checked.version, requestId: randomUUID() };
    await call(path, payload, 403, true);
    const started = await call(path, payload);
    expect(started.job.kind).toBe('compare');
    const result = await wait();
    const last = result.rounds[1];
    expect(result.stage).toBe('accept');
    expect(last.resolutions).toMatchObject([{ failure: '1/1', decision: 'retest', target: after.target, retest: 1 }]);
    expect(last.comparisons).toMatchObject([{ base: fields.base, cases: [{ status: 'assertion' }] }]);
    expect((await call(path, payload)).version).toEqual(result.version);
    expect(calls).toHaveLength(7);
    expect(runner).toHaveBeenCalledTimes(3);
  } finally { runner.mockRestore(); }
}, 60000);

it.each(['old', 'ambiguous', 'unapproved', 'still red'])('stops bounded repair when the Maven failure is %s', async kind => {
  const { act, wait, calls, agent, fields } = await javaFlow();
  const name = kind === 'old' ? 's001v1c1_fromAnotherWorkbench' : addCase.name;
  const runner = vi.spyOn(runners, 'testCode').mockImplementation(async (_, target) => {
    const result = javaReport(target, false);
    result.report.cases[0].name = name;
    if (kind === 'ambiguous') result.report.cases.push({ ...result.report.cases[0], status: 'passed' });
    return result;
  });
  let repeated = 0;
  ask = async (input, signal) => {
    if (input.worker === 'codex' && calls.includes('develop:codex')) {
      repeated++;
      return JSON.stringify({ summary: '尝试返修', edits: [{ path: javaCode, content: 'still failing\n' }] });
    }
    return agent(input, signal);
  };
  try {
    await act('startFlow', { ...fields, repair: kind !== 'unapproved' });
    const state = await wait();
    expect(state.error).toBeUndefined();
    expect(state.stage).toBe('test');
    expect(state.pausedFlow).toBeUndefined();
    expect(repeated).toBe(kind === 'still red' ? 1 : 0);
    expect(state.rounds).toHaveLength(1 + repeated);
    if (kind === 'old') expect(state.rounds[0].tests[0].preexisting).toEqual([name]);
    expect(calls).toHaveLength(2);
    expect(runner).toHaveBeenCalledTimes(1 + repeated);
  } finally { runner.mockRestore(); }
}, 60000);

function formatFailure(dir: string, target: string) {
  return { target, source: 'runner' as const, command: 'mvn test', passed: false, at: 'now', output: [
    '退出码 1', '[INFO] BUILD FAILURE',
    '[ERROR] Failed to execute goal io.spring.javaformat:spring-javaformat-maven-plugin:0.0.48:validate (default) on project billing: Formatting violations found in the following files:',
    '[ERROR]  * ' + join(dir, javaTest), '[ERROR] ', '[ERROR] Run `spring-javaformat:apply` to fix.',
  ].join('\n') };
}

it('isolates a Spring format fix, retains the original dependency for repair and confirms both retests once', async () => {
  const { act, wait, fields, calls, agent } = await javaFlow();
  const seen: string[] = [];
  const runner = vi.spyOn(runners, 'testCode').mockImplementation(async (dir, target) => {
    seen.push(dir);
    if (seen.length === 1) return formatFailure(dir, target);
    expect(await readFile(join(dir, javaTest), 'utf8')).toBe('\tnew test\n');
    return javaReport(target, await readFile(join(dir, javaCode), 'utf8') === 'corrected\n');
  });
  let scratch = '';
  const format = vi.spyOn(runners, 'formatJava').mockImplementation(async dir => {
    scratch = dir;
    await writeFile(join(dir, javaTest), '\tnew test\n');
    await mkdir(join(dir, 'target'));
    await writeFile(join(dir, 'target', 'ignored'), 'old format work');
  });
  ask = async (input, signal) => {
    if (input.purpose !== 'develop' || input.worker !== 'codex' || !calls.includes('develop:codex')) return agent(input, signal);
    expect(input.prompt).not.toContain('spring-javaformat');
    expect(input.prompt).toContain(addCase.name);
    calls.push('fix');
    return JSON.stringify({ summary: '修正', edits: [{ path: javaCode, content: 'corrected\n' }] });
  };
  try {
    await act('startFlow', { ...fields, repair: true, format: true });
    const state = await wait();
    expect(state.error).toBeUndefined();
    expect(state.pausedFlow).toMatchObject({ repair: 'used', format: 'used' });
    expect(state.rounds).toHaveLength(3);
    const [first, second, third] = state.rounds;
    expect(second.formatted).toEqual([javaTest]);
    expect(second.parent).toBe(first.target);
    expect(git(second.directory!, 'diff', '--name-only', first.target!, second.target!)).toBe(javaTest);
    expect(third.parent).toBe(second.target);
    expect(git(third.directory!, 'diff', '--name-only', second.target!, third.target!)).toBe(javaCode);
    expect(state.documents['03-开发.md']).toContain('Spring Java Format');
    expect(format).toHaveBeenCalledOnce();
    expect(seen).not.toContain(scratch);
    const confirm = { trusted: true, review: true, runner: 'maven', base: fields.base, run: 1, target: third.target };
    await act('confirmFlow', { ...confirm, failures: ['2/1'] }, 409);
    await act('confirmFlow', { ...confirm, failures: ['1/1', '2/1'] });
    const result = await wait();
    expect(result.stage).toBe('accept');
    expect(result.rounds[2].resolutions?.map(r => r.failure)).toEqual(['1/1', '2/1']);
    expect(seen).toHaveLength(4);
    expect(calls).toHaveLength(7);
  } finally { runner.mockRestore(); format.mockRestore(); }
}, 70000);

it.each(['unapproved', 'extra file', 'mutated assertion', 'repeated', 'formatter error'])(
  'stops a Spring format attempt on `s and disallows direct launch', async kind => {
    const { act, wait, fields, calls } = await javaFlow();
    const runner = vi.spyOn(runners, 'testCode').mockImplementation(async (dir, target) => formatFailure(dir, target));
    const format = vi.spyOn(runners, 'formatJava').mockImplementation(async dir => {
      if (kind === 'formatter error') throw new Error('offline');
      if (kind === 'extra file') await writeFile(join(dir, 'unexpected'), 'invalid');
      await writeFile(join(dir, javaTest), kind === 'mutated assertion' ? 'new assertion\n' : '\tnew test\n');
    });
    try {
      await act('startFlow', { ...fields, format: kind !== 'unapproved' });
      const state = await wait();
      expect(state.stage).toBe('test');
      expect(state.rounds).toHaveLength(kind === 'repeated' ? 2 : 1);
      expect(state.pausedFlow).toBeUndefined();
      expect(format).toHaveBeenCalledTimes(kind === 'unapproved' ? 0 : 1);
      expect(runner).toHaveBeenCalledTimes(state.rounds.length);
      expect(calls).toHaveLength(2);
      expect(await act('format', { trusted: true, format: true }, 409)).toMatchObject({ code: 'FORMAT_NOT_ALLOWED' });
    } finally { runner.mockRestore(); format.mockRestore(); }
  }, 50000);

it('reopens a crash between a saved Maven result and its decision without consuming a repair or offering a dead end', async () => {
  const { act, path, wait, fields, calls } = await javaFlow();
  const runner = vi.spyOn(runners, 'testCode').mockImplementation(async (_dir, target) => javaReport(target, false));
  try {
    const start = await act('startFlow', fields);
    const failed = await wait();
    expect(failed.rounds[0].tests[0].report?.failed).toBe(1);
    for (const repair of [undefined, 'available'] as const) {
      await server.close();
      // Recreate just the durable boundary after the runner saved the
      // result, before Jobs could choose or record the next action.
      const db = new StudioStore(await realpath(join(root, 'data')), 43408);
      try {
        const saved = db.read(failed.id);
        saved.job = { ...start.job!, kind: 'test', flow: { ...start.job!.flow!, repair } };
        event(saved, '测试失败', 'mvn test', '本机测试');
        db.save(saved);
      } finally { db.close(); }
      await boot();
      const recovered: TicketView = await call(path);
      expect(recovered.job).toBeUndefined();
      expect(recovered.rounds).toHaveLength(1);
      expect(recovered.rounds[0].tests).toEqual(failed.rounds[0].tests);
      if (repair) expect(recovered.pausedFlow?.repair).toBe('available');
      else expect(recovered.pausedFlow).toBeUndefined();
      expect(calls).toHaveLength(2);
    }
  } finally { runner.mockRestore(); }
}, 45000);

async function comparisonProject() {
  const project = await javaProject();
  const { run, base } = project;
  const task = await run('develop', { tasks: [{ ...plans[0], files: [javaCode, javaTest, 'README.md'], worker: 'manual' }] });
  const directory = task.rounds[0].tasks[0].directory!;
  await writeFile(join(directory, javaCode), 'fixed\n');
  await writeFile(join(directory, javaTest), 'new test\n');
  await writeFile(join(directory, 'README.md'), 'unrelated\n');
  await run('collect', { index: 0 });
  const integrated = (await run('integrate')).rounds[0];
  const params = { base, target: integrated.target!, trusted: true, run: 1 };
  return { ...project, params, integrated };
}

it('runs the exact Java tests against the original code in a separate checkout only on explicit request', async () => {
  const { run, act, path, repo, params, integrated } = await comparisonProject();
  const { base, target } = params;
  const runner = vi.spyOn(runners, 'testCode').mockImplementation(async (directory, commit, data) => {
    const current = commit === target;
    expect(data.runner).toBe('maven');
    if (!current) {
      expect(directory).not.toBe(integrated.directory);
      expect(git(directory, 'rev-parse', 'HEAD^')).toBe(base);
      expect(git(directory, 'diff', '--name-only', base, commit)).toBe(javaTest);
      expect(await readFile(join(directory, javaCode), 'utf8')).toBe('original\n');
      expect(await readFile(join(directory, javaTest), 'utf8')).toBe('new test\n');
    }
    return { source: 'runner', target: commit, command: 'mvn test', at: 'now', output: 'private output', passed: current,
      report: { passed: +current, failed: +!current, skipped: 0, expected: 0, todo: 0, cases: [
        current ? { ...addCase, status: 'passed' } : { ...addCase, status: 'failed', failureKind: 'assertion' },
      ] } };
  });
  try {
    await run('test', { runner: 'maven', trusted: true });
    expect(runner).toHaveBeenCalledTimes(1);
    const compared = await run('compare', { ...params, files: ['README.md'], runner: 'node' });
    expect(compared.stage).toBe('review');
    expect(compared.rounds[0].tests).toHaveLength(1);
    expect(compared.rounds[0].comparisons).toMatchObject([{ base, target, run: 1, otherFailures: 0,
      cases: [{ ...addCase, criterion: 1, status: 'assertion' }] }]);
    expect(compared.rounds[0].directory).toBe(integrated.directory);
    expect(compared.documents['NEXT.md']).toContain('旧版断言失败');
    expect(compared.documents['04-测试.md']).toContain(addCase.name);
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(base);
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(git(integrated.directory!, 'rev-parse', 'HEAD')).toBe(target);
    for (const override of [{ base: target }, { target: base }, { run: 2 }]) await act('compare', { ...params, ...override }, 409);
    await act('compare', { ...params, trusted: 'true' }, 400);
    await call(path, { kind: 'compare', ...params, expectedVersion: compared.version }, 403, true);
    expect(runner).toHaveBeenCalledTimes(2);
  } finally { runner.mockRestore(); }
}, 40000);

it('does not silently link a numbered Java test that already existed at the requirement base', async () => {
  const { run, act, params } = await comparisonProject();
  const name = 's001v1c1_fromAnotherWorkbench';
  const runner = vi.spyOn(runners, 'testCode').mockImplementation(async (_, target) => ({
    source: 'runner', target, command: 'mvn test', at: 'now', output: '', passed: true,
    report: { passed: 1, failed: 0, skipped: 0, expected: 0, todo: 0, cases: [{ ...addCase, name, status: 'passed' }] },
  }));
  try {
    const tested = await run('test', { runner: 'maven', trusted: true });
    expect(tested.rounds[0].evidence ?? []).toHaveLength(0);
    expect(tested.rounds[0].tests[0].preexisting).toEqual([name]);
    await act('compare', params, 409);
    const linked = await act('linkEvidence', { ...params, checks: [1], caseNumbers: [1] });
    expect(linked.rounds[0].evidence).toMatchObject([{ via: 'owner', names: [addCase.suite + '#' + name] }]);
  } finally { runner.mockRestore(); }
}, 40000);

it('keeps an inconclusive comparison visible through restart and requires a new decision after a supplement', async () => {
  const { run, act, params, path } = await comparisonProject();
  const { target } = params;
  const runner = vi.spyOn(runners, 'testCode').mockImplementation(async (_, commit) => ({
    source: 'runner', target: commit, command: 'mvn test', at: 'now', output: 'private output', passed: true,
    report: { passed: 1, failed: 0, skipped: 0, expected: 0, todo: 0, cases: [{ ...addCase, status: 'passed' }] },
  }));
  const maven = { runner: 'maven', trusted: true };
  const reason = '独立保留旧行为，核对依据只在本机';
  try {
    await run('test', maven);
    const checked = await run('compare', params);
    expect(checked.rounds[0].comparisons?.[0].cases[0].status).toBe('same');
    await server.close(); await boot();
    expect((await call('')).issues[0]).toMatchObject({ next: '核对新旧版本', attention: 'blocked' });
    await act('review', { panel }, 409);
    await act('accept', { target }, 409);
    await act('resolveComparison', { ...params, reason: ' ' }, 400);
    await act('resolveComparison', { ...params, reason, target: 'wrong' }, 409);
    const accepted = await act('resolveComparison', { ...params, reason });
    expect(accepted.rounds[0].comparisons?.[0].decision?.reason).toBe(reason);
    expect((await call('')).issues[0].next).toBe('发起并行评审');
    await act('supplement', { target });
    await run('test', maven);
    await act('review', { panel }, 409);
    await act('resolveComparison', { ...params, reason }, 409);
    await act('compare', params, 409);
    const retried = await run('compare', { ...params, run: 2 });
    expect(retried.rounds[0].comparisons).toHaveLength(2);
    await act('review', { panel }, 409);
    await act('resolveComparison', { ...params, run: 2, reason });
    const messages: string[] = [];
    ask = async ({ purpose, prompt }) => {
      messages.push(prompt);
      return JSON.stringify(purpose === 'review' ? { summary: '核对测试', findings: [] } : { reasoning: '一致', fix: [] });
    };
    const reviewed = await run('review', { panel });
    expect(reviewed.stage).toBe('accept');
    expect(messages).toHaveLength(4);
    expect(messages.every(message => message.includes('"bothPassed":1') && message.includes('"acknowledged":true'))).toBe(true);
    expect(messages.join(' ')).not.toMatch(/private output|只在本机|s001v1c1_addsTwoNumbers/);
    await act('compare', { ...params, run: 2 }, 409);
    const delivered = await act('accept', { target });
    expect(delivered.stage).toBe('done');
    expect(delivered.documents['07-交付.md']).toContain(reason);
    expect((await call(path)).rounds[0].tests).toHaveLength(2);
  } finally { runner.mockRestore(); }
}, 60000);

it('invalidates an interrupted or dirty comparison without losing the green current run', async () => {
  const { act, run, wait, params } = await comparisonProject();
  let attempt = 0;
  const dirs = new Set<string>();
  const runner = vi.spyOn(runners, 'testCode').mockImplementation(async (dir, target, _input, signal) => {
    const current = target === params.target;
    if (!current) {
      dirs.add(dir);
      if (++attempt === 1) {
        signal.throwIfAborted();
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        signal.throwIfAborted();
      }
      if (attempt === 2) await writeFile(join(dir, javaTest), 'modified during comparison');
    }
    return { source: 'runner', target, command: 'mvn test', at: 'now', output: 'local only', passed: current,
      report: { passed: +current, failed: +!current, skipped: 0, expected: 0, todo: 0, cases: [
        current ? { ...addCase, status: 'passed' } : { ...addCase, status: 'failed', failureKind: 'assertion' },
      ] } };
  });
  try {
    await run('test', { runner: 'maven', trusted: true });
    const running = await act('compare', params);
    await act('compare', params, 409);
    await vi.waitFor(() => expect(attempt).toBe(1), { timeout: 20000 });
    await act('cancel', { jobId: running.job!.id });
    expect((await wait()).error).toContain('已停止');
    await act('review', { panel }, 409);
    const dirty = await run('compare', params, true);
    expect(dirty.errorCode).toBe('DIRTY');
    await act('review', { panel }, 409);
    const checked = await run('compare', params);
    expect(checked.rounds[0].comparisons?.map(c => c.cases[0].status)).toEqual(['unknown', 'unknown', 'assertion']);
    expect(checked.rounds[0].tests).toHaveLength(1);
    expect(dirs.size).toBe(3);
    expect((await call('')).issues[0].next).toBe('发起并行评审');
  } finally { runner.mockRestore(); }
}, 60000);

it('uses the same Git target without stale Maven classes and preserves the previous directory', async () => {
  const { run, act, initial } = await mavenProject();
  const dir = initial.directory!;
  const maven = { runner: 'maven', trusted: true };
  // Use the real Git directories and job handling without needing Maven or a network.
  const runner = vi.spyOn(runners, 'testCode').mockImplementation(async (directory, target) => {
    expect(git(directory, 'rev-parse', 'HEAD')).toBe(initial.target);
    return { command: 'mvn test', target, source: 'runner', at: new Date().toISOString(), passed: false, output: 'failed' };
  });
  try {
    await mkdir(join(dir, '.cache'));
    await writeFile(join(dir, '.cache', 'other'), 'unrelated');
    expect((await run('test', maven)).rounds[0].directory).toBe(dir);
    const classes = join(dir, 'billing', 'target', 'test-classes');
    await mkdir(classes, { recursive: true });
    const stale = join(classes, 'Old.class');
    await writeFile(stale, 'stale');
    expect(git(dir, 'status', '--porcelain')).toBe('');
    await act('test', { runner: 'maven', trusted: false }, 400);
    await writeFile(join(dir, 'README.md'), 'local work');
    expect((await run('test', maven, true)).errorCode).toBe('DIRTY');
    expect(runner).toHaveBeenCalledTimes(1);
    await writeFile(join(dir, 'README.md'), 'test\n');
    const tested = await run('test', maven);
    const fresh = tested.rounds[0].directory!;
    expect(fresh).not.toBe(dir);
    expect(runner.mock.calls[1][0]).toBe(fresh);
    expect(tested.rounds[0].target).toBe(initial.target);
    expect(tested.documents['06-变更记录.md']).toContain(dir);
    expect(await readFile(stale, 'utf8')).toBe('stale');
    await expect(readFile(join(fresh, 'billing', 'target', 'test-classes', 'Old.class'))).rejects.toMatchObject({ code: 'ENOENT' });
    await mkdir(join(fresh, 'target'));
    await writeFile(join(fresh, 'target', 'old.jar'), 'original');
    expect((await run('test', maven)).rounds[0].directory).not.toBe(fresh);
  } finally { runner.mockRestore(); }
}, 60000);

it('will not use committed Maven bytecode as a fresh test result', async () => {
  const { run, initial } = await mavenProject(true);
  const blocked = await run('test', { runner: 'maven', trusted: true }, true);
  expect(blocked.errorCode).toBe('TRACKED_CLASSES');
  expect(blocked.stage).toBe('test');
  expect(blocked.rounds[0].tests).toHaveLength(0);
  expect(blocked.rounds[0].directory).toBe(initial.directory);
}, 30000);

it('does not accept a hidden change in the test checkout and can re-create it without deleting the old one', async () => {
  const { directory, target, run, act } = await practice();
  git(directory, 'update-index', '--assume-unchanged', 'total.cjs');
  await writeFile(join(directory, 'total.cjs'), 'throw Error("edited");\n');
  expect(git(directory, 'status', '--porcelain')).toBe('');
  const bad = await run('test', { runner: 'manual', command: 'test', passed: true, output: 'ok' }, true);
  expect(bad.stage).toBe('test');
  expect(bad.error).toBeTruthy();
  expect(bad.rounds[0].tests).toHaveLength(0);
  await act('refresh', { target: 'bogus' }, 409);
  const fresh = await run('refresh', { target });
  expect(fresh.documents['06-变更记录.md']).toContain(directory);
  expect(fresh.rounds[0].directory).not.toBe(directory);
  expect(await readFile(join(directory, 'total.cjs'), 'utf8')).toContain('edited');
  const tested = await run('test', { runner: 'node', trusted: true });
  expect(tested.stage).toBe('review');
}, 30000);

it('retires work instructions on archive or revision but keeps the previous handoff intact', async () => {
  const { act, run, path } = await repoTicket();
  const manual = await run('develop', { tasks: [{ ...plans[0], worker: 'manual' }] });
  const dir = manual.rounds[0].tasks[0].directory!;
  expect(manual.documents['NEXT.md']).toContain(dir);
  const archived = await act('archive');
  expect(archived.documents['NEXT.md']).not.toContain(' task note ');
  expect(archived.documents['NEXT.md']).not.toContain(dir);
  expect((await act('restore')).documents['NEXT.md']).toContain(dir);
  const draft = await act('revise', { reason: '更改计算方法' });
  const handoff = await readFile(join(draft.folder, 'NEXT.md'), 'utf8');
  expect(handoff).toBe((await call(path, undefined, 200, true)).documents['NEXT.md']);
  expect(handoff).not.toContain(dir);
  expect(handoff).not.toContain('进入对应的独立工作目录');
  expect(handoff).toContain('更改计算方法');
  expect(draft.documents['03-开发.md']).toContain(dir);
  expect((await call(path + '/history/' + manual.version)).markdown).toContain(dir);
  await act('collect', { index: 0 }, 409);
}, 20000);

it('allows replanning a started round without silently changing requirements or losing external work', async () => {
  const { act, run, base } = await repoTicket();
  await act('replan', { reason: 'no tasks' }, 409);
  const started = await run('develop', { tasks: [{ ...plans[0], worker: 'manual' }] });
  const dir = started.rounds[0].tasks[0].directory!;
  await writeFile(join(dir, 'sum.cjs'), 'pending');
  const next = await act('replan', { reason: '拆出专门的测试任务' });
  expect(next.revision).toBe(1);
  expect(next.suggestions?.[0].files).toEqual(['sum.cjs']);
  expect(next.rounds[1]).toMatchObject({ parent: base, tasks: [], tests: [] });
  expect(next.documents['03-开发.md']).toContain(dir);
  expect(next.documents['06-变更记录.md']).toContain('拆出专门的测试任务');
  const restarted = await run('develop', { tasks: plans.map(p => ({ ...p, worker: 'manual' })) });
  expect(restarted.rounds[1].tasks).toHaveLength(2);
  expect(restarted.rounds[1].tasks[0].directory).not.toBe(dir);
  expect(await readFile(join(dir, 'sum.cjs'), 'utf8')).toBe('pending');
}, 30000);

it('keeps valid clarification when optional assignments overlap and repairs blocked Markdown safely', async () => {
  const { act, run, path } = await repoTicket();
  await act('revise', { reason: '修改需求' });
  ask = async () => JSON.stringify({ goal: '梳理目标', criteria: ['新的验收条件'], questions: ['负数？'], tasks: [plans[0], plans[0]] });
  const draft = await run('refine', { worker: 'codex' });
  expect(draft.goal).toBe('梳理目标');
  expect(draft.suggestions?.length ?? 0).toBe(0);
  expect(draft.questions).toContainEqual({ prompt: '负数？', answer: '' });
  const keep = join(root, 'unrelated.md');
  const file = join(draft.folder, 'NEXT.md');
  await writeFile(keep, 'protected');
  await unlink(file);
  await link(keep, file);
  const saved = await act('note', { message: '尚未回答' });
  expect(saved.documentError).toBeTruthy();
  expect(saved.documents['NEXT.md']).toContain('尚未回答');
  expect(await readFile(keep, 'utf8')).toBe('protected');
  await unlink(file);
  const restored = await call(path, { kind: 'rebuild' });
  expect(restored.documentError).toBeUndefined();
  expect(await readFile(file, 'utf8')).toContain('尚未回答');
  expect(await readFile(keep, 'utf8')).toBe('protected');
});

it('keeps a failed run open across manual passes and repairs, and binds its resolution to a matching retest', async () => {
  const { act, run, path } = await repoTicket();
  const manual = await run('develop', { tasks: [{ ...plans[1], worker: 'manual' }] });
  await writeFile(join(manual.rounds[0].tasks[0].directory!, 'sum.test.cjs'), testCode);
  await run('collect', { index: 0 });
  await run('integrate');
  const failed = await run('test', { runner: 'node', trusted: true });
  const target = failed.rounds[0].target;
  expect(failed.rounds[0].tests[0].passed).toBe(false);
  const green = await run('test', { runner: 'manual', command: '查看文件', output: '文件存在'.repeat(1800) + '完成核对', passed: true });
  expect(green.documents['NEXT.md']).toContain('测试版本 ' + target);
  expect(green.documents['NEXT.md']).toContain('查看文件');
  expect(green.documents['NEXT.md']).toContain('完成核对');
  expect(green.documents['NEXT.md']).not.toContain('文件存在'.repeat(1800));
  expect(green.stage).toBe('test');
  expect(green.documents['NEXT.md']).toContain('未处理的失败');
  await act('review', { panel }, 409);
  const resolve = { target, failure: '1/1', decision: 'retest', reason: '已补测' };
  await act('resolveFailure', resolve, 409);
  await act('resolveFailure', { ...resolve, decision: 'risk', reason: '' }, 400);
  await call(path, { kind: 'resolveFailure', ...resolve, decision: 'risk', expectedVersion: green.version }, 403, true);
  await act('return', { reason: '修正加法' });
  const next = await run('develop', { base: target, tasks: [{ ...plans[0], worker: 'manual' }] });
  await writeFile(join(next.rounds[1].tasks[0].directory!, 'sum.cjs'), 'module.exports = (a,b) => a+b;\n');
  await run('collect', { index: 0 });
  await run('integrate');
  const fixed = await run('test', { runner: 'node', trusted: true });
  expect(fixed.stage).toBe('test');
  await act('resolveFailure', resolve, 409);
  const decided = await act('resolveFailure', { ...resolve, target: fixed.rounds[1].target });
  expect(decided.stage).toBe('review');
  expect(decided.rounds[1].resolutions).toMatchObject([{ failure: '1/1', retest: 1, decision: 'retest' }]);
  expect(decided.documents['04-测试.md']).toContain('已补测');
  await server.close(); await boot();
  expect((await call(path)).documents['04-测试.md']).toEqual(decided.documents['04-测试.md']);
}, 50000);

it('refuses to call the same command a retest when the failing case has been skipped or removed', async () => {
  const { act, run } = await repoTicket();
  const attempt = async (body: string) => {
    const active = await run('develop', { tasks: [{ ...plans[1], worker: 'manual' }] });
    await writeFile(join(active.rounds.at(-1)!.tasks[0].directory!, 'sum.test.cjs'), body);
    await run('collect', { index: 0 });
    await run('integrate');
    return run('test', { runner: 'node', trusted: true });
  };
  const first = await attempt(testCode);
  expect(first.rounds[0].tests[0].report?.failed).toBe(1);
  await act('return', { reason: '补充另一项检查' });
  const second = await attempt(testCode.replace("('sum',", ".skip('sum',") +
    "require('node:test')('unrelated', () => require('node:assert').ok(true));\n");
  const round = second.rounds.at(-1)!;
  expect(round.tests[0].passed).toBe(true);
  expect(second.stage).toBe('test');
  const disposition = { failure: '1/1', target: round.target, decision: 'retest', reason: '同一命令' };
  expect(await act('resolveFailure', disposition, 409)).toMatchObject({ code: 'NO_RETEST' });
  expect(second.documents['NEXT.md']).toContain('未复测用例');
  expect(second.documents['NEXT.md']).toContain('sum');
}, 40000);

it('requires a real success even if Python classifies failures as expected', async () => {
  const file = join(root, 'test_example.py');
  const run = () => runners.testCode(root, 'target', { runner: 'python', trusted: true }, new AbortController().signal);
  const cases = [
    'import unittest', 'class Example(unittest.TestCase):',
    '    @unittest.expectedFailure', '    def test_pending(self): self.fail()',
    '    @unittest.skip("later")', '    def test_skipped(self): pass', '',
  ].join('\n');
  await writeFile(file, cases);
  const pending = await run();
  expect(pending.output).toContain('expected failures=1');
  expect(pending.passed).toBe(false);
  expect(pending.report).toMatchObject({ passed: 0, expected: 1, skipped: 1 });
  await writeFile(file, cases + '    def test_valid(self): self.assertEqual(2+2, 4)\n');
  expect(await run()).toMatchObject({ passed: true, report: { passed: 1, expected: 1, skipped: 1 } });
}, 15000);

it('requires actual test output for npm and rejects zero or all-skipped Node results', async () => {
  const run = (runner: string) => runners.testCode(root, 'target', { runner, trusted: true }, new AbortController().signal);
  const script = (test: string) => writeFile(join(root, 'package.json'), JSON.stringify({ scripts: { test } }));
  await script('node -e "process.exit(0)"');
  expect((await run('npm')).passed).toBe(false);
  await script('node --test');
  const skipped = join(root, 'basic.test.cjs');
  await writeFile(skipped, "require('node:test').skip('later', () => {});\n");
  expect((await run('node')).passed).toBe(false);
  expect((await run('npm')).passed).toBe(false);
  await writeFile(skipped, "require('node:test')('real', () => {});\n");
  expect((await run('npm')).passed).toBe(true);
}, 20000);

it('respects source line endings, refuses to overwrite local edits and links a fresh follow-up without approvals', async () => {
  const { repo, run, act, project, path } = await repoTicket(true);
  const create = '/projects/' + project.id + '/issues';
  const source: TicketView = await call(path);
  expect((await call(path + '/files')).dirty).toBe(false);
  await call(create, { title: '不应沿用未完成版本', fromIssue: source.id, expectedVersion: source.version }, 409);
  ask = async ({ purpose }) => {
    if (purpose === 'develop') return JSON.stringify({ summary: '求和', edits: [
      { path: 'sum.cjs', content: 'module.exports = (a, b) => a + b;\n' }, { path: 'sum.test.cjs', content: testCode },
    ] });
    if (purpose === 'review') return JSON.stringify({ summary: '符合要求', findings: [] });
    return JSON.stringify({ reasoning: '核对通过', fix: [] });
  };
  await act('note', { message: '后续还需要小数运算' });
  await run('develop', { tasks: [{ ...plans[0], files: ['sum.cjs', 'sum.test.cjs'] }] });
  const integrated = await run('integrate');
  const { target } = integrated.rounds[0];
  await run('test', { runner: 'node', trusted: true });
  await act('linkEvidence', { run: 1, target, checks: [1], reason: 'sum 用例直接核对 1 + 2 = 3' });
  await run('review', { panel });
  const done = await act('accept', { target, spec: { mode: 'add', edition: 0 } });
  const handoff = () => call('/projects/' + project.id + '/handoff');
  const key = done.rounds[0].publication!.key;
  const pending = await handoff();
  expect(pending.comparison).toMatchObject({ edition: 1, commit: git(repo, 'rev-parse', 'HEAD'),
    differences: { [key]: ['sum.cjs', 'sum.test.cjs'] } });
  expect(pending.markdown).toContain('2 个文件有差异');
  const before = await readFile(join(repo, 'sum.cjs'), 'utf8');
  await writeFile(join(repo, 'sum.cjs'), 'user change\r\n');
  expect((await run('apply', { target, confirmed: true }, true)).applied).toBeFalsy();
  expect(await readFile(join(repo, 'sum.cjs'), 'utf8')).toBe('user change\r\n');
  await writeFile(join(repo, 'sum.cjs'), before);
  const applied = await run('apply', { target, confirmed: true });
  expect(applied.applied).toBe(true);
  expect((await handoff()).comparison).toEqual(pending.comparison);
  expect(await readFile(join(repo, 'sum.cjs'), 'utf8')).toBe('module.exports = (a, b) => a + b;\r\n');
  expect(git(repo, 'diff', '--cached', '--name-only')).toBe('');
  expect(applied.documents['NEXT.md']).toContain('后续还需要小数运算');
  const request = { requestId: randomUUID(), title: '增加小数支持', fromIssue: source.id, expectedVersion: applied.version };
  await call(create, { ...request, expectedVersion: done.version }, 409);
  const other = await call('/projects', { name: '不相关项目' }, 201);
  await call('/projects/' + other.id + '/issues', request, 409);
  const follow = await call(create, request, 201);
  expect((await call(create, request, 201)).id).toBe(follow.id);
  expect(follow).toMatchObject({ stage: 'clarify', base: '', rounds: [], revisions: [], previous: { id: source.id, target } });
  expect(follow.criteria).toEqual(source.criteria);
  expect(follow.documents['NEXT.md']).toContain('../S-001/NEXT.md');
  const original = await call(path);
  expect(original.followUps).toHaveLength(1);
  expect(original.documents['01-需求.md']).toContain('../S-002/NEXT.md');
  expect(await readFile(join(original.folder, '01-需求.md'), 'utf8')).toBe(original.documents['01-需求.md']);
  const actions = actionsFor('/issues/' + follow.id);
  await actions.act('confirm', { goal: '支持小数', scope: '', criteria: ['1.2 + 1.1 ≈ 2.3'], questions: [] });
  const files = await call(actions.path + '/files');
  expect(files.continuation).toBe('different');
  const tasks = [{ ...plans[0], worker: 'manual' }];
  expect(await actions.act('develop', { base: files.base, tasks }, 409)).toMatchObject({ code: 'CHOOSE_START' });
  await actions.act('chooseStart', { from: 'delivery', base: files.base }, 409);
  const selection = await actions.run('chooseStart', { from: 'delivery', base: target });
  expect(selection.base).toBe(target);
  const development = await actions.run('develop', { base: target, tasks });
  expect(await readFile(join(development.rounds[0].tasks[0].directory!, 'sum.cjs'), 'utf8')).toContain('a + b');
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(files.base);
  git(repo, '-c', 'core.autocrlf=true', 'add', '.');
  git(repo, '-c', 'core.autocrlf=true', 'commit', '-qm', 'merge previous delivery');
  const later = await call(create, { ...request, requestId: randomUUID(), expectedVersion: original.version }, 201);
  const laterActions = actionsFor('/issues/' + later.id);
  await laterActions.act('confirm', { goal: '小数', scope: '', criteria: ['接受小数'], questions: [] });
  const updated = await call(laterActions.path + '/files');
  expect(updated.continuation).toBe('included');
  expect((await laterActions.run('develop', { base: updated.base, tasks })).base).toBe(updated.base);
  const merged = await handoff();
  expect(merged.comparison.commit).toBe(updated.base);
  expect(merged.comparison.differences[key]).toEqual([]);
  expect(merged.markdown).toContain('交付文件一致');
  await writeFile(join(repo, 'README.md'), 'unrelated\r\n');
  git(repo, '-c', 'core.autocrlf=true', 'commit', '-qam', 'unrelated');
  expect((await handoff()).comparison.differences[key]).toEqual([]);
  await writeFile(join(repo, 'sum.cjs'), 'module.exports = () => 99;\r\n');
  git(repo, '-c', 'core.autocrlf=true', 'commit', '-qam', 'change again');
  const changed = await handoff();
  expect(changed.comparison.differences[key]).toEqual(['sum.cjs']);
  const report = await readFile(join(changed.path, '..', 'requirements', key + '.md'), 'utf8');
  expect(report).toContain(changed.comparison.commit);
  expect(report).toContain('1 个文件有差异');
  await rename(repo, repo + '-moved');
  const missing = await handoff();
  expect(missing.comparison.commit).toBeUndefined();
  expect(missing.markdown).toContain('原项目提交未核对');
  expect(missing.markdown).not.toContain(changed.comparison.commit);
}, 45000);
