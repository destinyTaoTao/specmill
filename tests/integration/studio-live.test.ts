import { expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { checkFixture } from '../fixtures/studio-arithmetic.js';
import type { TicketView } from '../../src/shared/studio.js';

const repair = process.env.SPECMILL_REAL_REPAIR === '1';
const real = repair || process.env.SPECMILL_REQUIRE_REAL === '1' || process.env.SPECMILL_REAL_STUDIO === '1';
it.skipIf(!real)('real Codex + Pi use parallel Git worktrees, a Node test and a shared review on the compiled server', async () => {
  const root = await mkdtemp(join(tmpdir(), 'specmill-real-studio-'));
  const repo = join(root, 'sum');
  const pkg = resolve(process.env.SPECMILL_TEST_PACKAGE_DIR ?? '.');
  const { buildApp } = await import(pathToFileURL(join(pkg, 'dist-server/server/app.js')).href) as typeof import('../../src/server/app.js');
  try {
    for (const [source, dest] of [['SPECMILL_REAL_CODEX', 'SPECMILL_CODEX_BIN'], ['SPECMILL_REAL_PI', 'SPECMILL_PI_BIN'],
      ['SPECMILL_REAL_PI_MODEL', 'SPECMILL_PI_MODEL']]) if (process.env[source]) vi.stubEnv(dest, process.env[source]);
    await mkdir(repo);
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Trial', '-c', 'user.email=trial@example.invalid',
      '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=disabled', '-c', 'commit.gpgSign=false', ...args],
    { encoding: 'utf8', windowsHide: true }).trim();
    git('init', '-q');
    git('config', 'core.autocrlf', 'false');
    await writeFile(join(repo, 'sum.cjs'), 'module.exports = (a, b) => 0;\n');
    git('add', '.'); git('commit', '-qm', 'synthetic example');
    const base = git('rev-parse', 'HEAD');
    const port = 43412, host = '127.0.0.1:' + port, origin = 'http://' + host;
    const app = await buildApp({ dataDir: join(root, 'data'), port, ownerToken: 'test-owner', agentToken: 'test-agent' });
    try {
      const login = await app.inject({ method: 'POST', url: '/api/v1/session', headers: { origin, host }, payload: { token: 'test-owner' } });
      const cookie = String(login.headers['set-cookie']).split(';')[0];
      const request = async (url: string, body?: object) => {
        const response = await app.inject({ method: body ? 'POST' : 'GET', url: '/api/v1/studio' + url,
          headers: { origin, host, cookie, 'x-specmill-request': '1' }, payload: body && { requestId: randomUUID(), ...body } });
        expect(response.statusCode, response.body.slice(0, 150)).toBeLessThan(300);
        return response.json();
      };
      expect((await request('')).agents).toMatchObject({ codex: true, pi: true });
      const project = await request('/projects', { name: 'Synthetic sum', repo });
      let issue: TicketView = await request('/projects/' + project.id + '/issues', { title: '两个整数相加',
        brief: '实现 sum.cjs 导出的加法函数。只接收 -100 到 100 的两个整数，不做参数校验。用 Node 内置测试覆盖正数、负数和零。' });
      const id = '/issues/' + issue.id;
      const step = async (kind: string, data: object = {}) => {
        issue = await request(id, { kind, expectedVersion: issue.version, ...data });
        const deadline = Date.now() + 200000;
        while (issue.job && Date.now() < deadline) { await delay(500); issue = await request(id); }
        console.log(JSON.stringify({ kind, stage: issue.stage, round: issue.rounds.length,
          status: issue.rounds.filter(r => r.review).at(-1)?.review?.state,
          calls: issue.events.filter(e => e.run).length }));
        expect(issue.job).toBeUndefined();
        expect(issue.error, issue.error).toBeUndefined();
      };
      await step('refine', { worker: 'pi', includePaths: true });
      expect(issue.criteria.length).toBeGreaterThan(0);
      await step('confirm', { goal: '给定两个整数返回它们的和。sum.cjs 使用 CommonJS 直接 module.exports = (a, b) => a + b。',
        scope: '输入保证为 -100 到 100 的整数，不需要校验、类型转换和额外依赖。',
        questions: [], criteria: ['用 node:test 验证正数和零相加的结果', '用 node:test 验证负数相加，包含第二个参数为负数'] });
      const panel = [{ worker: 'codex', role: '实现正确性' }, { worker: 'pi', role: '测试有效性' }];
      if (repair) {
        await step('develop', { tasks: [{ title: '示例版本', worker: 'manual', files: ['sum.cjs', 'sum.test.cjs'] }] });
        const dir = issue.rounds[0].tasks[0].directory!;
        await writeFile(join(dir, 'sum.cjs'), 'module.exports = (a, b) => a + Math.abs(b);\n');
        await writeFile(join(dir, 'sum.test.cjs'),
          "require('node:test')('positive', () => require('node:assert/strict').equal(require('./sum.cjs')(2,3), 5));\n");
        await step('collect', { index: 0 });
        await step('integrate');
        await step('test', { runner: 'node', trusted: true });
        expect(issue.rounds[0].tests[0].passed).toBe(true);
        await step('review', { panel });
        if (issue.rounds[0].review?.state === 'disputed') {
          await step('discuss', { guidance: '请逐条对照确认的三类输入，检查第二个操作数为负数的情况。相同缺陷的每个有效编号都要列出。' });
        }
        const first = issue.rounds[0];
        expect(first.review?.state).toBe('changes');
        expect(first.review?.target).toBe(first.target);
        expect(first.review?.opinions.every(Boolean)).toBe(true);
        expect(first.review?.votes.at(-1)?.[0]?.fix).toEqual(first.review?.votes.at(-1)?.[1]?.fix);
        expect(issue.stage).toBe('develop');
        expect(issue.rounds[1].parent).toBe(first.target);
        expect(issue.rounds[1].reason).toMatch(/abs|负|negative/i);
        await step('plan', { worker: 'codex', includePaths: true });
        expect(issue.suggestions?.length).toBeGreaterThan(0);
      }
      await step('develop', { base: issue.rounds.at(-1)!.parent || base, tasks: [
        { title: '实现加法', worker: 'codex', files: ['sum.cjs'], instructions: '仅实现加法函数，测试由另一任务完成。' },
        { title: '验证加法', worker: 'pi', files: ['sum.test.cjs'], instructions: "使用 const test = require('node:test') 和 const assert = require('node:assert/strict')。const sum = require('./sum.cjs')。对 0、-100、100 和正负数分别直接调用 assert.strictEqual，覆盖第二个参数是负数。不用循环、数组或外部模块。" },
      ] });
      const tasks = issue.rounds.at(-1)!.tasks;
      expect(tasks.map(t => t.status)).toEqual(['done', 'done']);
      expect(tasks[0].directory).not.toBe(tasks[1].directory);
      await step('integrate');
      await checkFixture(issue.rounds.at(-1)!.directory!);
      await step('test', { runner: 'node', trusted: true });
      expect(issue.rounds.at(-1)!.tests[0].passed).toBe(true);
      expect(issue.rounds.at(-1)!.evidence).toMatchObject([{ criterion: 1, via: 'case' }, { criterion: 2, via: 'case' }]);
      await step('review', { panel });
      const round = issue.rounds.at(-1)!;
      if (repair) expect(round.target).not.toBe(issue.rounds[0].target);
      expect(round.review?.target).toBe(round.tests[0].target);
      expect(round.review?.opinions.every(Boolean)).toBe(true);
      expect(round.review?.votes[0].every(Boolean)).toBe(true);
      expect(round.review?.state, JSON.stringify(round.review?.opinions)).toBe('approved');
      const evidence = issue.events.flatMap(e => e.run ? [e.run.executor] : []);
      const discussions = repair ? issue.rounds[0].review!.votes.length : 0;
      expect(evidence.filter(w => w === 'codex')).toHaveLength(3 + (repair ? 2 + discussions : 0));
      expect(evidence.filter(w => w === 'pi')).toHaveLength(4 + (repair ? 1 + discussions : 0));
      console.log(JSON.stringify({ repair, evidence: issue.events.flatMap(e => e.run ?
        [{ worker: e.run.executor, ms: e.run.durationMs, model: e.run.model }] : []) }));
      await step('accept', { target: round.target, spec: { mode: 'add', topic: '整数加法', edition: 0 } });
      expect(issue.stage).toBe('done');
      expect(issue.documents['07-交付.md']).toContain('已关联 2/2');
      expect(await readFile(join(issue.folder, '05-评审.md'), 'utf8')).toContain('一致通过');
      expect(git('rev-parse', 'HEAD')).toBe(base);
      expect(git('status', '--porcelain')).toBe('');
      const index = '/projects/' + project.id;
      const active = (await request(index + '/specs')).history[0];
      expect(active).toMatchObject({ topic: '整数加法', target: round.target, round: round.number });
      expect(active.checks.map((c: { text: string }) => c.text)).toEqual(issue.criteria);
      const compare = () => request(index + '/handoff');
      expect((await compare()).comparison.differences[active.key]).toEqual(['sum.cjs', 'sum.test.cjs']);
      await step('apply', { target: round.target, confirmed: true });
      expect(issue.applied).toBe(true);
      expect(git('diff', '--cached', '--name-only')).toBe('');
      expect((await compare()).comparison.commit).toBe(base);
      await checkFixture(repo);
      git('add', 'sum.cjs', 'sum.test.cjs');
      git('commit', '-qm', 'integrate synthetic delivery');
      const confirmed = await compare();
      expect(confirmed.comparison.commit).toBe(git('rev-parse', 'HEAD'));
      expect(confirmed.comparison.differences[active.key]).toEqual([]);
      expect(confirmed.markdown).toContain('交付文件一致');
      const follow = await request(index + '/issues', { title: '增加范围', fromIssue: issue.id, expectedVersion: issue.version });
      expect(follow).toMatchObject({ stage: 'clarify', criteria: issue.criteria, rounds: [], previous: { target: round.target } });
      const next = '/issues/' + follow.id;
      await request(next, { kind: 'confirm', expectedVersion: follow.version });
      const files = await request(next + '/files');
      expect(files.continuation).toBe('included');
      console.log(JSON.stringify({ publication: active.key, checks: active.checks.length,
        appliedAndCommittedInFixture: true, comparison: 'match', followUp: files.continuation }));
    } finally { await app.close(); }
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, 850000);
