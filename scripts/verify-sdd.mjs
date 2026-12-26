#!/usr/bin/env node
// 仅使用临时样本。测试前冻结规格，测试后采集原生报告，止于验收预览。
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { chromium, expect } from '@playwright/test';

const source = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const root = await mkdtemp(join(tmpdir(), 'specmill-sdd-'));
const repo = join(root, 'repo');
const modules = join(root, 'node_modules');
const dataDir = join(root, 'workbench');
const spec = 'docs/specs/review-gaps.md';
const run = promisify(execFile);
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
const git = (...args) => execFileSync('git', args, {
  cwd: repo, encoding: 'utf8', windowsHide: true,
  env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' },
}).trim();

async function prepareSample() {
  assert.ok(process.env.npm_execpath, '请使用 npm run verify:sdd 运行');
  await mkdir(repo);
  const sources = git('-C', source, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'src')
    .split('\0').filter(path => /^src\/[\w/-]+\.(tsx?|css)$/.test(path));
  const files = [...sources, 'java/Surefire.java', '.gitignore', 'package.json', 'package-lock.json', 'index.html', 'vite.config.ts',
    'tsconfig.json', 'tsconfig.server.json', 'tsconfig.cli.json', 'vitest.config.ts', 'playwright.config.ts',
    'tests/integration/review.test.ts', 'tests/integration/evidence.test.ts', 'tests/integration/spec-quality.test.ts',
    'tests/e2e/review.spec.ts', 'tests/e2e/retest.spec.ts', 'tests/e2e/project.spec.ts', 'tests/e2e/impact.spec.ts', 'tests/e2e/cleanup.ts', spec];
  for (const path of files) {
    const file = join(source, path);
    assert.equal(relative(source, await realpath(file)), relative(source, file), '样本不跟随外部链接');
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await copyFile(file, join(repo, path));
  }
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=SDD test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'SDD verification sample');
  const head = git('rev-parse', 'HEAD');
  console.log('临时仓库样本提交', head);
  // 依赖位于样本仓库外。既不复制依赖，也不把链接纳入提交。
  await symlink(join(source, 'node_modules'), modules, 'junction');
  await run(process.execPath, [process.env.npm_execpath, '--prefix', repo, 'run', 'build'], { cwd: repo, env, windowsHide: true });
  return head;
}

