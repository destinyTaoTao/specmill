#!/usr/bin/env node
// Smoke-test the portable build by extracting the archive, not the build tree.
import { strict as assert } from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { chromium } from '@playwright/test';

const [file, screenshot] = process.argv.slice(2);
if (process.platform !== 'win32' || !file || process.argv.length > 4) {
  throw Error('用法 npm run verify:windows -- <带校验文件的 Windows ZIP> [看板截图路径]');
}
const zip = await realpath(file);
const digest = async path => createHash('sha256').update(await readFile(path)).digest('hex');
const checksum = await digest(zip);
assert.equal(checksum, (await readFile(zip + '.sha256', 'utf8')).split(' ')[0]);
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const folder = await realpath(await mkdtemp(join(tmpdir(), 'specmill-check-win-')));
const cwd = join(folder, '便携版 test', 'SpecMill-' + version);
const env = { ...process.env, LOCALAPPDATA: join(folder, '个人数据 test') };
const system = join(process.env.SystemRoot, 'System32');
const cmd = join(system, 'cmd.exe');
const options = { cwd, env, windowsHide: true, timeout: 30000, encoding: 'utf8' };
const cli = (...args) => JSON.parse(execFileSync(cmd, ['/d', '/c', 'specmill-cli.cmd', 'task', ...args, '--json'], options));
let child;
let browser;
try {
  execFileSync(join(system, 'WindowsPowerShell/v1.0/powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; " +
    '[IO.Compression.ZipFile]::ExtractToDirectory($env:STUDIO_ZIP,$env:STUDIO_EXTRACT)'],
  { env: { ...env, STUDIO_ZIP: zip, STUDIO_EXTRACT: dirname(cwd) }, windowsHide: true, timeout: 90000 });
  const hashes = (await readFile(join(cwd, 'SHA256SUMS'), 'utf8')).trimEnd().split(/\r?\n/);
  for (const line of hashes) {
    const [, hash, name] = line.match(/^([\da-f]{64})  (.+)$/);
    const path = join(cwd, name);
    assert.equal(relative(cwd, path).replaceAll('\\', '/'), name);
    assert.equal(await digest(path), hash, name);
  }
  // The Windows runtime contains node.exe but not npm. Run the compiled
  // runner against a known fixture with the bundled node.exe and system npm.
  const fixture = join(folder, 'npm test');
  await mkdir(fixture);
  await writeFile(join(fixture, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
  await writeFile(join(fixture, 'ok.test.cjs'), [
    "require('node:test')('example', () => {});",
    "if (process.env.SPECMILL_REPORT) require('node:fs').writeFileSync(process.env.SPECMILL_REPORT, 'verified');",
  ].join('\n'));
  const exe = join(cwd, 'runtime', 'node.exe');
  const probe = [
    "import { testCode } from './app/node_modules/specmill/dist-server/server/studio/testing.js'",
    "import { runLocalTest } from './app/node_modules/specmill/dist-cli/cli/test-run.js'",
    "import { readFile } from 'node:fs/promises'",
    "for (const runner of ['node', 'npm']) {",
    "  const result = await testCode(process.env.CHECK_DIR, 'example', {runner, trusted:true}, new AbortController().signal)",
    "  if (!result.passed) throw Error('Failed test runner: ' + runner)",
    "}",
    "process.chdir(process.env.CHECK_DIR)",
    "const report = await runLocalTest(['npm', 'test'], 15000, true, false, async (file, code) => code + ':' + await readFile(file, 'utf8'))",
    "if (report.collected !== '0:verified') throw Error('CLI npm report missing')",
  ].join('\n');
  execFileSync(exe, ['--input-type=module', '-e', probe], { ...options, env: { ...env, CHECK_DIR: fixture,
    PATH: dirname(exe) + ';' + process.env.PATH } });
  // Only connect if this process successfully acquired the port and produced
  // its own fresh login. Never touch another instance of this app.
  // Exercise the default .cmd path. Route just the OS browser handoff to
  // an isolated headless browser, never to the developer's personal profile.
  const opener = join(folder, 'capture-open.cjs');
  await writeFile(opener, [
    "const cp = require('node:child_process')",
    "const path = require('node:path')",
    "cp.execFile = new Proxy(cp.execFile, {apply(target, self, args) {",
    "  if (path.basename(args[0]).toLowerCase() !== 'explorer.exe') return Reflect.apply(target, self, args)",
    "  if (args[0] !== path.join(process.env.SystemRoot, 'explorer.exe')) throw Error('Unrecognised browser opener')",
    "  process.stdout.write('TEST_OPEN=' + args[1][0] + '\\n')",
    "  args.at(-1)(null)",
    "}})",
    "require('node:module').syncBuiltinESMExports()",
  ].join('\n'));
  const launchEnv = { ...env, NODE_OPTIONS: '--require=' + JSON.stringify(opener.replaceAll('\\', '/')) };
  child = spawn(cmd, ['/d', '/c', 'Open-Workbench.cmd'], { cwd, env: launchEnv, windowsHide: true });
  const { token, start } = await new Promise((resolve, reject) => {
    let text = '';
    const timeout = setTimeout(() => reject(Error('工作台启动超时，请检查本机端口 43147。')), 30000);
    child.once('error', reject);
    child.once('exit', () => { clearTimeout(timeout); reject(Error('启动器已退出。')); });
    child.stdout.setEncoding('utf8').on('data', data => {
      text = (text + data).slice(-4096);
      const match = text.match(/本次登录口令：([0-9a-f]{64})/);
      const link = text.match(/TEST_OPEN=(http:\/\/127\.0\.0\.1:43147\/#start=[0-9a-f]{64})\r?\n/);
      if (match && link) { clearTimeout(timeout); resolve({ token: match[1], start: link[1] }); }
    });
  });
  browser = await chromium.launch({ executablePath: process.env.SPECMILL_TEST_CHROME, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const button = name => page.getByRole('button', { name, exact: true });
  await page.goto(start);
  await button('打开示例项目').waitFor();
  assert.ok(!page.url().includes('#start='));
  const replay = await browser.newPage();
  await replay.goto(start);
  await replay.getByLabel('本次登录口令').fill(token);
  await replay.getByRole('button', { name: '登录', exact: true }).click();
  await replay.getByRole('button', { name: '打开示例项目' }).waitFor();
  await replay.close();
  await button('打开示例项目').click();
  await page.getByRole('heading', { name: '需求看板', level: 1 }).waitFor();
  assert.equal(await page.locator('.local .version').innerText(), 'v' + version, '工作台与安装包版本不一致');
  await page.getByText('订单满 99 元免运费').waitFor();
  if (screenshot) {
    await page.getByText(/示例项目已就绪/).waitFor({ state: 'hidden' });
    await page.screenshot({ path: resolve(screenshot), animations: 'disabled' });
  }
  const board = cli('list');
  assert.equal(board.issues.length, 5);
  const task = board.issues.find(item => item.stage === 'test');
  assert.ok(task, '示例代码未合并');
  await button('去测试').click();
  await page.getByLabel(/我信任/).check();
  await button('运行测试').click();
  await button('发起并行评审').waitFor();
  const fresh = cli('show', '--id', task.id);
  assert.equal(fresh.rounds.at(-1).tests.at(-1).passed, true);
  const note = ['note', '--id', task.id, '--version', String(fresh.version), '--message', 'Verified-CLI-handoff'];
  assert.equal(cli(...note).version, fresh.version + 1);
  assert.equal(cli(...note).version, fresh.version + 1);
  const saved = cli('show', '--id', task.id);
  assert.equal(saved.folder.startsWith(join(env.LOCALAPPDATA, 'SpecMill-Studio', 'studio', 'documents')), true);
  const next = await readFile(join(saved.folder, 'NEXT.md'), 'utf8');
  assert.match(next, /Verified-CLI-handoff/);
  assert.ok(next.includes("& '" + exe.replaceAll("'", "''") + "'"));
  assert.ok(next.includes("' task show --id " + task.id));
  await page.reload();
  await button('全部动态').click();
  await page.getByText('Verified-CLI-handoff', { exact: true }).first().waitFor();
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ version, checksum, verifiedFiles: hashes.length, installed: true, browser: true,
    cli: true, launchLink: 'headless', singleUse: true, example: true, nodeTest: true, npmTest: true, markdown: true, detected: board.agents }));
} finally {
  await browser?.close();
  if (child?.pid && child.exitCode === null) {
    execFileSync(join(system, 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 10000 });
  }
  const path = await realpath(folder);
  const ancestor = await realpath(tmpdir());
  if (dirname(path) === ancestor && /^specmill-check-win-[a-z0-9]+$/i.test(relative(ancestor, path))) {
    await rm(path, { recursive: true, force: true, maxRetries: 6 });
  }
}
