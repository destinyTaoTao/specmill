import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { buildApp } from '../../src/server/app.js';
import { readTestReport } from '../../src/cli/test-reports.js';
import { sameFingerprint } from '../../src/server/storage/request-ids.js';
import { decodeSecret, encodeSecret } from '../../src/shared/credentials.js';
import { startRequestId } from '../../src/shared/test-run.js';
import * as workspaceGit from '../../src/server/workspace/git.js';

const runFile = promisify(execFile);
const testAgentToken = 'c'.repeat(64);
const dirs: string[] = [];
const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
const headers = { host: '127.0.0.1:43226', origin: 'http://127.0.0.1:43226' };
const agentHeaders = { host: headers.host, authorization: `Bearer ${testAgentToken}` };
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function setup(maxProjectRecordsBytes?: number, criteria = ['测试全部通过', '文档齐全']) {
  const dataDir = await mkdtemp(join(tmpdir(), 'specmill-evidence-data-')); dirs.push(dataDir);
  const repoDir = await mkdtemp(join(tmpdir(), 'specmill-evidence-repo-')); dirs.push(repoDir);
  const git = (args: string[]) => {
    const result = spawnSync('git', ['-C', repoDir, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL', GIT_AUTHOR_NAME: '测试', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: '测试', GIT_COMMITTER_EMAIL: 'test@example.com' } });
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout;
  };
  git(['init', '-q']);
  await writeFile(join(repoDir, 'README.md'), '# 证据样本\n');
  const specContent = '# 验收规格\n\n- 条件一：测试通过\n- 条件二：文档齐全\n';
  await writeFile(join(repoDir, 'spec.md'), specContent);
  git(['add', 'README.md', 'spec.md']);
  git(['commit', '-q', '-m', 'init']);
  const headSha = git(['rev-parse', 'HEAD']).trim();
  const app = await buildApp({ dataDir, port: 43226, ownerToken: 'owner-token', agentToken: testAgentToken, maxProjectRecordsBytes }); apps.push(app);
  await app.listen({ host: '127.0.0.1', port: 43226 });
  const login = await app.inject({ method: 'POST', url: '/api/v1/session', headers, payload: { token: 'owner-token' } });
  const ownerHeaders = { ...headers, cookie: login.headers['set-cookie'] as string, 'x-specmill-request': '1' };
  const project = await app.inject({ method: 'POST', url: '/api/v1/projects', headers: ownerHeaders, payload: { name: '证据项目', requestId: 'ev-project' } });
  const projectId = project.json().resourceId as string;
  const workspace = await app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}/workspaces`, headers: ownerHeaders,
    payload: { requestId: 'ev-workspace', expectedVersion: null, payload: { workspaceId: null, path: repoDir } } });
  const workspaceId = workspace.json().resourceId as string;
  const change = await app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}/changes`, headers: ownerHeaders,
    payload: { requestId: 'ev-change', expectedVersion: null, payload: { title: '证据变更', goal: '验证证据流程', scope: '', nonGoals: '', criteria } } });
  const changeId = change.json().resourceId as string;
  const specSha = createHash('sha256').update(specContent, 'utf8').digest('hex');
  return { app, dataDir, repoDir, projectId, workspaceId, changeId, ownerHeaders, git, headSha, specSha, specContent };
}
async function startSession(app: Awaited<ReturnType<typeof buildApp>>, changeId: string, workspaceId: string, requestId: string, expectedVersion: number) {
  const started = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/writer-sessions`, headers: { ...agentHeaders, 'x-specmill-writer-token': 'a'.repeat(64) },
    payload: { requestId, expectedVersion, payload: { workspaceId, expectedBindingVersion: 1, toolLabel: '证据工具' } } });
  expect(started.statusCode).toBe(201);
  return started.json() as { resourceId: string; generation: number };
}

async function captureFixture() {
  const fixture = await setup(undefined, ['[test:sort] 按时间降序']);
  const { app, workspaceId, changeId, ownerHeaders, specSha, dataDir, repoDir } = fixture;
  const base = '/api/v1/changes/' + changeId;
  const read = async (path: string) => (await app.inject({ url: base + '/' + path, headers: ownerHeaders })).json();
  const frozen = await app.inject({ method: 'POST', url: base + '/baselines', headers: ownerHeaders, payload: {
    requestId: 'freeze', expectedVersion: 1, payload: { workspaceId, expectedBindingVersion: 1, path: 'spec.md', expectedSha256: specSha,
      selection: '# 验收规格', criterionLinks: [null], previousSourceItemId: null },
  } });
  expect(frozen.statusCode, frozen.body).toBe(201);
  await writeFile(join(dataDir, 'cli-token'), await encodeSecret(testAgentToken));
  const grant = join(dataDir, 'grant');
  const cli = (...args: string[]) => runFile(process.execPath, [
    '--import', pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href, resolve('src/cli/main.ts'), ...args.slice(0, 2),
    '--data-dir', dataDir, '--server', headers.origin, '--change', changeId, '--grant-file', grant, '--json', ...args.slice(2),
  ], { cwd: repoDir, timeout: 30000, windowsHide: true });
  await cli('session', 'start', '--workspace', workspaceId, '--version', '2', '--binding-version', '1', '--tool', 'test-run', '--request-id', 'writer');
  return { ...fixture, read, cli, baselineId: frozen.json().resourceId as string };
}

function runnerScript(failed = false) {
  const status = failed ? 'failed' : 'passed';
  const report = { success: !failed, numTotalTests: 1, numFailedTestSuites: Number(failed), numFailedTests: Number(failed),
    testResults: [{ name: 'cases.test.ts', status, assertionResults: [{ title: '[sort] order', status, failureMessages: failed ? ['private failure'] : [] }] }] };
  return `require('node:fs').writeFileSync(process.env.SPECMILL_REPORT, ${JSON.stringify(JSON.stringify(report))});`;
}

describe('execution evidence and acceptance targets', () => {
  it('[test.run] runs Vitest once, checks both Git observations and distinguishes capture from user acceptance', async () => {
    const { repoDir, git, read, cli, baselineId } = await captureFixture();
    await writeFile(join(repoDir, '.gitignore'), 'node_modules/\n');
    await writeFile(join(repoDir, 'sort.test.js'), "test('[sort] order', () => expect([1, 3].sort((a,b) => b-a)).toEqual([3, 1]));\n");
    git(['add', '.']); git(['commit', '-qm', 'test']);
    const commit = git(['rev-parse', 'HEAD']).trim();
    const vitest = join(dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');
    const args = ['test', 'run', '--request-id', 'run-vitest', '--', process.execPath, vitest,
      'run', '--globals', '--reporter=json', '--outputFile={report}'];
    const result = JSON.parse((await cli(...args)).stdout);
    expect(result).toMatchObject({ requestId: 'run-vitest', collection: { framework: 'vitest', baselineId, outcomes: [{ result: 'passed' }] },
      summary: { claimedCommit: commit, claimedClean: true, currentPasses: 0, targetStatus: 'missing' } });
    const runs = (await read('executions')).executions;
    expect(runs).toMatchObject([{ result: 'passed', claimedCommit: commit, claimedClean: true, commitVerified: true,
      uploadContext: { head: commit, dirty: false, capture: { runner: 'node', beforeHead: commit, durationMs: expect.any(Number),
        commandSha256: expect.stringMatching(/^[a-f0-9]{64}$/), reportSha256: result.collection.sha256 } } }]);
    expect((await read('evidence')).evidence).toMatchObject([{ result: 'passed', formal: true, actualCommit: commit }]);
    expect((await read('review')).snapshot.decisionCount).toBe(0);
    await expect(cli(...args)).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('TEST_ALREADY_STARTED') });
    expect((await read('executions')).executions).toHaveLength(1);
  }, 60000);

  it('[test.run-npm] captures a native Playwright report through an npm script without passing workbench settings to the tests', async () => {
    const { repoDir, git, read, cli, baselineId } = await captureFixture();
    const modules = createRequire(import.meta.url);
    await writeFile(join(repoDir, '.gitignore'), 'test-results/\n');
    await writeFile(join(repoDir, 'package.json'), JSON.stringify({ scripts: { test: 'node run.cjs' } }));
    await writeFile(join(repoDir, 'run.cjs'), `require(${JSON.stringify(modules.resolve('@playwright/test/cli'))});`);
    await writeFile(join(repoDir, 'sort.spec.cjs'), [
      `const { test, expect } = require(${JSON.stringify(modules.resolve('@playwright/test'))});`,
      "test('[sort] order', () => {",
      '  expect([1,3].sort((a,b) => b-a)).toEqual([3,1]);',
      '  expect(process.env.SPECMILL_REPORT).toBeTruthy();',
      '  expect(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE).toBe(process.env.SPECMILL_REPORT);',
      "  expect(Object.keys(process.env).filter(key => /^SPECMILL_/i.test(key))).toEqual(['SPECMILL_REPORT']);",
      '});',
    ].join('\n'));
    git(['add', '.']); git(['commit', '-qm', 'playwright']);
    const receipt = JSON.parse((await cli('test', 'run', '--', 'npm', 'test', '--', 'test', '--reporter=json')).stdout);
    expect(receipt.collection).toMatchObject({ framework: 'playwright', baselineId, outcomes: [{ result: 'passed' }] });
    expect((await read('executions')).executions).toMatchObject([{ uploadContext: { capture: {
      runner: 'npm', reportSha256: receipt.collection.sha256, beforeHead: git(['rev-parse', 'HEAD']).trim(),
    } } }]);
    expect((await read('review')).snapshot).toMatchObject({ evidenceCount: 1, decisionCount: 0 });
  }, 60000);

  it('[test.run-failure] records a failing report, returns a failure exit and never stores command arguments or logs', async () => {
    const { read, cli } = await captureFixture();
    const failed = await cli('test', 'run', '--', 'node', '-e',
      runnerScript(true) + "console.log('local-only-argument');process.exitCode=7").catch(error => error);
    expect(failed.code).toBe(1);
    const receipt = JSON.parse(failed.stdout);
    expect(receipt).toMatchObject({ requestId: expect.any(String), collection: { outcomes: [{ result: 'failed' }] } });
    const runs = await read('executions');
    expect(runs.executions).toMatchObject([{ exitStatus: '7', result: 'failed', uploadContext: { capture: { runner: 'node' } } }]);
    const review = await read('review');
    expect(review.criteria[0].blockingFailures).toHaveLength(1);
    expect(JSON.stringify([runs, receipt, review, await read('evidence')])).not.toMatch(/private failure|local-only-argument/);
    const nonzero = await cli('test', 'run', '--', 'node', '-e', runnerScript() + 'process.exitCode=1').catch(error => error);
    expect(nonzero.code).toBe(1);
    expect(JSON.parse(nonzero.stdout).collection.outcomes[0].result).toBe('inconclusive');
    expect((await read('evidence')).evidence).toHaveLength(1);
  }, 60000);

  it('[test.run-worktree] refuses to launch on a dirty tree and rejects post-run changes even with a passing report', async () => {
    const { cli, read, repoDir, dataDir, git } = await captureFixture();
    const marker = join(dataDir, 'launched');
    const script = `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran');` + runnerScript();
    const dirty = join(repoDir, 'extra.txt');
    await writeFile(dirty, 'pending');
    await expect(cli('test', 'run', '--', 'node', '-e', script)).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('TEST_WORKTREE_DIRTY') });
    await rm(dirty);
    await expect(cli('test', 'run', '--baseline', 'stale', '--', 'node', '-e', script)).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('BASELINE_CHANGED') });
    await expect(cli('test', 'run', '--claimed-clean', 'true', '--', 'node', '-e', script)).rejects.toMatchObject({ code: 2 });
    await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(cli('test', 'run', '--', 'node', '-e', script + "require('node:fs').writeFileSync('extra.txt', 'changed');"))
      .rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('TEST_WORKTREE_CHANGED') });
    expect(await readFile(marker, 'utf8')).toBe('ran');
    expect(await readFile(dirty, 'utf8')).toBe('changed');
    git(['add', 'extra.txt']); git(['commit', '-qm', 'new head']);
    await expect(cli('test', 'run', '--', 'node', '-e', script + "require('node:child_process').execFileSync('git',['checkout','--detach','HEAD~1']);"))
      .rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('TEST_WORKTREE_CHANGED') });
    expect((await read('executions')).executions).toEqual([]);
    expect((await read('evidence')).evidence).toEqual([]);
  }, 90000);

  it('[test.run-order] binds one start to one session and excludes failures registered during that execution', async () => {
    const { app, read, dataDir, workspaceId, changeId, baselineId, headSha, ownerHeaders } = await captureFixture();
    const { sessionId, generation, writerToken } = JSON.parse(await decodeSecret(await readFile(join(dataDir, 'grant'), 'utf8')));
    const writer = { ...agentHeaders, 'x-specmill-writer-token': writerToken };
    const grant = { writerSessionId: sessionId, generation };
    const url = '/api/v1/workspaces/' + workspaceId + '/observations';
    const testRun = { changeId, baselineId, requestId: 'long-test', runner: 'node', commandSha256: 'd'.repeat(64), nodeVersion: 'v24.22.3', platform: 'win32-x64' };
    const startBody = { requestId: startRequestId(testRun.requestId), expectedBindingVersion: 1, selectedUntracked: [], testRun, ...grant };
    const spoof = await app.inject({ method: 'POST', url, headers: ownerHeaders, payload: startBody });
    expect(spoof.statusCode).toBe(400);
    const [left, right] = await Promise.all([1, 2].map(() => app.inject({ method: 'POST', url, headers: writer, payload: startBody })));
    expect([left.statusCode, right.statusCode].sort()).toEqual([201, 409]);
    const start = (left.statusCode === 201 ? left : right).json();
    expect(start.testHead).toBe(headSha);
    const capture = { observationId: start.resourceId, durationMs: 1000 };
    const submit = (requestId: string, result: 'failed' | 'passed', observed?: typeof capture) => app.inject({
      method: 'POST', url: '/api/v1/changes/' + changeId + '/executions', headers: writer,
      payload: { requestId, workspaceId, ...grant, payload: { method: 'Vitest', result, claimedClean: true, claimedCommit: headSha,
        exitStatus: result === 'failed' ? '1' : '0', capture: observed,
        report: { baselineId, framework: 'vitest', sha256: 'e'.repeat(64), tests: [{ key: 'sort', result, file: 'sort.test.ts' }] } } },
    });
    const fail = await submit('in-between', 'failed');
    expect(fail.statusCode, fail.body).toBe(201);
    const reused = await submit('wrong-id', 'passed', capture);
    expect(reused.statusCode).toBe(409);
    expect(reused.json().code).toBe('INVALID_TEST_START');
    const pass = await submit('long-test', 'passed', capture);
    expect(pass.statusCode, pass.body).toBe(201);
    expect((await submit('long-test', 'passed', capture)).json()).toEqual(pass.json());
    const criterion = (await read('review')).criteria[0];
    expect(criterion.blockingFailures).toHaveLength(1);
    expect(criterion.evidence).toMatchObject([{ executionId: pass.json().resourceId, retestThrough: 0 }]);
    expect((await read('executions')).executions).toHaveLength(2);
  }, 60000);

  it('[test.run-invalid] refuses arbitrary or absent reports, missing executables, interrupted runs and stale outputs', async () => {
    const { read, cli } = await captureFixture();
    await expect(cli('test', 'run')).rejects.toMatchObject({ code: 2, stderr: expect.stringContaining('INVALID_ARGUMENT') });
    await expect(cli('test', 'run', '--', 'specmill-never-installed.exe')).rejects.toMatchObject({ code: 6, stderr: expect.stringContaining('TEST_LAUNCH_FAILED') });
    await expect(cli('test', 'run', '--', 'node', '-e', 'process.exit(0)')).rejects.toMatchObject({ code: 5, stderr: expect.stringContaining('TEST_REPORT_MISSING') });
    await expect(cli('test', 'run', '--', 'node', '-e', "require('node:fs').writeFileSync(process.env.SPECMILL_REPORT, '{}')"))
      .rejects.toMatchObject({ code: 5, stderr: expect.stringContaining('INVALID_TEST_REPORT') });
    await expect(cli('test', 'run', '--timeout-ms', '1000', '--', 'node', '-e', runnerScript() + 'setInterval(() => {}, 60000)'))
      .rejects.toMatchObject({ code: 5, stderr: expect.stringContaining('TEST_TIMEOUT') });
    expect((await read('executions')).executions).toEqual([]);
    expect((await read('evidence')).evidence).toEqual([]);
  }, 90000);

  it('[impact.review] keeps inferred source links separate and compares Vitest fields from the same report', async () => {
    const { app, dataDir, repoDir, workspaceId, changeId, ownerHeaders, git } =
      await setup(undefined, ['[test:quote] [assert:start] 保留角色和起止位置']);
    const file = join(repoDir, 'reader.test.ts');
    const testTitle = '[quote] result';
    await writeFile(file, [
      "import { read } from './reader';", "it('[quote] result', () => {", '  const hit = read();',
      '  expect(hit.start).toBe(1);', '});',
      // The report selects the top-level case, even though a different suite uses the same title.
      "describe('other', () => { it('[quote] result', () => {}); });", '',
    ].join('\n'));
    git(['add', '.']);
    git(['commit', '-qm', 'test']);
    const base = git(['rev-parse', 'HEAD']).trim();
    await writeFile(join(repoDir, 'reader.ts'), 'export function read() { return { start: 1, end: 3, role: "a" }; }\n');
    git(['add', '.']);
    git(['commit', '-qm', 'reader']);
    const commit = git(['rev-parse', 'HEAD']).trim();
    const grant = join(dataDir, 'grant');
    const report = join(dataDir, 'report.json');
    const map = join(dataDir, 'map.json');
    const payload = { success: true, numTotalTests: 1, numFailedTestSuites: 0, numFailedTests: 0,
      testResults: [{ name: file, status: 'passed', assertionResults: [
        { title: testTitle, status: 'passed', failureMessages: [], ancestorTitles: [] }] }] };
    await writeFile(report, JSON.stringify(payload));
    await writeFile(map, JSON.stringify([{ key: 'quote', test: readTestReport(payload).cases[0].id }]));
    await writeFile(join(dataDir, 'cli-token'), await encodeSecret(testAgentToken));
    const modules = createRequire(import.meta.url);
    const cli = async (...args: string[]) => JSON.parse((await runFile(process.execPath, [
      '--import', pathToFileURL(modules.resolve('tsx')).href, resolve('src/cli/main.ts'), ...args,
      '--workspace', workspaceId, '--change', changeId, '--data-dir', dataDir, '--server', 'http://127.0.0.1:43226', '--json'],
    { cwd: repoDir, timeout: 20000 })).stdout);
    const args = ['evidence', 'impact', '--base', base, '--typescript', modules.resolve('typescript'),
      '--report', report, '--claimed-clean', 'true', '--claimed-commit', commit];
    await expect(cli(...args, '--exit-status', '0')).rejects.toMatchObject({ code: 2, stderr: expect.stringContaining('--test-source') });
    const local = await cli(...args, '--test-source', 'reader.test.ts', '--exit-status', '1');
    expect(local.fields.map((item: {status: string}) => item.status)).toEqual(['unchecked', 'unchecked', 'unchecked']);
    expect(local.suggestions).toBeUndefined();
    await cli('session', 'start', '--grant-file', grant, '--version', '1', '--binding-version', '1', '--tool', 'review', '--request-id', 'start');
    const preview = await cli(...args, '--exit-status', '0', '--test-map', map, '--grant-file', grant);
    expect(preview).toMatchObject({ unmapped: ['reader.ts'], affected: [], rerunKeys: [], candidateKeys: ['quote'],
      suggestions: [{ key: 'quote', path: 'reader.ts', testPath: 'reader.test.ts', symbol: 'read', line: 3 }],
      suggested: [{ index: 1, keys: ['quote'] }],
      fields: [{ field: 'start', declared: true, status: 'covered' }, { field: 'role', declared: false, status: 'missing' },
        { field: 'end', declared: false, status: 'missing' }] });
    expect(preview.mutationPlan).toBeUndefined();
    const ref = '/api/v1/changes/' + changeId;
    const saved = (await app.inject({ url: ref + '/impact', headers: ownerHeaders })).json();
    expect(saved.summary.fields).toEqual(preview.fields);
    expect(preview.inferredTestSources).toEqual(['reader.test.ts']);
    expect(saved.impact.inferredTestSources).toBeUndefined();
    expect((await app.inject({ url: ref + '/field-coverage', headers: ownerHeaders })).json()).toEqual({ status: 'absent' });
    expect((await app.inject({ url: ref + '/executions', headers: ownerHeaders })).json().executions).toEqual([]);
    await mkdir(join(repoDir, 'other'));
    await writeFile(join(repoDir, 'other', 'reader.test.ts'), 'throw new Error("wrong file");');
    git(['add', '.']);
    git(['commit', '-qm', 'duplicate basename']);
    const head = git(['rev-parse', 'HEAD']).trim();
    const duplicate = [...args.slice(0, -1), head, '--exit-status', '0', '--test-map', map];
    await expect(cli(...duplicate)).rejects.toMatchObject({ code: 5, stderr: expect.stringContaining('--test-source') });
    const selected = await cli(...duplicate, '--test-source', 'reader.test.ts');
    expect(selected.inferredTestSources).toBeUndefined();
    expect(selected.fields).toEqual(preview.fields);
  }, 45000);

  it.runIf(process.env.SPECMILL_TEST_PYTHON)('reviews changed source and field gaps against one frozen version, without running the tests', async () => {
    const { app, dataDir, repoDir, workspaceId, changeId, ownerHeaders, git, headSha, specSha } =
      await setup(undefined, ['[test:excerpt] [assert:role,start] 核对角色、发生时间与起止位置']);
    const ref = '/api/v1/changes/' + changeId;
    const freeze = await app.inject({ method: 'POST', url: ref + '/baselines', headers: ownerHeaders,
      payload: { requestId: 'freeze', expectedVersion: 1, payload: { workspaceId, expectedBindingVersion: 1,
        path: 'spec.md', expectedSha256: specSha, selection: '# 验收规格', criterionLinks: [null], previousSourceItemId: null } } });
    expect(freeze.statusCode).toBe(201);
    const edited = await app.inject({ method: 'PATCH', url: ref, headers: ownerHeaders, payload: {
      requestId: 'edit', expectedVersion: 2, payload: { title: '新草案', goal: '', scope: '', nonGoals: '', criteria: ['[test:excerpt] [assert:secret] 新要求'] },
    } });
    expect(edited.statusCode).toBe(200);
    await writeFile(join(repoDir, 'source.py'), 'class Reader:\n    def read(self):\n        return {"start": 1, "end": 2, "role": "reader", "occurred_at": 4}\n');
    await writeFile(join(repoDir, 'test_example.py'), [
      'import unittest', 'from source import Reader', 'raise RuntimeError("must never import")',
      'class Sample(unittest.TestCase):', '    def test_read(self):', '        hit = Reader().read()',
      '        self.assertEqual(hit["start"], 1)', '        self.assertTrue(hit["end"])', '',
    ].join('\n'));
    git(['add', '.']);
    git(['commit', '-qm', 'reader']);
    const commit = git(['rev-parse', 'HEAD']).trim();
    const grant = join(dataDir, 'grant');
    const report = join(dataDir, 'report.xml');
    const map = join(dataDir, 'map.json');
    const plan = join(dataDir, 'plan.json');
    await writeFile(join(dataDir, 'cli-token'), await encodeSecret(testAgentToken));
    await writeFile(map, JSON.stringify([{ key: 'excerpt', test: 'test_example.Sample.test_read' }]));
    await writeFile(report, '<testsuite tests="1" failures="0" errors="0" skipped="0"><testcase classname="test_example.Sample" name="test_read"/></testsuite>');
    const cli = async (...args: string[]) => JSON.parse((await runFile(process.execPath, [
      '--import', pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href, resolve('src/cli/main.ts'), ...args,
      '--workspace', workspaceId, '--change', changeId, '--data-dir', dataDir, '--server', 'http://127.0.0.1:43226', '--json'],
    { cwd: repoDir, timeout: 20000 })).stdout);
    const session = await cli('session', 'start', '--grant-file', grant, '--version', '3', '--binding-version', '1', '--tool', 'review', '--request-id', 'start');
    const args = ['evidence', 'impact', '--base', headSha, '--python', process.env.SPECMILL_TEST_PYTHON!, '--test-map', map,
      '--report', report, '--exit-status', '0', '--claimed-clean', 'true', '--claimed-commit'];
    const read = async () => (await app.inject({ url: ref + '/impact', headers: ownerHeaders })).json();
    await expect(cli(...args, headSha, '--mutation-plan', plan)).rejects.toMatchObject({ code: 5 });
    await expect(cli(...args, commit, '--mutation-plan', join(repoDir, 'plan.json'))).rejects.toMatchObject({ code: 2 });
    await expect(cli(...args, commit, '--mutation-plan', plan, '--grant-file', join(dataDir, 'absent'))).rejects.toMatchObject({ code: 6 });
    await expect(readFile(plan)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await read()).toEqual({ status: 'absent' });
    const local = await cli(...args, commit, '--mutation-plan', plan, '--grant-file', grant);
    expect(local.inferredTestSources).toEqual(['test_example.py']);
    const explicit = await cli(...args, commit, '--test-source', 'test_example.py');
    expect(explicit.inferredTestSources).toBeUndefined();
    expect(explicit.coverage).toEqual(local.coverage);
    expect(explicit.mutationPlan).toEqual(local.mutationPlan);
    const preview = await read();
    expect(preview.status).toBe('ready');
    expect(preview.summary.fields).toEqual(local.fields);
    expect(local.fields.map((item: { field: string; status: string }) => item.field + '/' + item.status).sort())
      .toEqual(['end/unknown', 'occurred_at/missing', 'role/missing', 'start/covered']);
    expect(local.suggestions).toContainEqual(expect.objectContaining({ key: 'excerpt', path: 'source.py', testPath: 'test_example.py' }));
    expect(local.unmapped).toContain('source.py');
    const draft = JSON.parse(await readFile(plan, 'utf8'));
    expect(draft).toEqual({ format: 'specmill-mutation-plan-v1', commit, plan: preview.impact.mutationPlan.plan });
    expect(draft.plan).toMatchObject([{ key: 'excerpt', target: 'source:Reader.read', path: [] }]);
    expect(draft.plan[0].fields.sort()).toEqual(['end', 'occurred_at', 'role']);
    expect(JSON.stringify(preview)).not.toContain('must never import');
    await expect(cli(...args, commit, '--mutation-plan', plan)).rejects.toMatchObject({ code: 6 });
    const token = JSON.parse(await decodeSecret(await readFile(grant, 'utf8'))).writerToken;
    const { coverage, mutationPlan } = preview.impact;
    const [link] = preview.impact.suggestions;
    expect(link.functionImpact).toEqual({ status: 'hit', side: 'commit', start: 2, end: 3, changed: 2 });
    expect(preview.impact.files).toContainEqual(expect.objectContaining({ path: link.path, status: 'A' }));
    for (const change of [{ coverage: { ...coverage, commit: headSha } }, { coverage: { ...coverage, mappingSha256: 'f'.repeat(64) } },
      { coverage: { ...coverage, tests: [{ ...coverage.tests[0], inventory: { complete: false, fields: [] } }] },
        mutationPlan: { plan: [{ ...draft.plan[0], fields: ['role', 'start', 'occurred_at', 'end'] }], skipped: [] } },
      { coverage: { ...coverage, version: 1 } }, { coverage: undefined }, { coverage: { ...coverage, passed: false } },
      { suggestions: [link, link] }, { suggestions: [{ ...link, key: 'missing' }] }, { suggestions: [{ ...link, testPath: '../bad.py' }] },
      { suggestions: [{ ...link, path: 'unrelated.py' }] }, { files: preview.impact.files.map((file: object) => ({ ...file, keys: ['excerpt'] })) },
      ...[{ ...link.functionImpact, start: 4 }, { ...link.functionImpact, changed: 1 }, { ...link.functionImpact, changed: 4 },
        { ...link.functionImpact, side: 'base' }, { status: 'miss', start: 2, end: 3 }, { status: 'unknown', changed: 2 }]
        .map(functionImpact => ({ suggestions: [{ ...link, functionImpact }] })),
      { files: preview.impact.files.map((file: {path: string}) => file.path === link.path ? { ...file, status: 'M' } : file),
        suggestions: [{ ...link, functionImpact: { status: 'miss', start: 2, end: 3, changed: 2 } }] },
      ...[{ fields: ['start'] }, { path: ['..'] }, { target: 'bad' }, { test: 'other.Sample.test_read' }].map(item =>
        ({ mutationPlan: { ...mutationPlan, plan: [{ ...draft.plan[0], ...item }] } }))]) {
      const reply = await app.inject({ method: 'POST', url: ref + '/impact', headers: { ...agentHeaders, 'x-specmill-writer-token': token },
        payload: { writerSessionId: session.resourceId, generation: session.generation, impact: { ...preview.impact, ...change } } });
      expect([400, 422]).toContain(reply.statusCode);
    }
    expect(await read()).toEqual(preview);
    expect((await app.inject({ url: ref + '/executions', headers: ownerHeaders })).json().executions).toEqual([]);
    expect(git(['status', '--porcelain'])).toBe('');
    git(['commit', '--allow-empty', '-qm', 'move']);
    expect(await read()).toEqual({ status: 'stale' });
  }, 45000);

  it('[impact.diff] publishes impact against frozen criteria and invalidates it on HEAD drift without writing evidence', async () => {
    const { app, dataDir, repoDir, workspaceId, changeId, ownerHeaders, git, headSha, specSha } =
      await setup(undefined, ['[test:excerpt] 摘录可追溯', '检查说明']);
    const ref = '/api/v1/changes/' + changeId;
    const url = ref + '/impact';
    const read = async () => (await app.inject({ url, headers: ownerHeaders })).json();
    const freeze = await app.inject({ method: 'POST', url: ref + '/baselines', headers: ownerHeaders,
      payload: { requestId: 'freeze', expectedVersion: 1, payload: { workspaceId, expectedBindingVersion: 1,
        path: 'spec.md', expectedSha256: specSha, selection: '# 验收规格', criterionLinks: [null, null], previousSourceItemId: null } } });
    expect(freeze.statusCode).toBe(201);
    const edited = await app.inject({ method: 'PATCH', url: ref, headers: ownerHeaders, payload: {
      requestId: 'edit', expectedVersion: 2, payload: { title: '改过的草案', goal: '', scope: '', nonGoals: '', criteria: ['[test:new] 新要求'] },
    } });
    expect(edited.statusCode).toBe(200);
    await writeFile(join(repoDir, 'source.py'), 'value = 1');
    await writeFile(join(repoDir, 'unmapped.py'), 'pass');
    git(['add', '.']);
    git(['commit', '-qm', 'implementation']);
    const commit = git(['rev-parse', 'HEAD']).trim();
    const grant = join(dataDir, 'grant');
    await writeFile(join(dataDir, 'cli-token'), await encodeSecret(testAgentToken));
    const paths = join(dataDir, 'paths.json');
    await writeFile(paths, JSON.stringify([{ key: 'excerpt', paths: ['source.py'] }]));
    const cli = async (...args: string[]) => JSON.parse((await runFile(process.execPath, [
      '--import', pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href, resolve('src/cli/main.ts'), ...args,
      '--workspace', workspaceId, '--change', changeId, '--data-dir', dataDir, '--server', 'http://127.0.0.1:43226', '--json'],
    { cwd: repoDir, timeout: 20000 })).stdout);
    const args = ['evidence', 'impact', '--base', headSha, '--impact-map', paths];
    const local = await cli(...args);
    expect(local).toMatchObject({ commit, baselineId: freeze.json().resourceId, rerunKeys: ['excerpt'], unmapped: ['unmapped.py'],
      affected: [{ index: 1, text: '[test:excerpt] 摘录可追溯', paths: ['source.py'] }] });
    expect(local.mutations).toBeUndefined();
    expect(await read()).toEqual({ status: 'absent' });
    const auth = ['--grant-file', grant];
    const session = await cli('session', 'start', ...auth, '--version', '3', '--binding-version', '1', '--tool', 'check', '--request-id', 'start');
    const key = 'excerpt';
    const test = 'test_excerpt.Quotes.test_bounds';
    const mapping = join(dataDir, 'map.json');
    const mutations = join(dataDir, 'mutations.json');
    await writeFile(mapping, JSON.stringify([{ key, test }]));
    const results = [{ key, test, target: 'source:Doc.read', path: [], field: 'start', hits: 1, status: 'survived', reason: 'passed' }];
    await writeFile(mutations, JSON.stringify({ format: 'specmill-mutations-v1', commit, results }));
    const withResults = [...args, ...auth, '--test-map', mapping, '--mutations', mutations];
    const snapshot = await cli(...withResults);
    expect(snapshot.version).toBe(session.recordVersion);
    const preview = await read();
    expect(preview).toMatchObject({ status: 'ready', impact: { commit, mutations: results }, summary: { affected: local.affected } });
    const post = (headers: Record<string, string>, impact: object) => app.inject({ method: 'POST', url, headers,
      payload: { writerSessionId: session.resourceId, generation: session.generation, impact } });
    expect((await post(ownerHeaders, preview.impact)).statusCode).toBe(403);
    expect((await post(agentHeaders, preview.impact)).statusCode).toBe(403);
    const token = JSON.parse(await decodeSecret(await readFile(grant, 'utf8'))).writerToken;
    const writer = { ...agentHeaders, 'x-specmill-writer-token': token };
    for (const change of [{ mutations: [{ ...results[0], hits: 0 }] }, { baselineId: null },
      { files: [{ ...snapshot.files[0], keys: ['new'] }] }, { files: [{ ...snapshot.files[0], path: '../bad' }] }]) {
      expect((await post(writer, { ...preview.impact, ...change })).statusCode).toBe(422);
    }
    expect(await read()).toEqual(preview);
    await writeFile(join(repoDir, 'spec.md'), '# 另一份说明');
    git(['commit', '-qam', 'spec']);
    expect(await read()).toEqual({ status: 'stale' });
    await expect(cli(...withResults)).rejects.toMatchObject({ code: 5, stderr: expect.stringContaining('INVALID_MUTATIONS') });
    const changed = await cli(...args, ...auth);
    expect(changed.affected.map((row: { index: number }) => row.index)).toEqual([1, 2]);
    expect((await read()).impact.mutations).toBeUndefined();
    expect((await app.inject({ url: ref, headers: ownerHeaders })).json().version).toBe(session.recordVersion);
    expect((await app.inject({ url: ref + '/executions', headers: ownerHeaders })).json().executions).toEqual([]);
  }, 30000);

  it('[assertions.review] checks only the mapped test at the claimed commit and keeps advice separate from decisions', async () => {
    const criteria = ['[test:excerpt] [assert:role,occurred_at] 摘录可追溯', '[test:excerpt] [assert:role,start,end] 发言人及引文范围'];
    const { app, workspaceId, changeId, ownerHeaders, specSha, repoDir, git, dataDir } = await setup(undefined, criteria);
    const source = join(repoDir, 'excerpt.test.ts');
    await writeFile(source, "it('[excerpt] excerpt', () => {\n  expect(hit.role).toBe('private-test-value');\n  expect(hit.start).toBe(hit.start);\n  expect(hit.end).not.toBeNull();\n});\nit('another', () => expect(hit.occurred_at).toBe(2));\n");
    git(['add', 'excerpt.test.ts']);
    git(['commit', '-qm', 'test source']);
    const commit = git(['rev-parse', 'HEAD']).trim();
    const post = async (name: string, payload: object) => {
      const response = await app.inject({ method: 'POST', url: '/api/v1/changes/' + changeId + '/' + name, headers: ownerHeaders, payload });
      expect(response.statusCode, response.body).toBeLessThan(300);
      return response.json();
    };
    const baseline = await post('baselines', { requestId: 'freeze', expectedVersion: 1, payload: { workspaceId,
      expectedBindingVersion: 1, path: 'spec.md', expectedSha256: specSha, selection: '# 验收规格', criterionLinks: [null, null], previousSourceItemId: null } });
    const file = join(dataDir, 'cases.json');
    const grant = join(dataDir, 'writer');
    await writeFile(join(dataDir, 'cli-token'), await encodeSecret(testAgentToken));
    await writeFile(file, JSON.stringify({ success: true, numTotalTests: 1, numFailedTestSuites: 0, numFailedTests: 0,
      testResults: [{ name: source, status: 'passed', assertionResults: [
        { title: '[excerpt] excerpt', status: 'passed', failureMessages: [], ancestorTitles: [] }] }] }));
    const modules = createRequire(import.meta.url);
    const cli = async (...args: string[]) => JSON.parse((await runFile(process.execPath, ['--import', pathToFileURL(modules.resolve('tsx')).href,
      resolve('src/cli/main.ts'), ...args, '--change', changeId, '--data-dir', dataDir, '--server', 'http://127.0.0.1:43226', '--json'],
    { cwd: repoDir, timeout: 20000 })).stdout);
    const common = ['--workspace', workspaceId, '--grant-file', grant];
    const started = await cli('session', 'start', ...common, '--version', '2', '--binding-version', '1', '--tool', 'SDD', '--request-id', 'start');
    const target = await cli('target', 'add', ...common, '--commit', commit, '--request-id', 'target');
    await cli('proposal', 'submit', '--grant-file', grant, '--version', String(started.recordVersion), '--reason', '人工复核', '--target', target.resourceId, '--request-id', 'propose');
    await post('acceptance-targets/' + target.resourceId + '/confirm', { requestId: 'confirm', expectedBindingVersion: 1 });
    const check = (id: string, ...options: string[]) => cli('evidence', 'check', ...common, '--baseline', baseline.resourceId, '--report', file,
      '--request-id', id, '--claimed-commit', commit, '--claimed-clean', 'true', '--exit-status', '0', ...options);
    // A working copy edit after the run must not be mistaken for a check in the tested commit.
    await writeFile(source, "it('[excerpt] excerpt', () => expect(hit.occurred_at).toBe(2))");
    const args = ['--test-source', 'excerpt.test.ts', '--typescript', modules.resolve('typescript')];
    const result = await check('scan', ...args);
    expect(result.summary).toMatchObject({ currentPasses: 2, gapCount: 2, canComplete: false, assertions: [
      { index: 1, key: 'excerpt', field: 'role', status: 'direct', file: 'excerpt.test.ts', line: 2 },
      { index: 1, field: 'occurred_at', status: 'missing' }, { index: 2, field: 'role', status: 'direct' },
      { index: 2, field: 'start', status: 'unknown', issue: 'self_comparison', line: 3, suggestion: { expectedSource: expect.stringContaining('起点') } },
      { index: 2, field: 'end', status: 'unknown', issue: 'presence_only', line: 4, suggestion: { expectedSource: expect.stringContaining('终点') } },
    ] });
    expect(result.summary.assertions[0].suggestion).toBeUndefined();
    expect(result.summary.assertions[1].suggestion).toMatchObject({
      expectedSource: expect.stringContaining('固定时间'), example: 'expect(actual.occurred_at).toEqual(expected_occurred_at)',
    });
    expect(JSON.stringify(result)).not.toContain('private-test-value');
    expect(JSON.stringify(result)).not.toContain(repoDir.replaceAll('\\', '\\\\'));
    expect((await check('scan', ...args)).resourceId).toBe(result.resourceId);
    await expect(check('bad', ...args, '--test-source', '../excerpt.test.ts')).rejects.toMatchObject({ stderr: expect.stringContaining('INVALID_TEST_SOURCE') });
    const recorded = result.collection.outcomes[0].tests[0];
    expect(JSON.stringify(recorded)).not.toContain('expectedSource');
    const contradictory = structuredClone(recorded);
    contradictory.assertions.checks.find((c: { field: string }) => c.field === 'start').status = 'direct';
    const rejected = await app.inject({ method: 'POST', url: '/api/v1/changes/' + changeId + '/executions', headers: ownerHeaders,
      payload: { requestId: 'inconsistent-check', workspaceId, payload: { method: 'Vitest', result: 'passed', exitStatus: '0',
        claimedCommit: commit, claimedClean: true, report: { framework: 'vitest', sha256: result.collection.sha256,
          baselineId: baseline.resourceId, tests: [contradictory] } } } });
    expect(rejected.statusCode).toBe(422);
    const mismatched = await app.inject({ method: 'POST', url: '/api/v1/changes/' + changeId + '/executions', headers: ownerHeaders,
      payload: { requestId: 'different-spec', workspaceId, payload: { method: 'Vitest', result: 'passed', exitStatus: '0',
        claimedCommit: commit, claimedClean: true, report: { framework: 'vitest', sha256: result.collection.sha256,
          baselineId: baseline.resourceId, tests: [{ ...recorded, assertions: { ...recorded.assertions,
            checks: [{ field: 'role', status: 'direct', line: 2 }, { field: 'unexpected', status: 'direct', line: 3 }] } }] } } } });
    expect(mismatched.statusCode).toBe(422);
    expect(mismatched.json().code).toBe('INVALID_TEST_REPORT');
    const review = await cli('review', 'show');
    expect(review.snapshot).toMatchObject({ evidenceCount: 2, decisionCount: 0 });
    expect(review.criteria[0].assertions.map((f: { status: string }) => f.status)).toEqual(['direct', 'missing']);
    expect(review.criteria[0].assertions[1].suggestion).toEqual(result.summary.assertions[1].suggestion);
    expect(review.criteria[1].assertions[1]).toMatchObject({ issue: 'self_comparison', line: 3 });
    expect(review.criteria[1].assertions[2]).toMatchObject({ issue: 'presence_only', line: 4 });
    const unchecked = (await check('no-source')).summary.assertions;
    expect(unchecked.map((f: { status: string }) => f.status)).toEqual(Array(5).fill('unchecked'));
    expect(JSON.stringify(unchecked)).not.toMatch(/issue|suggestion/);
    // Replaying the earlier scan cannot make the newer report look checked or hide the older findings.
    const replay = await check('scan', ...args);
    expect(replay.summary.assertions).toEqual(unchecked);
    const refreshed = await cli('review', 'show');
    const [latest, older] = refreshed.criteria[0].evidence;
    expect(latest.assertions).toEqual(unchecked.slice(0, 2).map(({ key, field, status }: { key: string; field: string; status: string }) => ({ key, field, status })));
    expect(older.executionId).toBe(result.resourceId);
    expect(older.assertions).toEqual(review.criteria[0].assertions);
    expect(refreshed.snapshot).toMatchObject({ evidenceCount: 4, decisionCount: 0 });
  }, 60000);

  it('[mapping.suggest] proposes a separate reusable map against frozen criteria without writing evidence or overwriting files', async () => {
    const criteria = ['[test:profile.limit] 最近 40 条', '[test:sort] 顺序', '[test:profile.limit,sort] 共同核对', '[test:extra] 补充'];
    const { app, workspaceId, changeId, ownerHeaders, headSha, specSha, dataDir } = await setup(undefined, criteria);
    const path = `/api/v1/changes/${changeId}`;
    const file = join(dataDir, 'cases.json');
    const draft = join(dataDir, 'draft.json');
    const grant = join(dataDir, 'writer');
    await writeFile(join(dataDir, 'cli-token'), await encodeSecret(testAgentToken));
    await writeFile(file, JSON.stringify({ success: true, numTotalTests: 3, numFailedTestSuites: 0, numFailedTests: 0,
      testResults: [{ name: 'private/cases.ts', status: 'passed', assertionResults: ['test_profile_limit', '[sort] order', 'unrelated'].map(title =>
        ({ title, status: 'passed', failureMessages: [] })) }] }));
    const cli = async (...args: string[]) => JSON.parse((await runFile(process.execPath, ['--import', 'tsx', resolve('src/cli/main.ts'), ...args,
      '--change', changeId, '--data-dir', dataDir, '--server', 'http://127.0.0.1:43226', '--json'], { timeout: 20000 })).stdout);
    const prefreeze = (...args: string[]) => cli('evidence', 'suggest', '--report', file, '--draft-version', '1', ...args);
    await expect(prefreeze('--baseline', 'other')).rejects.toMatchObject({ code: 2, stderr: expect.stringContaining('INVALID_ARGUMENT') });
    const tentative = await prefreeze('--draft', draft + '.prefreeze');
    expect(tentative).toMatchObject({ draftVersion: 1, added: 1 });
    expect(tentative).not.toHaveProperty('baselineId');
    const frozen = await app.inject({ method: 'POST', url: path + '/baselines', headers: ownerHeaders,
      payload: { requestId: 'map-freeze', expectedVersion: 1, payload: { workspaceId, expectedBindingVersion: 1, path: 'spec.md', expectedSha256: specSha, selection: '# 验收规格', criterionLinks: criteria.map(() => null), previousSourceItemId: null } } });
    expect(frozen.statusCode).toBe(201);
    const baseline = frozen.json().resourceId;
    await expect(prefreeze()).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('VERSION_CONFLICT') });
    const suggest = (id = baseline) => cli('evidence', 'suggest', '--baseline', id, '--report', file, '--draft', draft);
    await expect(suggest('old')).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('BASELINE_CHANGED') });
    const result = await suggest();
    expect(tentative.suggestions).toEqual(result.suggestions);
    expect(result).toMatchObject({ baselineId: baseline, suggestions: [
      { key: 'profile.limit', conditions: [1, 3], status: 'suggested' },
      { key: 'sort', status: 'linked' }, { key: 'extra', status: 'missing' },
    ] });
    expect(JSON.stringify(result)).not.toContain('private/');
    const saved = await readFile(draft, 'utf8');
    expect(JSON.parse(saved)).toEqual([{ key: 'profile.limit', test: expect.stringMatching(/^cases\.ts#test_profile_limit@[a-f0-9]{64}$/) }]);
    const moved = join(dataDir, 'other.json');
    await writeFile(moved, (await readFile(file, 'utf8')).replace('private/', 'moved/'));
    const stale = await cli('evidence', 'suggest', '--report', moved, '--test-map', draft);
    expect(stale.suggestions[0].status).toBe('stale');
    expect(stale.added).toBe(0);
    await expect(suggest()).rejects.toMatchObject({ code: 6, stderr: expect.stringContaining('DRAFT_EXISTS') });
    expect(await readFile(draft, 'utf8')).toBe(saved);
    expect((await cli('review', 'show')).snapshot.evidenceCount).toBe(0);
    await cli('session', 'start', '--workspace', workspaceId, '--grant-file', grant, '--version', '2', '--binding-version', '1', '--tool', 'SDD', '--request-id', 'map-start');
    const receipt = await cli('evidence', 'collect', '--baseline', baseline, '--report', file, '--test-map', draft,
      '--request-id', 'map-collect', '--claimed-commit', headSha, '--claimed-clean', 'true', '--exit-status', '0',
      '--workspace', workspaceId, '--grant-file', grant);
    expect(receipt.collection.outcomes.map((o: { result: string }) => o.result)).toEqual(['passed', 'passed', 'passed', 'missing']);
  }, 60000);

  it.runIf(process.env.SPECMILL_TEST_PYTHON)('collects JUnit XML by exact Python identity and retains the report and mapping digests', async () => {
    const criteria = ['[test:window] 最近 40 条', '[test:empty] 空查询', '[test:missing] 排除来源'];
    const { app, workspaceId, changeId, ownerHeaders, headSha, specSha, dataDir } = await setup(undefined, criteria);
    const path = `/api/v1/changes/${changeId}`;
    const frozen = await app.inject({ method: 'POST', url: path + '/baselines', headers: ownerHeaders,
      payload: { requestId: 'junit-freeze', expectedVersion: 1, payload: { workspaceId, expectedBindingVersion: 1, path: 'spec.md', expectedSha256: specSha, selection: '# 验收规格', criterionLinks: criteria.map(() => null), previousSourceItemId: null } } });
    expect(frozen.statusCode).toBe(201);
    await writeFile(join(dataDir, 'cli-token'), await encodeSecret(testAgentToken));
    const cli = async (...args: string[]) => JSON.parse((await runFile(process.execPath, ['--import', 'tsx', resolve('src/cli/main.ts'), ...args,
      '--change', changeId, '--workspace', workspaceId, '--grant-file', join(dataDir, 'writer'), '--data-dir', dataDir, '--server', 'http://127.0.0.1:43226', '--json'], { timeout: 20000 })).stdout);
    await cli('session', 'start', '--version', '2', '--binding-version', '1', '--tool', 'unittest', '--request-id', 'junit-start');
    const xml = '<testsuites><testsuite tests="3" failures="0" errors="0" skipped="1">' +
      '<testcase classname="private.Profile" name="test_recent" file="private/test_profile.py"/>' +
      '<testcase classname="private.Other" name="test_recent"/>' +
      '<testcase name="[empty] case"><skipped message="private"/></testcase><system-out>private</system-out></testsuite></testsuites>';
    const mapping = JSON.stringify([{ key: 'window', test: 'private.Profile.test_recent' }, { key: 'missing', test: 'private.Profile.test_exclude' }]);
    const reportFile = join(dataDir, 'result.xml');
    const mappingFile = join(dataDir, 'mapping.json');
    await writeFile(reportFile, xml);
    await writeFile(mappingFile, mapping);
    const collect = (id: string) => cli('evidence', 'collect', '--request-id', id, '--baseline', frozen.json().resourceId,
      '--report', reportFile, '--python', process.env.SPECMILL_TEST_PYTHON!, '--test-map', mappingFile,
      '--claimed-commit', headSha, '--claimed-clean', 'true', '--exit-status', '0');
    const receipt = await collect('junit-1');
    expect(receipt.collection).toMatchObject({ framework: 'junit', sha256: createHash('sha256').update(xml).digest('hex'),
      mappingSha256: createHash('sha256').update(mapping).digest('hex'),
      outcomes: [{ result: 'passed', tests: [{ key: 'window', file: 'test_profile.py' }] }, { result: 'skipped' }, { result: 'missing' }] });
    expect(await collect('junit-1')).toEqual(receipt);
    await writeFile(mappingFile, mapping.replace('private.Profile.test_recent', 'private.Other.test_recent'));
    await expect(collect('junit-1')).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('REQUEST_ID_CONFLICT') });
    await writeFile(reportFile, xml.replace('name="test_recent"/>', 'name="test_recent"><error>private</error></testcase>').replace('errors="0"', 'errors="1"'));
    const failed = await collect('junit-2');
    expect(failed.collection.outcomes[0].result).toBe('failed');
    const review = (await app.inject({ url: path + '/review', headers: ownerHeaders })).json();
    expect(review.criteria[0].evidence).toMatchObject([{ formal: true, notes: expect.stringContaining(receipt.collection.mappingSha256) }]);
    expect(review.criteria[0].blockingFailures).toHaveLength(1);
    expect(review.criteria[1].evidence).toEqual([]);
    expect(review.snapshot.decisionCount).toBe(0);
    expect(JSON.stringify([receipt, failed, review])).not.toContain('private');
    await writeFile(reportFile, xml.replace('tests="3"', 'tests="11"'));
    const inconsistent = await collect('junit-counts');
    expect(inconsistent.collection.outcomes[0].result).toBe('inconclusive');
    expect(inconsistent.collection.warning).toContain('套件计数或状态');
    const runs = (await app.inject({ url: path + '/executions', headers: ownerHeaders })).json().executions;
    expect(runs.at(-1).notes).toContain('套件计数或状态');
  }, 60000);

  it('[evidence.check] collects only explicitly linked tests and rechecks saved gaps without repeating the execution', async () => {
    const criteria = ['[test:sort] 排序', '[test:trim] 清理', '[test:a,b] 两项都要通过', '人工复核'];
    const { app, workspaceId, changeId, ownerHeaders, headSha, specSha, dataDir } = await setup(undefined, criteria);
    const path = `/api/v1/changes/${changeId}`;
    const read = async (name: string) => (await app.inject({ url: path + '/' + name, headers: ownerHeaders })).json();
    const frozen = await app.inject({ method: 'POST', url: path + '/baselines', headers: ownerHeaders,
      payload: { requestId: 'collect-freeze', expectedVersion: 1, payload: { workspaceId, expectedBindingVersion: 1, path: 'spec.md', expectedSha256: specSha, selection: '# 验收规格', criterionLinks: criteria.map(() => null), previousSourceItemId: null } } });
    expect(frozen.statusCode).toBe(201);
    const baselineId = frozen.json().resourceId;
    await writeFile(join(dataDir, 'cli-token'), await encodeSecret(testAgentToken));
    const grant = join(dataDir, 'grant');
    const file = join(dataDir, 'vitest.json');
    const cli = async (...args: string[]) => JSON.parse((await runFile(process.execPath, ['--import', 'tsx', resolve('src/cli/main.ts'), ...args,
      '--change', changeId, '--workspace', workspaceId, '--grant-file', grant, '--data-dir', dataDir, '--server', 'http://127.0.0.1:43226', '--json'], { timeout: 20000 })).stdout);
    await cli('session', 'start', '--version', '2', '--binding-version', '1', '--tool', 'SDD', '--request-id', 'collect-start');
    const collect = (request: string, clean = true, exit = 0, baseline = baselineId) => cli('evidence', 'collect', '--baseline', baseline, '--report', file,
      '--request-id', request, '--claimed-commit', headSha, '--claimed-clean', String(clean), '--exit-status', String(exit));
    const check = (request: string, clean = true) => cli('evidence', 'check', '--baseline', baselineId, '--report', file,
      '--request-id', request, '--claimed-commit', headSha, '--claimed-clean', String(clean), '--exit-status', '0');
    const report = async (tests: [string, string][]) => {
      const failures = tests.filter(([, status]) => status === 'failed').length;
      const json = JSON.stringify({ success: !failures, numTotalTests: tests.length, numFailedTestSuites: failures ? 1 : 0, numFailedTests: failures,
        testResults: [{ name: '/private/review.test.ts', status: failures ? 'failed' : 'passed',
          assertionResults: tests.map(([title, status]) => ({ title, status, failureMessages: status === 'failed' ? ['private output'] : [] })) }] });
      await writeFile(file, json);
      return createHash('sha256').update(json).digest('hex');
    };
    const sha = await report([['[trim] skip', 'pending'], ['[a] partial', 'passed'], ['[sort] order', 'passed'], ['unrelated [b]', 'passed']]);
    const receipt = await collect('collect-1');
    expect(receipt.collection).toMatchObject({ sha256: sha, framework: 'vitest', baselineId,
      outcomes: [{ index: 1, result: 'passed' }, { index: 2, result: 'skipped' }, { index: 3, result: 'missing' }] });
    expect(await collect('collect-1')).toEqual(receipt);
    const first = await check('collect-1');
    expect(first.resourceId).toBe(receipt.resourceId);
    expect(first.summary).toMatchObject({
      counts: { passed: 1, skipped: 1, missing: 1 }, baselineMatches: true, targetStatus: 'missing',
      currentPasses: 0, gapCount: 4, canComplete: false,
    });
    expect(first.summary.gaps.every((gap: { reason: string }) => gap.reason === 'target_required')).toBe(true);
    const after = await read('review');
    expect(after.snapshot).toMatchObject({ evidenceCount: 1, decisionCount: 0, dispositionCount: 0 });
    expect(after.criteria[0].evidence[0]).toMatchObject({ actualCommit: headSha, formal: true, notes: expect.stringContaining('[sort]') });
    const fabricated = await app.inject({ method: 'POST', url: path + '/evidence', headers: ownerHeaders, payload: {
      requestId: 'collect-skip-as-pass', payload: { executionId: receipt.resourceId, criterion: { kind: 'baseline', baselineId, criterionId: after.criteria[1].criterionId },
        criterionIndex: 2, result: 'passed', actualCommit: headSha },
    } });
    expect(fabricated.statusCode).toBe(422);
    expect(fabricated.json().code).toBe('TEST_REPORT_REQUIRED');
    const runs = (await read('executions')).executions;
    expect(runs).toMatchObject([{ notes: expect.stringContaining(sha) }]);
    expect(runs[0].notes).toContain('跳过 [trim]');
    expect(runs[0].notes).toContain('缺测 [b]');
    expect(runs[0].notes).not.toContain('缺测 [a]');
    await expect(collect('wrong-baseline', true, 0, 'old')).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('BASELINE_CHANGED') });
    await report([['[trim] check', 'failed'], ['[sort] check', 'passed']]);
    await expect(collect('collect-1', true, 1)).rejects.toMatchObject({ code: 3, stderr: expect.stringContaining('REQUEST_ID_CONFLICT') });
    await collect('collect-2', true, 1);
    await report([['[trim] check', 'passed']]);
    await collect('dirty', false);
    expect((await check('dirty', false)).summary).toMatchObject({ claimedClean: false, currentPasses: 0 });
    await collect('nonzero', true, 1);
    await collect('retest');
    const rechecked = await check('retest');
    expect(rechecked.summary).toMatchObject({ counts: { passed: 1, missing: 2 }, blockingFailures: 1, canComplete: false });
    const latest = await read('review');
    expect(latest.criteria[1].blockingFailures).toHaveLength(1);
    expect(latest.criteria[1].evidence.filter((row: { formal: boolean }) => row.formal)).toHaveLength(1);
    expect(latest.criteria[1].decision).toBeNull();
    expect(latest.criteria[0].evidence).toHaveLength(1);
    expect(latest.criteria[2].evidence).toHaveLength(0);
    expect(latest.criteria[3].evidence).toHaveLength(0);
    expect(JSON.stringify(await read('executions'))).not.toContain('private');
    await report([['[trim] one', 'passed'], ['[trim] two', 'passed']]);
    await expect(collect('duplicate')).rejects.toMatchObject({ code: 5 });
    await report([['[sort.extra] order', 'passed']]);
    await expect(collect('unlinked')).rejects.toMatchObject({ code: 5 });
    expect((await read('executions')).executions).toHaveLength(5);
  }, 90000);

  it('atomically refuses an oversized collection without saving a run, evidence or receipt', async () => {
    const keys = Array.from({ length: 10 }, (_, i) => 'test' + i);
    const criteria = Array.from({ length: 8 }, (_, i) => `[test:${keys.join(',')}] 条件 ${i}`);
    const { app, workspaceId, changeId, ownerHeaders, headSha, specSha } = await setup(20000, criteria);
    const path = `/api/v1/changes/${changeId}`;
    const frozen = await app.inject({ method: 'POST', url: path + '/baselines', headers: ownerHeaders,
      payload: { requestId: 'capacity-freeze', expectedVersion: 1, payload: { workspaceId, expectedBindingVersion: 1, path: 'spec.md', expectedSha256: specSha, selection: '# 验收规格', criterionLinks: criteria.map(() => null), previousSourceItemId: null } } });
    expect(frozen.statusCode).toBe(201);
    const collect = (filename: string) => app.inject({ method: 'POST', url: path + '/executions', headers: ownerHeaders, payload: {
      requestId: 'capacity-collect', workspaceId, payload: { method: 'vitest JSON', result: 'passed', exitStatus: '0', claimedClean: true, claimedCommit: headSha,
        report: { framework: 'vitest', baselineId: frozen.json().resourceId, sha256: 'a'.repeat(64), tests: keys.map(key => ({ key, file: filename, result: 'passed' })) } },
    } });
    const rejected = await collect('b'.repeat(200));
    expect(rejected.statusCode).toBe(413);
    expect(rejected.json().code).toBe('PROJECT_CAPACITY_EXCEEDED');
    const read = async (name: string) => (await app.inject({ url: path + '/' + name, headers: ownerHeaders })).json();
    expect((await read('executions')).executions).toHaveLength(0);
    expect((await read('evidence')).evidence).toHaveLength(0);
    expect((await collect('b.ts')).statusCode).toBe(201);
    expect((await read('evidence')).evidence).toHaveLength(8);
  }, 15000);

  it('rejects old tool writes after takeover, including a request already in flight', async () => {
    const { app, workspaceId, changeId, ownerHeaders, headSha, specContent } = await setup();
    const session = await startSession(app, changeId, workspaceId, 'guard-session', 1);
    const baseline = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/baselines`, headers: ownerHeaders, payload: { requestId: 'guard-baseline', expectedVersion: 2, payload: { workspaceId, expectedBindingVersion: 1, path: 'spec.md', expectedSha256: createHash('sha256').update(specContent).digest('hex'), selection: '# 验收规格', criterionLinks: [null, null], previousSourceItemId: null } } });
    expect(baseline.statusCode).toBe(201);
    const criterion = (await app.inject({ url: `/api/v1/changes/${changeId}/baselines/${baseline.json().resourceId}`, headers: ownerHeaders })).json().criteria[0].id as string;
    const grant = { writerSessionId: session.resourceId, generation: session.generation };
    const authorized = { ...agentHeaders, 'x-specmill-writer-token': 'a'.repeat(64) };
    const send = (path: string, body: object, requestHeaders = authorized) => app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/${path}`, headers: requestHeaders, payload: body }).then(response => response);
    const runBody = { requestId: 'guard-run', ...grant, workspaceId, payload: { method: 'test', result: 'passed', claimedCommit: headSha, claimedClean: true } };
    const missing = await send('executions', { ...runBody, writerSessionId: undefined, generation: undefined });
    expect(missing.statusCode).toBe(409);
    const wrongToken = await send('executions', runBody, { ...authorized, 'x-specmill-writer-token': 'b'.repeat(64) });
    expect(wrongToken.statusCode).toBe(403);
    const run = await send('executions', runBody);
    expect(run.statusCode).toBe(201);
    const evidenceBody = { requestId: 'guard-evidence', ...grant, payload: { executionId: run.json().resourceId, criterion: { kind: 'baseline', baselineId: baseline.json().resourceId, criterionId: criterion }, criterionIndex: 1, result: 'passed', actualCommit: headSha } };
    expect((await send('evidence', evidenceBody)).statusCode).toBe(201);
    const targetBody = { requestId: 'guard-target', ...grant, payload: { commit: headSha, workspaceId } };
    const target = await send('acceptance-targets', targetBody);
    expect(target.statusCode).toBe(201);
    let release = () => {}; let report = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { report = resolve; });
    const real = workspaceGit.containsCommits;
    const spy = vi.spyOn(workspaceGit, 'containsCommits').mockImplementation(async (...args) => { report(); await gate; return real(...args); });
    try {
      const delayed = send('executions', { ...runBody, requestId: 'guard-delayed' });
      await started;
      const takeover = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/writer-sessions/takeover`, headers: ownerHeaders, payload: { requestId: 'guard-takeover', expectedVersion: 3, payload: { writerSessionId: session.resourceId, expectedGeneration: session.generation, expectedCheckpointId: null, toolLabel: '用户接管' } } });
      expect(takeover.statusCode).toBe(201);
      release();
      expect((await delayed).json().code).toBe('SESSION_EXPIRED');
    } finally { release(); spy.mockRestore(); }
    for (const [path, body] of [
      ['executions', { ...runBody, requestId: 'guard-stale-run' }],
      ['evidence', { ...evidenceBody, requestId: 'guard-stale-evidence' }],
      ['acceptance-targets', { ...targetBody, requestId: 'guard-stale-target' }],
      ['acceptance-proposals', { requestId: 'guard-stale-proposal', ...grant, expectedVersion: 4, payload: { reason: '审阅', targetId: target.json().resourceId } }],
    ] as const) {
      const response = await send(path, body);
      expect(response.statusCode).toBe(409); expect(response.json().code).toBe('SESSION_EXPIRED');
    }
    expect((await send('executions', runBody)).json().code).toBe('SESSION_EXPIRED');
    expect((await app.inject({ url: '/api/v1/receipts/guard-run', headers: agentHeaders })).json().resourceId).toBe(run.json().resourceId);
    expect((await app.inject({ url: `/api/v1/changes/${changeId}/executions`, headers: ownerHeaders })).json().executions).toHaveLength(1);
  }, 30000);
  it('treats an invalid stored fingerprint as a conflict', () => {
    expect(sameFingerprint('{invalid', ['target', 'change', { commit: 'a' }])).toBe(false);
  });
  it('commits a single target for concurrent semantically identical requests', async () => {
    const { app, changeId, workspaceId, ownerHeaders, headSha } = await setup();
    let releaseChecks = () => {};
    let bothStarted = () => {};
    const gate = new Promise<void>(resolve => { releaseChecks = resolve; });
    const started = new Promise<void>(resolve => { bothStarted = resolve; });
    const realContains = workspaceGit.containsCommits;
    let checks = 0;
    const spy = vi.spyOn(workspaceGit, 'containsCommits').mockImplementation(async (...args) => {
      checks++;
      if (checks === 2) bothStarted();
      await gate;
      return realContains(...args);
    });
    try {
      const url = `/api/v1/changes/${changeId}/acceptance-targets`;
      const first = app.inject({ method: 'POST', url, headers: ownerHeaders, payload: { requestId: 'concurrent-target', payload: { commit: headSha, workspaceId, notes: '同一目标' } } }).then(response => response);
      const second = app.inject({ method: 'POST', url, headers: ownerHeaders, payload: { requestId: 'concurrent-target', payload: { notes: '同一目标', workspaceId, commit: headSha } } }).then(response => response);
      await started;
      releaseChecks();
      const [a, b] = await Promise.all([first, second]);
      expect(a.statusCode).toBe(201);
      expect(b.statusCode).toBe(201);
      expect(a.json()).toEqual(b.json());
      const rows = (await app.inject({ url, headers: ownerHeaders })).json().targets;
      expect(rows).toHaveLength(1);
      expect(rows[0].id).toBe(a.json().resourceId);
    } finally { releaseChecks(); spy.mockRestore(); }
  }, 30000);
  it('requires the displayed binding version when confirming a target', async () => {
    const { app, projectId, changeId, workspaceId, ownerHeaders, repoDir, headSha, specContent } = await setup();
    const baseline = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/baselines`, headers: ownerHeaders, payload: { requestId: 'binding-baseline', expectedVersion: 1, payload: { workspaceId, expectedBindingVersion: 1, path: 'spec.md', expectedSha256: createHash('sha256').update(specContent).digest('hex'), selection: '# 验收规格', criterionLinks: [null, null], previousSourceItemId: null } } });
    expect(baseline.statusCode).toBe(201);
    const target = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: ownerHeaders, payload: { requestId: 'binding-target', payload: { commit: headSha, workspaceId } } });
    expect(target.statusCode).toBe(201);
    const proposal = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-proposals`, headers: ownerHeaders, payload: { requestId: 'binding-proposal', expectedVersion: 2, payload: { reason: '审阅', targetId: target.json().resourceId } } });
    expect(proposal.statusCode).toBe(201);
    const list = () => app.inject({ url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: ownerHeaders });
    expect((await list()).json().targets[0].workspaceVersion).toBe(1);
    const rebind = await app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}/workspaces`, headers: ownerHeaders, payload: { requestId: 'binding-rebind', expectedVersion: 1, payload: { workspaceId, path: repoDir } } });
    expect(rebind.statusCode).toBe(200);
    const confirm = (requestId: string, expectedBindingVersion: number) => app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets/${target.json().resourceId}/confirm`, headers: ownerHeaders, payload: { requestId, expectedBindingVersion } });
    const stale = await confirm('binding-stale', 1);
    expect(stale.statusCode).toBe(409);
    expect(stale.json().code).toBe('WORKSPACE_CHANGED');
    const refreshed = (await list()).json().targets[0];
    expect(refreshed.workspaceVersion).toBe(2);
    expect(refreshed.status).toBe('proposed');
    const accepted = await confirm('binding-current', 2);
    expect(accepted.statusCode).toBe(200);
    expect((await confirm('binding-current', 2)).json()).toEqual(accepted.json());
    expect((await confirm('binding-current', 1)).json().code).toBe('REQUEST_ID_CONFLICT');
  }, 30000);
  it('records the authenticated owner even when an Authorization header is present', async () => {
    const { app, changeId, workspaceId, ownerHeaders, headSha, specContent } = await setup();
    const ownerWithHeader = { ...ownerHeaders, authorization: 'Bearer not-the-agent-token' };
    const ownerRun = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/executions`, headers: ownerWithHeader, payload: { requestId: 'actor-owner-run', workspaceId, payload: { method: '用户检查', result: 'passed', claimedCommit: headSha, claimedClean: true } } });
    expect(ownerRun.statusCode).toBe(201);
    const session = await startSession(app, changeId, workspaceId, 'actor-session', 1);
    const agentRun = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/executions`, headers: { ...agentHeaders, 'x-specmill-writer-token': 'a'.repeat(64) }, payload: { requestId: 'actor-agent-run', writerSessionId: session.resourceId, generation: session.generation, workspaceId, payload: { method: '工具检查', result: 'passed', claimedCommit: headSha, claimedClean: true } } });
    expect(agentRun.statusCode).toBe(201);
    const runs = (await app.inject({ url: `/api/v1/changes/${changeId}/executions`, headers: ownerHeaders })).json().executions as { id: string; actor: string }[];
    expect(runs.find(item => item.id === ownerRun.json().resourceId)?.actor).toBe('user');
    expect(runs.find(item => item.id === agentRun.json().resourceId)?.actor).toBe('agent');
    const baseline = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/baselines`, headers: ownerHeaders, payload: { requestId: 'actor-baseline', expectedVersion: 2, payload: { workspaceId, expectedBindingVersion: 1, path: 'spec.md', expectedSha256: createHash('sha256').update(specContent).digest('hex'), selection: '# 验收规格', criterionLinks: [null, null], previousSourceItemId: null } } });
    expect(baseline.statusCode).toBe(201);
    const criterion = (await app.inject({ url: `/api/v1/changes/${changeId}/baselines/${baseline.json().resourceId}`, headers: ownerHeaders })).json().criteria[0].id as string;
    const bothCredentials = { ...ownerHeaders, authorization: `Bearer ${testAgentToken}` };
    const evidence = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/evidence`, headers: bothCredentials, payload: { requestId: 'actor-evidence', payload: { executionId: ownerRun.json().resourceId, criterion: { kind: 'baseline', baselineId: baseline.json().resourceId, criterionId: criterion }, criterionIndex: 1, result: 'passed', actualCommit: headSha } } });
    expect(evidence.statusCode).toBe(201);
    const target = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: bothCredentials, payload: { requestId: 'actor-target', payload: { commit: headSha } } });
    expect(target.statusCode).toBe(201);
    const proposal = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-proposals`, headers: bothCredentials, payload: { requestId: 'actor-proposal', expectedVersion: 3, payload: { reason: '用户发起审阅', targetId: target.json().resourceId } } });
    expect(proposal.statusCode).toBe(201);
    for (const [path, key, id] of [['evidence', 'evidence', evidence.json().resourceId], ['acceptance-targets', 'targets', target.json().resourceId], ['acceptance-proposals', 'proposals', proposal.json().resourceId]] as const) {
      const items = (await app.inject({ url: `/api/v1/changes/${changeId}/${path}`, headers: ownerHeaders })).json()[key] as { id: string; actor: string }[];
      expect(items.find(item => item.id === id)?.actor).toBe('user');
    }
  }, 30000);
  it('rejects a delayed target confirmation when another target was confirmed during verification', async () => {
    const { app, changeId, workspaceId, ownerHeaders, headSha, specContent } = await setup();
    const baseline = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/baselines`, headers: ownerHeaders, payload: { requestId: 'target-race-baseline', expectedVersion: 1, payload: { workspaceId, expectedBindingVersion: 1, path: 'spec.md', expectedSha256: createHash('sha256').update(specContent).digest('hex'), selection: '# 验收规格', criterionLinks: [null, null], previousSourceItemId: null } } });
    expect(baseline.statusCode).toBe(201);
    const first = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: ownerHeaders, payload: { requestId: 'target-race-first', payload: { commit: headSha } } });
    const second = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: ownerHeaders, payload: { requestId: 'target-race-second', payload: { commit: headSha } } });
    expect(first.statusCode).toBe(201); expect(second.statusCode).toBe(201);
    const proposal = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-proposals`, headers: ownerHeaders, payload: { requestId: 'target-race-proposal', expectedVersion: 2, payload: { reason: '审阅', targetId: first.json().resourceId } } });
    expect(proposal.statusCode).toBe(201);
    let releaseCheck = () => {};
    let reportStarted = () => {};
    const checkGate = new Promise<void>(resolve => { releaseCheck = resolve; });
    const checkStarted = new Promise<void>(resolve => { reportStarted = resolve; });
    const realContains = workspaceGit.containsCommits;
    let firstCheck = true;
    const check = vi.spyOn(workspaceGit, 'containsCommits').mockImplementation(async (...args) => { if (firstCheck) { firstCheck = false; reportStarted(); await checkGate; } return realContains(...args); });
    try {
      const pending = app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets/${first.json().resourceId}/confirm`, headers: ownerHeaders, payload: { requestId: 'target-race-confirm-first' } }).then(response => response);
      await checkStarted;
      const newer = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets/${second.json().resourceId}/confirm`, headers: ownerHeaders, payload: { requestId: 'target-race-confirm-second' } });
      expect(newer.statusCode).toBe(200);
      releaseCheck();
      const result = await pending;
      expect(result.statusCode).toBe(409);
      expect(result.json().code).toBe('VERSION_CONFLICT');
    } finally { releaseCheck(); check.mockRestore(); }
  }, 30000);
  it('rejects an execution if its workspace is rebound during upload verification', async () => {
    const { app, projectId, workspaceId, changeId, ownerHeaders, git, headSha } = await setup();
    const otherDir = await mkdtemp(join(tmpdir(), 'specmill-execution-worktree-')); dirs.push(otherDir);
    git(['worktree', 'add', '-q', '-b', 'execution-race', otherDir]);
    let releaseCheck = () => {};
    let reportStarted = () => {};
    const checkGate = new Promise<void>(resolve => { releaseCheck = resolve; });
    const checkStarted = new Promise<void>(resolve => { reportStarted = resolve; });
    const realContains = workspaceGit.containsCommits;
    const check = vi.spyOn(workspaceGit, 'containsCommits').mockImplementation(async (...args) => { reportStarted(); await checkGate; return realContains(...args); });
    try {
      const pending = app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/executions`, headers: ownerHeaders,
        payload: { requestId: 'rebind-execution', workspaceId, payload: { method: '验证', result: 'passed', claimedCommit: headSha } } }).then(response => response);
      await checkStarted;
      const rebind = await app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}/workspaces`, headers: ownerHeaders, payload: { requestId: 'rebind-during-execution', expectedVersion: 1, payload: { workspaceId, path: otherDir } } });
      expect(rebind.statusCode).toBe(200);
      releaseCheck();
      const result = await pending;
      expect(result.statusCode).toBe(409);
      expect(result.json().code).toBe('WORKSPACE_CHANGED');
    } finally { releaseCheck(); check.mockRestore(); }
  }, 30000);
  it('rejects a target if its workspace is rebound during repository verification', async () => {
    const { app, projectId, workspaceId, changeId, ownerHeaders, git, headSha } = await setup();
    const otherDir = await mkdtemp(join(tmpdir(), 'specmill-target-worktree-')); dirs.push(otherDir);
    git(['worktree', 'add', '-q', '-b', 'target-race', otherDir]);
    let releaseCheck = () => {};
    let reportStarted = () => {};
    const checkGate = new Promise<void>(resolve => { releaseCheck = resolve; });
    const checkStarted = new Promise<void>(resolve => { reportStarted = resolve; });
    const realContains = workspaceGit.containsCommits;
    const check = vi.spyOn(workspaceGit, 'containsCommits').mockImplementation(async (...args) => { reportStarted(); await checkGate; return realContains(...args); });
    try {
      const pending = app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: ownerHeaders, payload: { requestId: 'rebind-target', payload: { commit: headSha } } }).then(response => response);
      await checkStarted;
      const rebind = await app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}/workspaces`, headers: ownerHeaders, payload: { requestId: 'rebind-during-target', expectedVersion: 1, payload: { workspaceId, path: otherDir } } });
      expect(rebind.statusCode).toBe(200);
      releaseCheck();
      const result = await pending;
      expect(result.statusCode).toBe(409);
      expect(result.json().code).toBe('WORKSPACE_CHANGED');
    } finally { releaseCheck(); check.mockRestore(); }
  }, 30000);
  it('does not confirm a target after the change is canceled while the repository is being checked', async () => {
    const { app, changeId, workspaceId, ownerHeaders, headSha, specContent } = await setup();
    const target = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: ownerHeaders, payload: { requestId: 'race-target', payload: { commit: headSha } } });
    expect(target.statusCode).toBe(201);
    // A baseline is required for entering review.
    const baseline = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/baselines`, headers: ownerHeaders, payload: { requestId: 'race-baseline', expectedVersion: 1, payload: { workspaceId, expectedBindingVersion: 1, path: 'spec.md', expectedSha256: createHash('sha256').update(specContent).digest('hex'), selection: '# 验收规格', criterionLinks: [null, null], previousSourceItemId: null } } });
    expect(baseline.statusCode).toBe(201);
    const proposal = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-proposals`, headers: ownerHeaders, payload: { requestId: 'race-proposal', expectedVersion: 2, payload: { reason: '审阅', targetId: target.json().resourceId } } });
    expect(proposal.statusCode).toBe(201);
    let releaseCheck = () => {};
    let reportStarted = () => {};
    const checkGate = new Promise<void>(resolve => { releaseCheck = resolve; });
    const checkStarted = new Promise<void>(resolve => { reportStarted = resolve; });
    const realContains = workspaceGit.containsCommits;
    const check = vi.spyOn(workspaceGit, 'containsCommits').mockImplementation(async (...args) => { reportStarted(); await checkGate; return realContains(...args); });
    try {
      const pending = app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets/${target.json().resourceId}/confirm`, headers: ownerHeaders, payload: { requestId: 'race-confirm' } }).then(response => response);
      await checkStarted;
      const canceled = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/cancel`, headers: ownerHeaders, payload: { requestId: 'race-cancel', expectedVersion: 3, payload: { reason: '结束变更' } } });
      expect(canceled.statusCode).toBe(200);
      releaseCheck();
      const confirmation = await pending;
      expect(confirmation.statusCode).toBe(409);
      expect(confirmation.json().code).toBe('INVALID_STATE');
    } finally { releaseCheck(); check.mockRestore(); }
  }, 30000);
  it('records runs and evidence with separated claims, gates formality and confirms the target as user only', async () => {
    const { app, repoDir, workspaceId, changeId, ownerHeaders, headSha, specContent } = await setup();
    // 工具先取得写会话并保存一次进度，保持流程真实
    const session = await startSession(app, changeId, workspaceId, 'ev-start', 1);
    // 工具声明测试时干净并指向完整 commit；上传时的本地观察由服务另行记录
    const run = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/executions`, headers: ownerHeaders,
      payload: { requestId: 'ev-run', workspaceId, payload: { method: 'node --test tests/', result: 'passed', exitStatus: 'exit 0', claimedCommit: headSha, claimedClean: true, notes: '全部样本通过' } } });
    expect(run.statusCode).toBe(201);
    const runId = run.json().resourceId as string;
    const replay = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/executions`, headers: ownerHeaders,
      payload: { requestId: 'ev-run', workspaceId, payload: { method: 'node --test tests/', result: 'passed', exitStatus: 'exit 0', claimedCommit: headSha, claimedClean: true, notes: '全部样本通过' } } });
    expect(replay.json().resourceId).toBe(runId);
    const otherWorkspaceReplay = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/executions`, headers: ownerHeaders,
      payload: { requestId: 'ev-run', workspaceId: 'different-workspace', payload: { method: 'node --test tests/', result: 'passed', exitStatus: 'exit 0', claimedCommit: headSha, claimedClean: true, notes: '全部样本通过' } } });
    expect(otherWorkspaceReplay.statusCode).toBe(409);
    expect(otherWorkspaceReplay.json().code).toBe('REQUEST_ID_CONFLICT');
    const reorderedReplay = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/executions`, headers: ownerHeaders,
      payload: { requestId: 'ev-run', workspaceId, payload: { notes: '全部样本通过', claimedClean: true, claimedCommit: headSha, exitStatus: 'exit 0', result: 'passed', method: 'node --test tests/' } } });
    expect(reorderedReplay.statusCode).toBe(201);
    expect(reorderedReplay.json().resourceId).toBe(runId);
    const runRows = (await app.inject({ url: `/api/v1/changes/${changeId}/executions`, headers: ownerHeaders })).json().executions as { id: string; uploadContext: { dirty: boolean; stable: boolean }; claimedClean: boolean | null; commitVerified: boolean | null }[];
    expect(runRows[0].claimedClean).toBe(true);
    expect(runRows[0].commitVerified).toBe(true);
    expect(runRows[0].uploadContext).toEqual(expect.objectContaining({ dirty: false, stable: true }));
    // 冻结基线（含稳定条件 ID），版本推进到 Working
    const frozen = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/baselines`, headers: ownerHeaders,
      payload: { requestId: 'ev-baseline', expectedVersion: 2, payload: { workspaceId, expectedBindingVersion: 1, path: 'spec.md', expectedSha256: createHash('sha256').update(specContent, 'utf8').digest('hex'), selection: '# 验收规格', criterionLinks: [null, null], previousSourceItemId: null } } });
    expect(frozen.statusCode).toBe(201);
    const baselineId = frozen.json().resourceId as string;
    const baseline = (await app.inject({ url: `/api/v1/changes/${changeId}/baselines/${baselineId}`, headers: ownerHeaders })).json() as { criteria: { id: string; text: string }[] };
    expect(baseline.criteria).toHaveLength(2);
    const wrongCriterionIndex = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/evidence`, headers: ownerHeaders,
      payload: { requestId: 'ev-evidence-wrong-index', payload: { executionId: runId, criterion: { kind: 'baseline', baselineId, criterionId: baseline.criteria[0].id }, criterionIndex: 2, result: 'passed', actualCommit: headSha } } });
    expect(wrongCriterionIndex.statusCode).toBe(400);
    expect(wrongCriterionIndex.json().code).toBe('CRITERION_INDEX_MISMATCH');
    // 正式资格：基线条件 + 干净 + commit 核对 + 版本一致
    const formalEvidence = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/evidence`, headers: ownerHeaders,
      payload: { requestId: 'ev-evidence-formal', payload: { executionId: runId, criterion: { kind: 'baseline', baselineId, criterionId: baseline.criteria[0].id }, criterionIndex: 1, result: 'passed', actualCommit: headSha, notes: '条件一由该执行覆盖' } } });
    expect(formalEvidence.statusCode).toBe(201);
    const reorderedEvidence = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/evidence`, headers: ownerHeaders,
      payload: { requestId: 'ev-evidence-formal', payload: { notes: '条件一由该执行覆盖', actualCommit: headSha, result: 'passed', criterionIndex: 1, criterion: { criterionId: baseline.criteria[0].id, baselineId, kind: 'baseline' }, executionId: runId } } });
    expect(reorderedEvidence.statusCode).toBe(201);
    expect(reorderedEvidence.json()).toEqual(formalEvidence.json());
    const changedEvidence = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/evidence`, headers: ownerHeaders,
      payload: { requestId: 'ev-evidence-formal', payload: { notes: '不同说明', actualCommit: headSha, result: 'passed', criterionIndex: 1, criterion: { criterionId: baseline.criteria[0].id, baselineId, kind: 'baseline' }, executionId: runId } } });
    expect(changedEvidence.statusCode).toBe(409);
    // 草案条件仅作参考
    const draftEvidence = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/evidence`, headers: ownerHeaders,
      payload: { requestId: 'ev-evidence-draft', payload: { executionId: runId, criterion: { kind: 'draft', revisionId: (await app.inject({ url: `/api/v1/changes/${changeId}`, headers: ownerHeaders })).json().draft.revisionId }, criterionIndex: 2, result: 'passed', actualCommit: headSha } } });
    expect(draftEvidence.statusCode).toBe(201);
    // 版本不一致 → 不具备正式资格
    const mismatched = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/evidence`, headers: ownerHeaders,
      payload: { requestId: 'ev-evidence-mismatch', payload: { executionId: runId, criterion: { kind: 'baseline', baselineId, criterionId: baseline.criteria[1].id }, criterionIndex: 2, result: 'passed', actualCommit: 'f'.repeat(40) } } });
    expect(mismatched.statusCode).toBe(201);
    const evidenceRows = (await app.inject({ url: `/api/v1/changes/${changeId}/evidence`, headers: ownerHeaders })).json().evidence as { id: string; formal: boolean; criterionText: string | null; criterionIndex: number }[];
    expect(evidenceRows.find(item => item.id === formalEvidence.json().resourceId)!.formal).toBe(true);
    expect(evidenceRows.find(item => item.id === draftEvidence.json().resourceId)!.formal).toBe(false);
    expect(evidenceRows.find(item => item.id === mismatched.json().resourceId)!.formal).toBe(false);
    expect(evidenceRows[0].criterionText).toBe('测试全部通过');
    // 缺字段与越界条件被拒绝；未提交执行不能先被证据引用
    const outOfRange = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/evidence`, headers: ownerHeaders,
      payload: { requestId: 'ev-evidence-range', payload: { executionId: runId, criterion: { kind: 'baseline', baselineId, criterionId: baseline.criteria[0].id }, criterionIndex: 9, result: 'passed' } } });
    expect(outOfRange.statusCode).toBe(400);
    const missingExecution = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/evidence`, headers: ownerHeaders,
      payload: { requestId: 'ev-evidence-missing', payload: { executionId: 'not-an-execution', criterion: { kind: 'baseline', baselineId, criterionId: baseline.criteria[0].id }, criterionIndex: 1, result: 'passed' } } });
    expect(missingExecution.statusCode).toBe(404);
    const badCommitRun = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/executions`, headers: ownerHeaders,
      payload: { requestId: 'ev-run-abbrev', workspaceId, payload: { method: 'node --test', result: 'passed', claimedCommit: 'abc123' } } });
    expect(badCommitRun.statusCode).toBe(400);
    // dirty 执行保存为参考，不具备正式资格
    await writeFile(join(repoDir, 'notes.md'), '验证期间产生的未提交说明\n');
    const dirtyRun = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/executions`, headers: ownerHeaders,
      payload: { requestId: 'ev-run-dirty', workspaceId, payload: { method: 'node --test tests/', result: 'failed', claimedClean: false, notes: 'dirty 状态下复测' } } });
    expect(dirtyRun.statusCode).toBe(201);
    const dirtyEvidence = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/evidence`, headers: ownerHeaders,
      payload: { requestId: 'ev-evidence-dirty', payload: { executionId: dirtyRun.json().resourceId, criterion: { kind: 'baseline', baselineId, criterionId: baseline.criteria[0].id }, criterionIndex: 1, result: 'failed' } } });
    expect(dirtyEvidence.statusCode).toBe(201);
    const dirtyRows = (await app.inject({ url: `/api/v1/changes/${changeId}/evidence`, headers: ownerHeaders })).json().evidence as { id: string; formal: boolean }[];
    expect(dirtyRows.find(item => item.id === dirtyEvidence.json().resourceId)!.formal).toBe(false);
    // 实现目标候选：缩写 commit 拒绝，完整 commit 核对通过
    const abbreviated = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: ownerHeaders,
      payload: { requestId: 'ev-target-abbrev', payload: { commit: headSha.slice(0, 12) } } });
    expect(abbreviated.statusCode).toBe(400);
    const target = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: ownerHeaders,
      payload: { requestId: 'ev-target', payload: { commit: headSha, notes: '本地可核对的完整提交' } } });
    expect(target.statusCode).toBe(201);
    const targetId = target.json().resourceId as string;
    // 引用不存在的证据或目标的建议在提交阶段即被拒
    const badEvidenceRef = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-proposals`, headers: ownerHeaders,
      payload: { requestId: 'ev-proposal-bad-ref', expectedVersion: 3, payload: { reason: '引用缺失', evidenceIds: ['missing-evidence'] } } });
    expect(badEvidenceRef.statusCode).toBe(404);
    // 验收建议使变更进入审阅；版本不符被拒
    const staleProposal = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-proposals`, headers: ownerHeaders,
      payload: { requestId: 'ev-proposal-stale', expectedVersion: 99, payload: { reason: '建议进入验收', targetId } } });
    expect(staleProposal.statusCode).toBe(409);
    const proposal = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-proposals`, headers: ownerHeaders,
      payload: { requestId: 'ev-proposal', expectedVersion: 3, payload: { reason: '候选目标与证据已就绪；条件二待补证据', targetId, evidenceIds: [formalEvidence.json().resourceId] } } });
    expect(proposal.statusCode).toBe(201);
    const reorderedProposal = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-proposals`, headers: ownerHeaders,
      payload: { requestId: 'ev-proposal', expectedVersion: 3, payload: { evidenceIds: [formalEvidence.json().resourceId], targetId, reason: '候选目标与证据已就绪；条件二待补证据' } } });
    expect(reorderedProposal.statusCode).toBe(201);
    expect(reorderedProposal.json()).toEqual(proposal.json());
    const changedProposal = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-proposals`, headers: ownerHeaders,
      payload: { requestId: 'ev-proposal', expectedVersion: 3, payload: { evidenceIds: [], targetId, reason: '候选目标与证据已就绪；条件二待补证据' } } });
    expect(changedProposal.statusCode).toBe(409);
    const changeRow = (await app.inject({ url: `/api/v1/changes/${changeId}`, headers: ownerHeaders })).json() as { phase: string; version: number };
    expect(changeRow.phase).toBe('Reviewing');
    expect(changeRow.version).toBe(4);
    // 审阅阶段保存进度被明确拒绝
    const frozenCheckpoint = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/checkpoints`, headers: { ...agentHeaders, 'x-specmill-writer-token': 'a'.repeat(64) },
      payload: { requestId: 'ev-checkpoint-frozen', expectedVersion: 4, writerSessionId: session.resourceId, generation: session.generation, payload: { observationId: 'unused', done: 'x', failures: '无', unverified: '无', blockers: '无', nextSteps: '无' } } });
    expect(frozenCheckpoint.statusCode).toBe(409);
    expect(frozenCheckpoint.json().code).toBe('CHANGE_NOT_WRITABLE');
    // agent 不能确认目标
    const agentConfirm = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets/${targetId}/confirm`, headers: agentHeaders, payload: { requestId: 'ev-confirm-agent' } });
    expect(agentConfirm.statusCode).toBe(403);
    const crossAction = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets/${targetId}/confirm`, headers: ownerHeaders, payload: { requestId: 'ev-target' } });
    expect(crossAction.statusCode).toBe(409);
    expect(crossAction.json().code).toBe('REQUEST_ID_CONFLICT');
    // 用户确认目标；重复确认被拒
    const confirmed = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets/${targetId}/confirm`, headers: ownerHeaders, payload: { requestId: 'ev-confirm' } });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().status).toBe('confirmed');
    const replayConfirm = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets/${targetId}/confirm`, headers: ownerHeaders, payload: { requestId: 'ev-confirm' } });
    expect(replayConfirm.statusCode).toBe(200);
    expect(replayConfirm.json().confirmedAt).toBe(confirmed.json().confirmedAt);
    const crossCreate = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: ownerHeaders, payload: { requestId: 'ev-confirm', payload: { commit: headSha } } });
    expect(crossCreate.statusCode).toBe(409);
    expect(crossCreate.json().code).toBe('REQUEST_ID_CONFLICT');
    const wrongChangeReplay = await app.inject({ method: 'POST', url: `/api/v1/changes/not-the-change/acceptance-targets/${targetId}/confirm`, headers: ownerHeaders, payload: { requestId: 'ev-confirm' } });
    expect(wrongChangeReplay.statusCode).toBe(409);
    expect(wrongChangeReplay.json().code).toBe('REQUEST_ID_CONFLICT');
    const again = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/acceptance-targets/${targetId}/confirm`, headers: ownerHeaders, payload: { requestId: 'ev-confirm-2' } });
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('TARGET_ALREADY_CONFIRMED');
  }, 30000);

  it('counts evidence toward capacity while existing records stay readable', async () => {
    const { app, projectId, workspaceId, changeId, ownerHeaders } = await setup(6000);
    const capacity = async () => (await app.inject({ url: `/api/v1/projects/${projectId}/capacity`, headers: ownerHeaders })).json().records as { used: number; limit: number };
    const remaining = async () => { const budget = await capacity(); return budget.limit - budget.used; };
    const before = await capacity();
    const probe = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/executions`, headers: ownerHeaders,
      payload: { requestId: 'ev-budget-run', workspaceId, payload: { method: 'node --test', result: 'passed' } } });
    expect(probe.statusCode).toBe(201);
    const perRun = (await capacity()).used - before.used;
    expect(perRun).toBeGreaterThan(0);
    // 校准填充到剩余不足一次执行的开销：先测一次最小变更的增量，再精确补齐
    const probeFill = await app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}/changes`, headers: ownerHeaders,
      payload: { requestId: 'ev-budget-fill-0', expectedVersion: null, payload: { title: '填充', goal: '', scope: '', nonGoals: '', criteria: [] } } });
    expect(probeFill.statusCode).toBe(201);
    const perFill = (await capacity()).used - before.used - perRun;
    const gap = await remaining();
    await app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}/changes`, headers: ownerHeaders,
      payload: { requestId: 'ev-budget-fill', expectedVersion: null, payload: { title: '填充', goal: 'x'.repeat(Math.max(0, Math.floor((gap - 200 - perFill) / 2))), scope: '', nonGoals: '', criteria: [] } } });
    expect(await remaining()).toBeLessThan(400);
    const rejected = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/executions`, headers: ownerHeaders,
      payload: { requestId: 'ev-budget-run-2', workspaceId, payload: { method: 'node --test', result: 'passed' } } });
    expect(rejected.statusCode).toBe(413);
    expect(rejected.json().code).toBe('PROJECT_CAPACITY_EXCEEDED');
    expect((await app.inject({ url: `/api/v1/changes/${changeId}/executions`, headers: ownerHeaders })).statusCode).toBe(200);
    expect((await app.inject({ url: `/api/v1/changes/${changeId}/evidence`, headers: ownerHeaders })).statusCode).toBe(200);
    expect((await app.inject({ url: `/api/v1/changes/${changeId}/acceptance-targets`, headers: ownerHeaders })).statusCode).toBe(200);
  }, 30000);

  it('exposes the evidence flows through the CLI', async () => {
    const { app, dataDir, workspaceId, changeId, headSha, specContent } = await setup();
    await writeFile(join(dataDir, 'cli-token'), await encodeSecret(testAgentToken), { mode: 0o600 });
    const cli = (...args: string[]) => runFile(process.execPath, ['--import', 'tsx', resolve('src/cli/main.ts'), ...args, '--data-dir', dataDir, '--server', 'http://127.0.0.1:43226', '--json'], { timeout: 30000 });
    const grantFile = join(dataDir, 'cli-evidence-grant');
    await cli('session', 'start', '--change', changeId, '--workspace', workspaceId, '--binding-version', '1', '--version', '1', '--tool', 'CLI', '--request-id', 'cli-evidence-session', '--grant-file', grantFile);
    const run = JSON.parse((await cli('run', 'add', '--change', changeId, '--workspace', workspaceId, '--method', 'node --test tests/', '--result', 'passed', '--claimed-commit', headSha, '--claimed-clean', 'true', '--grant-file', grantFile, '--request-id', 'cli-run')).stdout);
    expect(run.resourceId).toBeTruthy();
    const frozen = await app.inject({ method: 'POST', url: `/api/v1/changes/${changeId}/baselines`, headers: await ownerHeadersVia(app),
      payload: { requestId: 'cli-baseline', expectedVersion: 2, payload: { workspaceId, expectedBindingVersion: 1, path: 'spec.md', expectedSha256: createHash('sha256').update(specContent, 'utf8').digest('hex'), selection: '# 验收规格', criterionLinks: [null, null], previousSourceItemId: null } } });
    expect(frozen.statusCode).toBe(201);
    const baselineCriteria = (await app.inject({ url: `/api/v1/changes/${changeId}/baselines/${frozen.json().resourceId}`, headers: await ownerHeadersVia(app) })).json().criteria as { id: string }[];
    const evidence = JSON.parse((await cli('evidence', 'add', '--change', changeId, '--execution', run.resourceId, '--criterion-baseline', frozen.json().resourceId, '--criterion-id', baselineCriteria[0].id, '--criterion-index', '1', '--result', 'passed', '--actual-commit', headSha, '--grant-file', grantFile, '--request-id', 'cli-evidence')).stdout);
    expect(evidence.resourceId).toBeTruthy();
    const target = JSON.parse((await cli('target', 'add', '--change', changeId, '--commit', headSha, '--grant-file', grantFile, '--request-id', 'cli-target')).stdout);
    expect(target.resourceId).toBeTruthy();
    const proposal = JSON.parse((await cli('proposal', 'submit', '--change', changeId, '--version', '3', '--target', target.resourceId, '--reason', 'CLI 建议进入审阅', '--evidence', evidence.resourceId, '--grant-file', grantFile, '--request-id', 'cli-proposal')).stdout);
    expect(proposal.resourceId).toBeTruthy();
    const listed = JSON.parse((await cli('evidence', 'list', '--change', changeId)).stdout);
    expect(listed.evidence).toHaveLength(1);
    expect(listed.evidence[0].formal).toBe(true);
  }, 60000);
});

function ownerHeadersVia(app: Awaited<ReturnType<typeof buildApp>>) {
  return app.inject({ method: 'POST', url: '/api/v1/session', headers, payload: { token: 'owner-token' } }).then(login => ({ ...headers, cookie: login.headers['set-cookie'] as string, 'x-specmill-request': '1' }));
}
