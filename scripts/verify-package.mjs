#!/usr/bin/env node
// 本地安装包验证（K17）：npm pack → 内容检查 → 隔离目录安装 tgz →
// 从安装产物启动服务 → 浏览器外完成登录/项目/会话/保存/交接最小闭环。
// 报告离线安装是否成功（失败后回退允许联网的安装）。
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { copyFile, cp, mkdir, mkdtemp, rm, writeFile, readFile, realpath, symlink, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const options = process.argv.slice(2);
const browser = options[0] === '--browser';
if (browser) options.shift();
if (options.length && (options.length !== 2 || options[0] !== '--out-dir' || !options[1].trim())) {
  throw new Error('用法 npm run verify:package -- [--browser] [--out-dir <目录>]');
}
const outputDir = options.length ? resolve(options[1]) : undefined;
const report = [];
const log = (line) => { report.push(line); console.log(line); };

// Keep filenames as separate arguments. Windows npm.cmd otherwise passes them through cmd.exe.
function npmCommand() {
  if (process.platform !== 'win32') return ['npm'];
  const npm = process.env.npm_execpath;
  if (npm && /[\\/]npm-cli\.js$/i.test(npm)) return [process.execPath, npm];
  const locations = [dirname(process.execPath), ...(process.env.PATH || '').split(delimiter).filter(Boolean)];
  const cli = locations.map(dir => join(dir, 'node_modules/npm/bin/npm-cli.js')).find(file => existsSync(file));
  if (!cli) throw new Error('未找到 npm 入口，请使用 npm run verify:package 运行。');
  return [process.execPath, cli];
}
const [npm, ...npmArgs] = npmCommand();

// npm still invokes Windows .cmd shims for native dependencies. Their launcher splits
// paths containing shell metacharacters even when npm itself received literal arguments.
let installRoot = tmpdir();
if (process.platform === 'win32' && /[&^%!]/.test(installRoot)) {
  const localTemp = process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Temp');
  if (!localTemp || /[&^%!]/.test(localTemp) || !existsSync(localTemp)) {
    throw new Error('原生依赖的安装脚本需要不含 &、^、% 或 ! 的 Windows 临时目录，请调整 TEMP 后再试。');
  }
  installRoot = localTemp;
  log('原生依赖安装改用当前用户的本地临时目录，避免 Windows 命令行拆分路径。');
}
const installDir = await mkdtemp(join(installRoot, 'specmill-verify-install-'));
const workDir = await mkdtemp(join(tmpdir(), 'specmill-verify-'));
const dataDir = await mkdtemp(join(tmpdir(), 'specmill-verify-data-'));
const repoDir = await mkdtemp(join(tmpdir(), 'specmill-verify-repo-'));
// Concurrent verification jobs share the host. Only the occupied-port test
// pins a specific listener, so its failure cannot break another installation.
async function verifyPort() {
  if (process.env.SPECMILL_VERIFY_PORT) {
    const port = Number(process.env.SPECMILL_VERIFY_PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('无效的验包端口');
    return port;
  }
  const probe = createServer();
  await new Promise((ready, reject) => probe.once('error', reject).listen(0, '127.0.0.1', ready));
  const { port } = probe.address();
  await new Promise((done, reject) => probe.close(error => error ? reject(error) : done()));
  return port;
}
let server = null;
let tgzPath = '';

// The browser suite imports ../../src/server/app.js. Resolve that path to the installed
// JS and keep the development tools separate from the package's runtime dependencies.
async function verifyBrowser(packageDir) {
  const root = join(await realpath(workDir), 'browser');
  const links = [];
  async function link(name, target) {
    const path = join(root, name);
    await symlink(target, path, process.platform === 'win32' ? 'junction' : 'dir');
    links.push(path);
  }
  await mkdir(join(root, 'tests', 'fixtures'), { recursive: true });
  await mkdir(join(root, 'scripts'));
  await cp(join(projectRoot, 'tests/e2e'), join(root, 'tests/e2e'), { recursive: true });
  for (const file of ['playwright.config.ts', 'tests/fixtures/pilot-worker.mjs', 'tests/fixtures/team-worker.mjs',
    'tests/fixtures/studio-arithmetic.ts', 'scripts/verify-review-restore.mjs']) await copyFile(join(projectRoot, file), join(root, file));
  await copyFile(join(packageDir, 'package.json'), join(root, 'package.json'));
  // The repository UI test uses a Vite server with mocked HTTP responses.
  await copyFile(join(packageDir, 'dist/index.html'), join(root, 'index.html'));
  await cp(join(packageDir, 'dist/assets'), join(root, 'public/assets'), { recursive: true });
  try {
    await link('node_modules', join(projectRoot, 'node_modules'));
    await link('src', join(packageDir, 'dist-server'));
    for (const name of ['dist', 'dist-cli']) await link(name, join(packageDir, name));
    const result = spawnSync(process.execPath, [join(projectRoot, 'node_modules/@playwright/test/cli.js'), 'test'], {
      cwd: root, windowsHide: true, stdio: 'inherit', env: { ...process.env, SPECMILL_TEST_PACKAGE_DIR: packageDir },
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('安装产物浏览器验证未通过。');
  } finally {
    for (const path of links.reverse()) await unlink(path);
  }
  log('安装产物浏览器验证通过。');
}

function runGit(args) {
  const result = spawnSync('git', ['-C', repoDir, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL', GIT_AUTHOR_NAME: '验证', GIT_AUTHOR_EMAIL: 'verify@example.com', GIT_COMMITTER_NAME: '验证', GIT_COMMITTER_EMAIL: 'verify@example.com' } });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}

try {
  // 1. 打包
  const tgzName = execFileSync(npm, [...npmArgs, 'pack', '--json', '--pack-destination', workDir], { cwd: projectRoot, encoding: 'utf8' });
  const packed = JSON.parse(tgzName)[0];
  tgzPath = resolve(workDir, packed.filename);
  log(`打包完成：${packed.filename}（${packed.size} 字节，入口数 ${packed.entryCount}）`);
  const packageBytes = await readFile(tgzPath);
  log(`安装包 SHA-256：${createHash('sha256').update(packageBytes).digest('hex')}`);
  const names = packed.files.map(file => file.path);
  // 2. 内容检查：必需产物在；个人数据与开发产物不在
  const required = ['package.json', 'README.md', 'dist/index.html', 'dist/THIRD-PARTY-NOTICES.md',
    'dist-server/server/main.js', 'dist-cli/cli/main.js', 'dist-server/server/studio/routes.js',
    'dist-server/server/studio/jobs.js', 'dist-server/server/studio/review.js',
    'java/Surefire.java', 'python/read_junit.py', 'python/check_assertions.py', 'python/specmill_unittest.py', 'python/specmill_mutate.py',
    'python/suggest_sources.py', 'python/suggest_mutations.py'];
  for (const item of required) if (!names.includes(item)) throw new Error(`安装包缺少必需文件：${item}`);
  const forbiddenPatterns = [/^tests\//, /^src\//, /^scripts\//, /^docs\//, /\.db$/, /^attachments\//, /cli-token/, /^playwright\.config/, /^tsconfig/];
  const allowedBuildPath = /^(?:(?:dist-server|dist-cli)\/[\w/-]+\.js|dist\/assets\/[\w-]+\.(?:css|js))$/;
  const forbidden = names.filter(name => forbiddenPatterns.some(pattern => pattern.test(name)) ||
    (!required.includes(name) && !allowedBuildPath.test(name)));
  if (forbidden.length > 0) throw new Error(`安装包含不应打包的内容：${forbidden.join('、')}`);
  log(`内容检查通过：${required.length} 项必需资源在位，无个人数据／测试产物／源码。`);

  // 3. 隔离安装（先尝试严格离线，失败后允许联网）
  let networkNeeded = false;
  const install = (offline) => {
    const args = [...npmArgs, 'install', '--no-audit', '--no-fund', '--no-save', '--package-lock=false',
      '--loglevel=error', '--prefix', installDir, ...(offline ? ['--offline'] : []), tgzPath];
    return spawnSync(npm, args, { cwd: installDir, encoding: 'utf8', timeout: 240000 });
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
  const notices = (await readFile(join(packageDir, 'dist/THIRD-PARTY-NOTICES.md'), 'utf8')).split(/^## /m);
  for (const name of ['react', 'react-dom', 'scheduler']) {
    const notice = notices.find(part => part.startsWith(name + ' - '));
    if (!notice?.includes('Copyright') || !notice.includes('Permission is hereby granted')) {
      throw new Error('安装包缺少前端依赖的许可文本 ' + name);
    }
  }
  log('前端依赖许可文本检查通过。');
  if (!packageJson.bin || !packageJson.bin.specmill) throw new Error('安装产物缺少 specmill 可执行入口声明。');
  log(`安装产物入口：specmill → ${packageJson.bin.specmill}；specmill-cli → ${packageJson.bin['specmill-cli']}`);

  // 4. 准备最小 Git 仓库（供会话/观察/保存使用）
  runGit(['init', '-q']);
  await writeFile(join(repoDir, 'README.md'), '# 安装验证样本\n');
  runGit(['add', 'README.md']);
  runGit(['commit', '-q', '-m', 'spec']);
  const baseCommit = runGit(['rev-parse', 'HEAD']).trim();
  await writeFile(join(repoDir, 'test_example.py'), [
    'import unittest; from reader import Reader',
    'class Example(unittest.TestCase):',
    '    def test_example(self):',
    '        hit = Reader().parse("reader:1:3")',
    '        self.assertEqual(hit["role"], "reader")',
    '        self.assertEqual(hit["start"], hit["start"])',
    '        self.assertIsNotNone(hit["end"])',
    '        self.assertTrue(hit["author"])',
    '',
  ].join('\n'));
  await writeFile(join(repoDir, 'reader.py'), [
    'class Reader:',
    '    def parse(self, text):',
    '        role, start, end = text.split(":")',
    '        return {"role": role, "start": int(start), "end": int(end), "author": role}',
    '',
  ].join('\n'));
  runGit(['add', 'test_example.py', 'reader.py']);
  runGit(['commit', '-q', '-m', 'test']);

  // 5. 从安装产物启动服务（任意工作目录，验证静态页面相对包根解析）
  const port = await verifyPort();
  server = spawn(process.execPath, [join(packageDir, packageJson.bin.specmill), '--data-dir', dataDir, '--port', String(port)], { cwd: installDir, stdio: ['ignore', 'pipe', 'pipe'] });
  let boot = '';
  const tokenWait = new Promise((resolveToken, rejectToken) => {
    const timer = setTimeout(() => rejectToken(new Error('服务启动超时')), 30000);
    server.stdout.on('data', chunk => {
      boot += String(chunk);
      const match = /本次登录口令：([0-9a-f]{64})/.exec(boot);
      if (match) { clearTimeout(timer); resolveToken(match[1]); }
    });
    let portTaken = false;
    server.stderr.on('data', chunk => { if (chunk.includes('EADDRINUSE')) portTaken = true; });
    server.once('close', () => {
      clearTimeout(timer);
      rejectToken(new Error(portTaken ? '服务进程提前退出（EADDRINUSE）' : '服务进程提前退出'));
    });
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
    const result = spawnSync(process.execPath, [join(packageDir, packageJson.bin['specmill-cli']), ...args.slice(0, 2), '--data-dir', dataDir, '--server', base, '--json', ...args.slice(2)], { cwd: repoDir, encoding: 'utf8', timeout: 60000 });
    if (result.status !== 0) throw new Error(`CLI ${args.join(' ')} 失败：${result.stderr}`);
    return JSON.parse(result.stdout);
  };
  const consoleProject = await post('/api/v1/studio/projects', { name: '安装验证', repo: repoDir, requestId: 'check-studio' });
  if (!consoleProject.id) throw new Error('新版控制台无法关联本机项目。');
  const task = await post('/api/v1/studio/projects/' + consoleProject.id + '/issues',
    { requestId: 'check-task', title: '检查跨工具交接', brief: '需求、问题和进度可读。' });
  if (task.stage !== 'clarify' || !cli(['task', 'list']).issues.some(item => item.id === task.id)) {
    throw new Error('CLI 没有读到网页创建的需求。');
  }
  const note = ['task', 'note', '--id', task.id, '--version', '1', '--message', '另一个终端补充的进度'];
  const saved = cli(note);
  if (saved.version !== 2 || cli(note).version !== 2) throw new Error('同一次交接没有幂等保存。');
  const latest = cli(['task', 'show', '--id', task.id]);
  const nextMarkdown = await readFile(join(latest.folder, 'NEXT.md'), 'utf8');
  if (latest.events.length !== 2 || latest.events[1].actor !== '外部 Agent' ||
      !nextMarkdown.includes(note.at(-1)) || latest.documents['NEXT.md'] !== nextMarkdown ||
      !nextMarkdown.includes('--server ' + base)) throw new Error('CLI 和本机 Markdown 内容不一致。');
  log('新版需求看板与跨 Agent 交接验证通过。');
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
    const reviewArgs = ['evidence', 'impact', ...common, '--base', baseCommit, '--python', python, '--report', xml, ...sourceArgs];
    const analysis = cli([...reviewArgs, '--mutation-plan', plan]);
    const generated = JSON.parse(await readFile(plan, 'utf8'));
    if (analysis.suggestions?.[0]?.path !== 'reader.py' || analysis.suggestions[0].key !== 'example' ||
        analysis.unmapped.join() !== 'reader.py' || generated.commit !== head || generated.plan.length !== 1 ||
        generated.plan[0].target !== 'reader:Reader.parse' || generated.plan[0].fields.slice().sort().join() !== 'author,end,occurred_at,source_id,start') {
      throw new Error('安装包未能从已提交源码和字段缺口生成预期的建议。');
    }
    const automatic = join(workDir, 'generated-results.json');
    execFileSync(python, ['-I', '-B', join(packageDir, 'python/specmill_mutate.py'), '--plan', plan, '--confirm-commit', head, '--report', automatic], {
      cwd: repoDir, timeout: 60000, windowsHide: true, stdio: 'pipe',
    });
    const reviewed = cli([...reviewArgs, '--mutations', automatic]);
    const actual = new Map(reviewed.mutations.map(item => [item.field, item.reason]));
    if (actual.size !== 5 || actual.get('start') !== 'passed' || actual.get('end') !== 'passed' ||
        actual.get('occurred_at') !== 'not_hit' || actual.get('source_id') !== 'not_hit' || actual.get('author') !== 'passed') {
      throw new Error('自动计划执行结果未区分漏检和路径未命中。');
    }
    log('安装包源码建议与变异计划复核通过。');
    const manualPlan = join(workDir, 'manual-plan.json');
    await writeFile(manualPlan, JSON.stringify([{ ...draft[0], target: 'reader:Reader.parse', path: [], fields: ['role', 'start', 'end'] }]));
    execFileSync(python, ['-I', '-B', join(packageDir, 'python/specmill_mutate.py'), '--plan', manualPlan, '--report', mutations], {
      cwd: repoDir, timeout: 60000, windowsHide: true, stdio: 'pipe',
    });
    const impact = cli(['evidence', 'impact', ...common, '--base', baseCommit, '--test-map', map, '--mutations', mutations]);
    const preview = await (await fetch(`${base}/api/v1/changes/${sample.resourceId}/impact`, { headers: owner })).json();
    if (impact.commit !== head || impact.rerunKeys.join() !== 'example' || impact.unmapped.join() !== 'reader.py' ||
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
    const scan = cli(['spec', 'check', '--change', sample.resourceId, '--baseline', baseline.resourceId]);
    if (scan.conditionCount !== 1 || scan.source !== 'baseline') throw new Error('安装包未能核对冻结条件。');
    const captured = cli(['test', 'run', ...common, '--baseline', baseline.resourceId, '--request-id', 'sample-capture',
      '--test-source', 'test_example.py', '--test-map', map, '--python', python,
      '--', python, '-I', '-B', join(packageDir, 'python/specmill_unittest.py'), '{report}', 'test_example']);
    const executions = cli(['run', 'list', '--change', sample.resourceId]).executions;
    const capture = executions.find(row => row.id === captured.resourceId)?.uploadContext?.capture;
    if (executions.length !== 2 || !capture || capture.beforeHead !== head || capture.reportSha256 !== captured.collection.sha256 ||
        captured.summary?.currentPasses !== 1 || captured.summary?.canComplete || captured.summary?.assertions[1]?.status !== 'missing') {
      throw new Error('安装包未正确关联命令运行、提交和断言。');
    }
    log('安装包 CLI 本机测试采集通过。');
  } else log('未提供 SPECMILL_TEST_PYTHON，跳过可选 Python 运行验证。');

  // 8. 静态页面从安装产物可访问
  const page = await fetch(`${base}/`);
  const html = await page.text();
  if (page.status !== 200 || !html.includes('id="root"')) throw new Error('安装产物静态页面不可用');
  log('静态页面从安装产物可访问。');
  if (browser) await verifyBrowser(await realpath(packageDir));
  if (outputDir) {
    await mkdir(outputDir, { recursive: true });
    const output = join(outputDir, packed.filename);
    await writeFile(output, packageBytes, { flag: 'wx' });
    log('已保留本次安装验证使用的文件 ' + output);
  }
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