async function availablePort() {
  const probe = createServer();
  await new Promise((resolve, reject) => probe.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  return port;
}

// The tests exercise the temporary source revision. Only let a matching installed
// service, CLI and web client collect and review that revision's evidence.
async function verifyRuntime(bundle) {
  async function files(base) {
    const entries = await readdir(base, { recursive: true, withFileTypes: true });
    return entries.filter(file => !file.isDirectory()).map(file => {
      assert.ok(file.isFile(), 'SDD 复验只允许普通文件');
      return relative(base, join(file.parentPath, file.name));
    }).sort();
  }
  for (const dir of ['dist', 'dist-server', 'dist-cli', 'java']) {
    const paths = await files(join(repo, dir));
    assert.deepEqual(await files(join(bundle, dir)), paths, 'SDD 复验文件列表不匹配 ' + dir);
    for (const file of paths) {
      const expected = await readFile(join(repo, dir, file));
      assert.ok(expected.equals(await readFile(join(bundle, dir, file))), 'SDD 复验文件内容不匹配 ' + join(dir, file));
    }
  }
}

let app;
try {
  const bundle = process.env.SPECMILL_TEST_PACKAGE_DIR ? await realpath(process.env.SPECMILL_TEST_PACKAGE_DIR) : repo;
  if (bundle !== repo) {
    const info = JSON.parse(await readFile(join(bundle, 'package.json'), 'utf8'));
    const expected = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'));
    assert.ok(info.name === expected.name && info.version === expected.version, 'SDD 复验安装包名称或版本不匹配');
  }
  const head = await prepareSample();
  if (bundle !== repo) {
    await verifyRuntime(bundle);
    console.log('已核对安装包和临时源码构建的文件列表与内容，使用已安装的服务、CLI 和 Web。');
  }
  const { buildApp } = await import(pathToFileURL(join(bundle, 'dist-server/server/app.js')));
  const { encodeSecret } = await import(pathToFileURL(join(bundle, 'dist-server/shared/credentials.js')));
  const port = await availablePort();
  const origin = `http://127.0.0.1:${port}`;
  const ownerToken = randomBytes(32).toString('hex');
  const agentToken = randomBytes(32).toString('hex');
  app = await buildApp({ dataDir, port, ownerToken, agentToken, webDir: join(bundle, 'dist') });
  await app.listen({ host: '127.0.0.1', port });
  await writeFile(join(dataDir, 'cli-token'), await encodeSecret(JSON.stringify({ format: 'specmill-cli-1', port, token: agentToken })), { mode: 0o600 });
  const headers = { host: new URL(origin).host, origin, 'x-specmill-request': '1' };
  const session = await app.inject({ method: 'POST', url: '/api/v1/session', headers, payload: { token: ownerToken } });
  assert.equal(session.statusCode, 200);
  headers.cookie = session.headers['set-cookie'].split(';')[0];
  async function api(path, body) {
    const response = await app.inject({ method: body ? 'POST' : 'GET', url: '/api/v1/' + path, headers,
      payload: body && { requestId: randomUUID(), ...body } });
    assert.ok(response.statusCode < 300, `${path} ${response.statusCode} ${response.body}`);
    return response.json();
  }

  const selection = await readFile(join(repo, spec), 'utf8');
  const criteria = selection.split(/\r?\n/).filter(line => line.startsWith('- [test:')).map(line => line.slice(2));
  assert.equal(criteria.length, 20, '请核对 Web 验收规格的二十条冻结条件');
  const project = await api('projects', { name: 'SDD 验证样本' });
  const projectPath = 'projects/' + project.resourceId;
  const { resourceId: workspaceId } = await api(projectPath + '/workspaces', { expectedVersion: null, payload: { workspaceId: null, path: repo } });
  const change = await api(projectPath + '/changes', { expectedVersion: null, payload: { title: '最终验收缺口', goal: '提前提示漏选', scope: '', nonGoals: '', criteria } });
  const path = 'changes/' + change.resourceId;
  const baseline = await api(path + '/baselines', { expectedVersion: change.recordVersion, payload: {
    workspaceId, expectedBindingVersion: 1, path: spec, expectedSha256: createHash('sha256').update(selection).digest('hex'),
    selection, criterionLinks: criteria.map(() => null), previousSourceItemId: null,
  } });
  async function cli(...args) {
    const separator = args.indexOf('--');
    const command = separator < 0 ? [] : args.splice(separator);
    const grant = args[0] === 'spec' ? [] : ['--request-id', randomUUID(), '--grant-file', join(root, 'grant')];
    const { stdout } = await run(process.execPath, [join(bundle, 'dist-cli/cli/main.js'), ...args, '--change', change.resourceId,
      ...grant, '--server', origin, '--data-dir', dataDir, '--json', ...command],
    { cwd: repo, env, windowsHide: true }).catch(error => {
      if (args[0] === 'test' && error.code === 1 && error.stdout) return { stdout: error.stdout };
      throw error;
    });
    return JSON.parse(stdout);
  }
  const checked = await cli('spec', 'check', '--baseline', baseline.resourceId);
  assert.equal(checked.source, 'baseline');
  assert.equal(checked.conditionCount, criteria.length);
  assert.equal(checked.hints.some(item => ['invalid', 'empty', 'invalidAssertion'].includes(item.kind)), false);
  const writer = await cli('session', 'start', '--workspace', workspaceId, '--binding-version', '1', '--version', String(baseline.recordVersion), '--tool', 'SDD');
  function checkSample() {
    assert.equal(git('rev-parse', 'HEAD'), head, '测试提交已改变');
    assert.equal(git('status', '--porcelain'), '', '测试工作树存在改动');
  }
  // Exercise both paths. Vitest runs under the explicit CLI wrapper, Playwright is a separately collected report.
  for (const name of ['Vitest', 'Playwright']) {
    console.log('正在执行 ' + name + ' 并采集报告');
    checkSample();
    let result;
    let exitStatus = 0;
    if (name === 'Vitest') {
      result = await cli('test', 'run', '--workspace', workspaceId, '--baseline', baseline.resourceId,
        '--test-source', 'tests/integration/evidence.test.ts', '--typescript', join(modules, 'typescript/lib/typescript.js'),
        '--', process.execPath, join(modules, 'vitest/vitest.mjs'), 'run', 'tests/integration/review.test.ts',
        'tests/integration/evidence.test.ts', 'tests/integration/spec-quality.test.ts', '--maxWorkers=2',
        '-t', '\\[(review\\.(complete|stale|failure|recheck|rebaseline|cycle|retest|retest-restore|report-replay)|spec\\.(expected|paths|conflict)|test\\.run(-npm|-order|-failure|-invalid|-worktree)?|mapping\\.suggest|evidence\\.check|assertions\\.review|impact\\.(diff|review))\\]',
        '--retry=0', '--reporter=json', '--outputFile={report}');
    } else {
      const report = join(root, name + '.json');
      const args = [join(modules, '@playwright/test/cli.js'), 'test', 'tests/e2e/review.spec.ts', 'tests/e2e/project.spec.ts',
        'tests/e2e/retest.spec.ts', 'tests/e2e/impact.spec.ts', '-g', '\\[(review\\.(partial|retest-ui)|spec\\.draft|fields\\.suggest|fields\\.compare|impact\\.preview)\\]',
        '--retries=0', '--reporter=json'];
      try {
        await run(process.execPath, args, { cwd: repo, env: { ...env, PLAYWRIGHT_JSON_OUTPUT_FILE: report }, windowsHide: true });
      } catch (error) {
        if (!Number.isInteger(error.code)) throw error;
        exitStatus = error.code;
      }
      checkSample();
      result = await cli('evidence', 'check', '--workspace', workspaceId, '--baseline', baseline.resourceId, '--report', report,
        '--claimed-commit', head, '--claimed-clean', 'true', '--exit-status', String(exitStatus));
    }
    const { summary } = result;
    const failed = result.collection.outcomes.flatMap(outcome => outcome.tests
      .filter(test => test.result === 'failed').map(test => test.file + ' [' + test.key + ']'));
    assert.equal(summary.result, 'passed', name + ' 验证失败。请复跑 ' + (failed.join('、') || '对应套件并检查退出码与报告'));
    assert.equal(exitStatus, 0, name + ' 退出码异常');
    const executions = (await api(path + '/executions')).executions;
    const runRecord = executions.find(row => row.id === result.resourceId);
    assert.equal(runRecord.claimedCommit, head);
    assert.equal(runRecord.claimedClean, true);
    assert.equal(runRecord.exitStatus, '0');
    if (name === 'Vitest') {
      assert.equal(runRecord.uploadContext.capture.beforeHead, head);
      assert.equal(runRecord.uploadContext.capture.reportSha256, result.collection.sha256);
    } else assert.equal(runRecord.uploadContext.capture, undefined);
    assert.equal(summary.counts.passed, name === 'Vitest' ? 14 : 6);
    assert.deepEqual(summary.assertions.map(item => item.status), ['unchecked', 'unchecked']);
    assert.equal(summary.baselineMatches, true);
    assert.equal(summary.targetStatus, 'missing');
    assert.equal(summary.currentPasses, 0);
    assert.equal(summary.canComplete, false);
    assert.equal(summary.gapCount, criteria.length);
    assert.deepEqual(summary.gaps.map(item => item.reason), criteria.map(() => 'target_required'));
    console.log(`${name} 报告通过 ${summary.counts.passed} 项，目标尚未确认，仍有 ${summary.gapCount} 项验收缺口。`);
    checkSample();
  }
  const target = await cli('target', 'add', '--workspace', workspaceId, '--commit', head);
  await cli('proposal', 'submit', '--target', target.resourceId, '--version', String(writer.recordVersion), '--reason', '提交临时样本供审阅');
  await api(path + '/acceptance-targets/' + target.resourceId + '/confirm', {});
  const review = await api(path + '/review');
  assert.equal(review.context.target.commitSha, head);
  assert.equal(review.snapshot.evidenceCount, criteria.length);
  assert.deepEqual(review.criteria.flatMap(item => item.assertions ?? []).map(item => [item.field, item.status]),
    [['evidenceCount', 'direct'], ['decisionCount', 'direct']]);
  assert.deepEqual(review.criteria.map(item => item.text), criteria);
  assert.deepEqual(review.gate.gaps.map(item => item.reason), criteria.map(() => 'unselected'));
  const selections = review.criteria.map(item => {
    assert.equal(item.decision, null);
    assert.equal(item.evidence.length, 1, item.text);
    const [evidence] = item.evidence;
    assert.ok(evidence.formal && evidence.matchesTarget && evidence.matchesBaseline && evidence.healthy, item.text);
    console.log(`通过 · ${item.text}\n  ${evidence.notes}`);
    return { criterionId: item.criterionId, mode: 'new', evidenceIds: [evidence.id] };
  });
  // 使用新浏览器会话打开临时工作台。只请求预览，绝不点击最终确认。
  const browser = await chromium.launch({ executablePath: process.env.SPECMILL_TEST_CHROME || undefined });
  try {
    const page = await browser.newPage();
    await page.goto(origin + '/?classic');
    await page.getByLabel('本次登录口令').fill(ownerToken);
    await page.getByRole('button', { name: '登录' }).click();
    await page.getByRole('button', { name: '打开 SDD 验证样本' }).click();
    const filter = page.getByRole('group', { name: '验收条件筛选' });
    const gapsOnly = filter.getByRole('button', { name: `仅看缺口（${criteria.length}）` });
    await expect(gapsOnly).toHaveAttribute('aria-pressed', 'true');
    const choices = page.getByLabel('选择证据');
    await expect(choices).toHaveCount(criteria.length);
    const preview = async () => {
      const response = page.waitForResponse(result => result.url() === `${origin}/api/v1/${path}/review/preview`);
      await page.getByRole('button', { name: '生成确认预览' }).click();
      return (await (await response).json()).gate;
    };
    for (let i = 1; i < selections.length; i++) await choices.nth(i).selectOption(selections[i].evidenceIds[0]);
    const partial = await preview();
    assert.equal(partial.canComplete, false);
    assert.deepEqual(partial.gaps.map(item => item.criterionId), [selections[0].criterionId]);
    await filter.getByRole('button', { name: `全部条件（${criteria.length}）` }).click();
    await expect(gapsOnly).toHaveAttribute('aria-pressed', 'false');
    await gapsOnly.click();
    await expect(choices.nth(1)).toHaveValue(selections[1].evidenceIds[0]);
    const panel = page.getByRole('region', { name: '验收确认预览' });
    const complete = panel.getByRole('button', { name: `完成最终验收（冻结提交 ${head}）`, exact: true });
    await expect(complete).toBeDisabled();
    await expect(panel.getByRole('button', { name: '仅确认所选条件', exact: true })).toBeEnabled();
    await panel.getByRole('button', { name: '处理条件 1：' + criteria[0], exact: true }).click();
    await expect(choices.first()).toBeFocused();
    console.log('Web 漏选预览已阻止最终验收，缺口为', partial.gaps[0].text);
    await choices.first().selectOption(selections[0].evidenceIds[0]);
    assert.deepEqual(await preview(), { canComplete: true, gaps: [] });
    await expect(complete).toBeEnabled();
  } finally { await browser.close(); }
  const final = await api(path + '/review');
  assert.equal(final.context.phase, 'Reviewing');
  assert.equal(final.snapshot.decisionCount, 0);
  console.log('完整预览无缺口。人工决定 0 项，未提交最终验收。');
} finally {
  await app?.close();
  await unlink(modules).catch(error => { if (error.code !== 'ENOENT') throw error; });
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
