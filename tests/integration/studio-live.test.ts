import { expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import type { TicketView } from '../../src/shared/studio.js';

// Inspect the tiny arithmetic fixture before trusting a generated test suite.
// This narrow allowlist is for the fixture only, not a general JS sandbox.
async function checkFixture(dir: string) {
  for (const file of ['sum.cjs', 'sum.test.cjs']) {
    const text = await readFile(join(dir, file), 'utf8');
    expect(text.length).toBeLessThan(7000);
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const inspect = (node: ts.Node) => {
      if (ts.isIdentifier(node)) {
        expect(node.text).toMatch(/^(?:module|exports|require|assert|test|it|describe|strict|equal|strictEqual|deepStrictEqual|sum|a|b|x|y|add|left|right|actual|expected)$/);
      }
      if (ts.isCallExpression(node) && node.expression.getText(source) === 'require') {
        expect(node.arguments).toHaveLength(1);
        const name = node.arguments[0];
        if (!ts.isStringLiteral(name)) throw Error('Dynamic import in arithmetic fixture');
        expect(['node:test', 'node:assert/strict', 'node:assert', './sum.cjs']).toContain(name.text);
      }
      if (ts.isElementAccessExpression(node) || ts.isNewExpression(node) || ts.isThisTypeNode(node) ||
        node.kind === ts.SyntaxKind.ImportKeyword || node.kind === ts.SyntaxKind.ThisKeyword || ts.isIterationStatement(node, false)) {
        throw Error('Unexpected operation in the arithmetic fixture');
      }
      ts.forEachChild(node, inspect);
    };
    inspect(source);
  }
  // Do not rely on model-written tests or a vote alone. Compare the result for
  // every allowed input pair with an independent reference implementation.
  const oracle = [
    "const sum = require('./sum.cjs')",
    'let cases = 0',
    'for (let a = -100; a <= 100; a++) for (let b = -100; b <= 100; b++) {',
    '  if (sum(a, b) !== a + b) throw Error("Unexpected sum at " + a + ", " + b)',
    '  cases++',
    '}',
    'console.log(cases)',
  ].join('\n');
  const checked = execFileSync(process.execPath, ['--permission', '--allow-fs-read=' + dir, '-e', oracle],
    { cwd: dir, encoding: 'utf8', timeout: 12000, windowsHide: true,
      env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH } });
  expect(checked.trim()).toBe('40401');
  console.log(JSON.stringify({ independentlyCheckedPairs: 40401 }));
}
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
          status: issue.rounds.findLast(r => r.review)?.review?.state,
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
      await step('accept', { target: round.target });
      expect(issue.stage).toBe('done');
      expect(issue.documents['07-交付.md']).toContain('已关联 2/2');
      expect(await readFile(join(issue.folder, '05-评审.md'), 'utf8')).toContain('一致通过');
      expect(git('rev-parse', 'HEAD')).toBe(base);
      expect(git('status', '--porcelain')).toBe('');
    } finally { await app.close(); }
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, 850000);
