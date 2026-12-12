#!/usr/bin/env node
// 本地安装包验证（K17）：npm pack → 内容检查 → 隔离目录安装 tgz →
// 从安装产物启动服务 → 浏览器外完成登录/项目/会话/保存/交接最小闭环。
// 报告离线安装是否成功（失败后回退允许联网的安装）。
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile, readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const report = [];
const log = (line) => { report.push(line); console.log(line); };

const workDir = await mkdtemp(join(tmpdir(), 'specmill-verify-'));
const installDir = await mkdtemp(join(tmpdir(), 'specmill-verify-install-'));
const dataDir = await mkdtemp(join(tmpdir(), 'specmill-verify-data-'));
const repoDir = await mkdtemp(join(tmpdir(), 'specmill-verify-repo-'));
const port = 43244;
let server = null;
let tgzPath = '';

function runGit(args) {
  const result = spawnSync('git', ['-C', repoDir, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL', GIT_AUTHOR_NAME: '验证', GIT_AUTHOR_EMAIL: 'verify@example.com', GIT_COMMITTER_NAME: '验证', GIT_COMMITTER_EMAIL: 'verify@example.com' } });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}

try {
  // 1. 打包
  const packDestination = process.platform === 'win32' ? `"${workDir}"` : workDir;
  const tgzName = execFileSync('npm', ['pack', '--json', '--pack-destination', packDestination], { cwd: projectRoot, encoding: 'utf8', shell: process.platform === 'win32' });
  const packed = JSON.parse(tgzName)[0];
  tgzPath = resolve(workDir, packed.filename);
  log(`打包完成：${packed.filename}（${packed.size} 字节，入口数 ${packed.entryCount}）`);
  log(`安装包 SHA-256：${createHash('sha256').update(await readFile(tgzPath)).digest('hex')}`);
  const names = packed.files.map(file => file.path);
  // 2. 内容检查：必需产物在；个人数据与开发产物不在
  const required = ['package.json', 'README.md', 'dist/index.html', 'dist-server/server/main.js', 'dist-cli/cli/main.js',
    'python/read_junit.py', 'python/check_assertions.py', 'python/specmill_unittest.py', 'python/specmill_mutate.py'];
  for (const item of required) if (!names.includes(item)) throw new Error(`安装包缺少必需文件：${item}`);
  const forbiddenPatterns = [/^tests\//, /^src\//, /^scripts\//, /^docs\//, /\.db$/, /^attachments\//, /cli-token/, /^playwright\.config/, /^tsconfig/];
  const forbidden = names.filter(name => forbiddenPatterns.some(pattern => pattern.test(name)));
  if (forbidden.length > 0) throw new Error(`安装包含不应打包的内容：${forbidden.join('、')}`);
  log(`内容检查通过：${required.length} 项必需资源在位，无个人数据／测试产物／源码。`);

  // 3. 隔离安装（先尝试严格离线，失败后允许联网）
  let networkNeeded = false;
  const install = (offline) => {
    // Windows 上 npm 是 .cmd，需要 shell；路径加引号避免空格问题。
    const command = ['npm', 'install', '--no-audit', '--no-fund', '--no-save', '--package-lock=false', '--loglevel=error', '--prefix', `"${installDir}"`, ...(offline ? ['--offline'] : []), `"${tgzPath}"`].join(' ');
    return spawnSync(command, { cwd: installDir, encoding: 'utf8', timeout: 240000, shell: process.platform === 'win32' });
  };
  let installResult = install(true);
  if (installResult.status !== 0) {
    log('离线安装失败，回退允许联网的安装。');
    networkNeeded = true;
    installResult = install(false);
  }
  if (installResult.status !== 0) throw new Error(`隔离安装失败：${String(installResult.stderr || installResult.stdout || installResult.error).slice(0, 2000)}`);
  log(`隔离安装完成${networkNeeded ? '（允许联网的安装成功；离线安装未通过）' : '（离线缓存可用，无需网络）'}。`);

  const packageDir = join(installDir, 'node_modules', 'specmill');
  const packageJson = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'));
  if (!packageJson.bin || !packageJson.bin.specmill) throw new Error('安装产物缺少 specmill 可执行入口声明。');
  log(`安装产物入口：specmill → ${packageJson.bin.specmill}；specmill-cli → ${packageJson.bin['specmill-cli']}`);

  // 4. 准备最小 Git 仓库（供会话/观察/保存使用）
  runGit(['init', '-q']);
  await writeFile(join(repoDir, 'README.md'), '# 安装验证样本\n');
  runGit(['add', 'README.md']);
  runGit(['commit', '-q', '-m', 'spec']);
  const baseCommit = runGit(['rev-parse', 'HEAD']).trim();
  await writeFile(join(repoDir, 'test_example.py'), [
    'import unittest',
    'class Example(unittest.TestCase):',
    '    def test_example(self):',
    '        hit = Reader().parse("reader:1:3")',
    '        self.assertEqual(hit["role"], "reader")',
    '        self.assertEqual(hit["start"], hit["start"])',
    '        self.assertIsNotNone(hit["end"])',
    '        self.assertTrue(hit["author"])',
    '',
    'class Reader:',
    '    def parse(self, text):',
    '        role, start, end = text.split(":")',
    '        return {"role": role, "start": int(start), "end": int(end), "author": role}',
    '',
  ].join('\n'));
  runGit(['add', 'test_example.py']);
  runGit(['commit', '-q', '-m', 'test']);

  // 5. 从安装产物启动服务（任意工作目录，验证静态页面相对包根解析）
  server = spawn(process.execPath, [join(packageDir, packageJson.bin.specmill), '--data-dir', dataDir, '--port', String(port)], { cwd: installDir, stdio: ['ignore', 'pipe', 'pipe'] });
  let boot = '';
  const tokenWait = new Promise((resolveToken, rejectToken) => {
    const timer = setTimeout(() => rejectToken(new Error('服务启动超时')), 30000);
    server.stdout.on('data', chunk => {
      boot += String(chunk);
      const match = /本次登录口令：([0-9a-f]{64})/.exec(boot);
      if (match) { clearTimeout(timer); resolveToken(match[1]); }
    });
    server.once('exit', () => { clearTimeout(timer); rejectToken(new Error('服务进程提前退出')); });
  });
  const ownerToken = await tokenWait;
  log('安装产物启动成功：一次性登录口令已生成。');

  // 6. HTTP 最小闭环：登录 → 项目 → 工作区 → 变更
  const base = `http://127.0.0.1:${port}`;
  const login = await fetch(`${base}/api/v1/session`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ token: ownerToken }) });
  if (login.status !== 200) throw new Error('登录失败');
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const owner = { 'content-type': 'application/json', origin: base, cookie, 'x-specmill-request': '1' };
  const post = async (path, payload) => (await (await fetch(`${base}${path}`, { method: 'POST', headers: owner, body: JSON.stringify(payload) })).json());
  const project = await post('/api/v1/projects', { name: '安装验证项目', requestId: 'verify-project' });
  const workspace = await post(`/api/v1/projects/${project.resourceId}/workspaces`, { requestId: 'verify-workspace', expectedVersion: null, payload: { workspaceId: null, path: repoDir } });
  const change = await post(`/api/v1/projects/${project.resourceId}/changes`, { requestId: 'verify-change', expectedVersion: null, payload: { title: '安装验证变更', goal: '', scope: '', nonGoals: '', criteria: ['安装包可运行'] } });
  log('HTTP 闭环通过：登录、项目、工作区、变更创建成功（原生 SQLite 可用）。');
  const overviewResponse = await fetch(`${base}/api/v1/project-overviews`, { headers: { origin: base, cookie } });
  if (!overviewResponse.ok) throw new Error(`安装产物项目摘要读取失败：${overviewResponse.status}`);
  const overview = (await overviewResponse.json()).projects.find(item => item.projectId === project.resourceId);
  const actualRepoDir = await realpath(repoDir);
  if (!overview || overview.activeChanges !== 1 || !overview.workspaces.some(item => item.path === actualRepoDir && item.directoryStatus === 'present' && !item.needsBinding)) throw new Error('安装产物项目摘要内容不符。');
  log('安装产物项目摘要检查通过。');

  // 7. CLI 最小闭环：会话 → 观察 → 保存点 → 交接 → 释放
  const cli = (args) => {
    const result = spawnSync(process.execPath, [join(packageDir, packageJson.bin['specmill-cli']), ...args, '--data-dir', dataDir, '--server', base, '--json'], { cwd: repoDir, encoding: 'utf8', timeout: 60000 });
    if (result.status !== 0) throw new Error(`CLI ${args.join(' ')} 失败：${result.stderr}`);
    return JSON.parse(result.stdout);
  };
  const grantFile = join(dataDir, 'verify-grant.json');
  const session = cli(['session', 'start', '--change', change.resourceId, '--workspace', workspace.resourceId, '--binding-version', '1', '--version', '1', '--tool', '安装验证工具', '--request-id', 'verify-session', '--grant-file', grantFile]);
  const observation = cli(['workspace', 'observe', '--workspace', workspace.resourceId, '--binding-version', '1', '--request-id', 'verify-observe', '--grant-file', grantFile]);
  const checkpointBody = join(workDir, 'verify-checkpoint.json');
  await writeFile(checkpointBody, JSON.stringify({ done: '安装包内完成保存', failures: '无', unverified: '无', blockers: '无', nextSteps: '验证交接' }), 'utf8');
  cli(['checkpoint', 'save', '--change', change.resourceId, '--version', '2', '--request-id', 'verify-checkpoint', '--observation', observation.resourceId, '--grant-file', grantFile, '--file', checkpointBody]);
  const handoff = cli(['handoff', 'create', '--change', change.resourceId, '--grant-file', grantFile, '--request-id', 'verify-handoff']);
  const head = runGit(['rev-parse', 'HEAD']).trim();
  const target = cli(['target', 'add', '--change', change.resourceId, '--commit', head, '--workspace', workspace.resourceId, '--grant-file', grantFile, '--request-id', 'verify-target']);
  const targetList = cli(['target', 'list', '--change', change.resourceId]);
  const recordedTarget = targetList.targets.find(item => item.id === target.resourceId);
  if (!recordedTarget || recordedTarget.workspaceId !== workspace.resourceId || recordedTarget.workspacePath !== actualRepoDir || recordedTarget.workspaceVersion !== 1 || recordedTarget.commitSha !== head) throw new Error('安装产物目标候选工作区信息不符。');
  log('CLI 目标候选工作区选择与查询通过。');
  cli(['session', 'release', '--grant-file', grantFile, '--version', '3', '--request-id', 'verify-release']);
  log(`CLI 闭环通过：会话 ${session.resourceId.slice(0, 8)}…、观察、保存点、交接快照 ${handoff.resourceId.slice(0, 8)}…、释放全部成功。`);

  // 安装包只在显式提供解释器时额外验证 Python 接入。样本测试在工作台之外执行。
  const python = process.env.SPECMILL_TEST_PYTHON;
  if (python) {
    const xml = join(workDir, 'unittest.xml');
    const map = join(workDir, 'mapping.json');
    const sample = await post(`/api/v1/projects/${project.resourceId}/changes`, {
      requestId: 'sample-change', expectedVersion: null, payload: { title: 'Python 样本', goal: '', scope: '', nonGoals: '', criteria: ['[test:example] [assert:role,occurred_at,author] 核对角色和时间、起止位置以及 source_id'] },
    });
    const baseline = await post(`/api/v1/changes/${sample.resourceId}/baselines`, {
      requestId: 'sample-freeze', expectedVersion: sample.recordVersion, payload: {
        workspaceId: workspace.resourceId, expectedBindingVersion: 1, path: 'README.md',
        expectedSha256: createHash('sha256').update(await readFile(join(repoDir, 'README.md'))).digest('hex'),
        selection: '# 安装验证样本', criterionLinks: [null], previousSourceItemId: null,
      },
    });
    const writer = ['--change', sample.resourceId, '--grant-file', join(dataDir, 'sample-grant')];
    const common = [...writer, '--workspace', workspace.resourceId];
    const started = cli(['session', 'start', ...common, '--binding-version', '1', '--version', String(baseline.recordVersion), '--tool', 'Python', '--request-id', 'sample-start']);
    execFileSync(python, ['-I', '-B', join(packageDir, 'python/specmill_unittest.py'), xml, 'test_example'], {
      cwd: repoDir, timeout: 30000, windowsHide: true, stdio: 'pipe',
    });
    const reportArgs = ['--baseline', baseline.resourceId, '--python', python, '--report', xml];
    const suggested = cli(['evidence', 'suggest', '--change', sample.resourceId, ...reportArgs, '--draft', map]);
    const draft = JSON.parse(await readFile(map, 'utf8'));
    if (suggested.added !== 1 || draft.length !== 1 || draft[0].key !== 'example' || draft[0].test !== 'test_example.Example.test_example') {
      throw new Error('安装包生成的 Python 测试映射与样本不符。');
    }
    const sourceArgs = ['--test-map', map, '--test-source', 'test_example.py', '--exit-status', '0', '--claimed-clean', 'true', '--claimed-commit', head];
    const plan = join(workDir, 'plan.json');
    const mutations = join(workDir, 'mutations.json');
    await writeFile(plan, JSON.stringify([{ ...draft[0], target: 'test_example:Reader.parse', path: [], fields: ['role', 'start', 'end'] }]));
    execFileSync(python, ['-I', '-B', join(packageDir, 'python/specmill_mutate.py'), '--plan', plan, '--report', mutations], {
      cwd: repoDir, timeout: 60000, windowsHide: true, stdio: 'pipe',
    });
    const impact = cli(['evidence', 'impact', ...common, '--base', baseCommit, '--test-map', map, '--mutations', mutations]);
    const preview = await (await fetch(`${base}/api/v1/changes/${sample.resourceId}/impact`, { headers: owner })).json();
    if (impact.commit !== head || impact.rerunKeys.join() !== 'example' || impact.unmapped.length ||
        preview.status !== 'ready' || preview.impact.mutations.map(item => item.status).join() !== 'killed,survived,survived') {
      throw new Error('安装包影响分析或变异结果与样本不符。');
    }
    log('安装包影响分析与可选变异测试通过。');
    const compared = cli(['evidence', 'compare', ...common, '--python', python, '--report', xml, ...sourceArgs]);
    if (compared.fields.map(item => item.field + '/' + item.status).join(',') !== 'start/missing,end/unknown,source_id/missing' ||
        compared.fields[0].issue !== 'self_comparison' || compared.fields[1].issue !== 'presence_only' ||
        compared.fields[2].suggestion?.example !== 'self.assertEqual(actual["source_id"], expected_source_id)' ||
        !compared.tests[0].inventory.fields.some(item => item.field === 'role' && item.status === 'direct' && item.line === 5)) {
      throw new Error('安装包未正确区分已声明的字段和待确认的建议。');
    }
    const candidate = cli(['target', 'add', ...common, '--commit', head, '--request-id', 'sample-target']);
    cli(['proposal', 'submit', ...writer, '--target', candidate.resourceId, '--version', String(started.recordVersion), '--reason', '安装包样本复核', '--request-id', 'sample-propose']);
    await post(`/api/v1/changes/${sample.resourceId}/acceptance-targets/${candidate.resourceId}/confirm`, { requestId: 'sample-confirm' });
    const run = cli(['evidence', 'check', ...common, ...reportArgs, '--request-id', 'sample-collect', ...sourceArgs]);
    const findings = run.summary?.assertions;
    if (findings?.length !== 3 || findings[0].status !== 'direct' || findings[0].line !== 5 ||
        findings[1].status !== 'missing' || findings[1].field !== 'occurred_at' || !findings[1].suggestion?.expectedSource ||
        findings[2].issue !== 'truthiness_only' || findings[2].status !== 'unknown' || findings[2].line !== 8) {
      throw new Error('安装包没有区分直接断言、缺漏与只检查真值的断言。');
    }
    if (run.collection?.framework !== 'junit' || run.collection.outcomes[0]?.result !== 'passed') throw new Error('安装包未采集 Python 样本');
    if (run.summary?.currentPasses !== 1 || run.summary.targetCommit !== head || run.summary.gaps.length !== 1 ||
        run.summary.gaps[0].reason !== 'unselected' || run.summary.canComplete !== false) throw new Error('安装包证据核对未正确区分通过证据和待确认条件。');
    const review = cli(['review', 'show', '--change', sample.resourceId]);
    if (review.context.phase !== 'Reviewing' || review.snapshot.evidenceCount !== 1 || review.snapshot.decisionCount !== 0) {
      throw new Error('安装包样本应仅保留一条证据，仍待人工验收。');
    }
    log('安装包 Python 报告采集通过。');
  } else log('未提供 SPECMILL_TEST_PYTHON，跳过可选 Python 运行验证。');

  // 8. 静态页面从安装产物可访问
  const page = await fetch(`${base}/`);
  const html = await page.text();
  if (page.status !== 200 || !html.includes('id="root"')) throw new Error('安装产物静态页面不可用');
  log('静态页面从安装产物可访问。');
  log('安装包验证全部通过。');
  process.exitCode = 0;
} catch (error) {
  log(`验证失败：${error.message}`);
  process.exitCode = 1;
} finally {
  if (server && server.exitCode === null && server.signalCode === null) {
    const exited = new Promise(resolveExit => server.once('exit', resolveExit));
    server.kill();
    await exited;
  }
  await rm(installDir, { recursive: true, force: true }).catch(() => {});
  await rm(dataDir, { recursive: true, force: true }).catch(() => {});
  await rm(dataDir + '.lock', { recursive: true, force: true }).catch(() => {});
  await rm(repoDir, { recursive: true, force: true }).catch(() => {});
  await rm(workDir, { recursive: true, force: true }).catch(() => {});
}
