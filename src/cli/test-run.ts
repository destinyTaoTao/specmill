import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdtemp, realpath, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { installedNpm } from '../shared/npm.js';
import { testRunners, type TestCommand } from '../shared/test-run.js';
import { CliError } from './error.js';

export function describeTest(argv: string[]): TestCommand {
  if (!argv[0]?.trim() || argv[0].includes('{report}')) throw new CliError('INVALID_ARGUMENT', '请在 -- 后明确指定本机测试程序和参数。', 2);
  const name = basename(argv[0]).toLowerCase().replace(/\.(exe|cmd)$/, '');
  return {
    runner: testRunners.find(item => item === name) ?? 'other',
    commandSha256: createHash('sha256').update(JSON.stringify(argv)).digest('hex'),
    nodeVersion: process.version, platform: process.platform + '-' + process.arch,
  };
}

// Start the requested executable directly. In particular, never join user arguments into a cmd.exe string.
function launch([program, ...args]: string[], report: string, json: boolean) {
  if (program === 'node') program = process.execPath;
  if (process.platform === 'win32' && /^(npm|npm\.cmd)$/i.test(program)) {
    const npm = installedNpm();
    if (!npm) throw new CliError('INVALID_ARGUMENT', '没有找到 npm，请安装 Node.js 和 npm 后重试。', 2);
    args.unshift(npm);
    program = process.execPath;
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(SPECMILL_|GIT_)/i.test(key)));
  return spawn(program, args.map(arg => arg.replaceAll('{report}', () => report)), {
    shell: false, windowsHide: true, detached: process.platform !== 'win32',
    stdio: json ? 'ignore' : ['ignore', 2, 2],
    env: { ...env, SPECMILL_REPORT: report, PLAYWRIGHT_JSON_OUTPUT_FILE: report },
  });
}

function stop(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    const result = spawnSync(taskkill, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
    if (result.status !== 0) child.kill('SIGKILL');
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
  }
}

async function waitForTest(child: ChildProcess, timeout: number) {
  let interrupted: 'TEST_TIMEOUT' | 'TEST_INTERRUPTED' | undefined;
  const cancel = () => { interrupted ??= 'TEST_INTERRUPTED'; stop(child); };
  const timer = setTimeout(() => { interrupted = 'TEST_TIMEOUT'; stop(child); }, timeout);
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', resolve);
    }).catch(() => { throw new CliError('TEST_LAUNCH_FAILED', '无法启动本机测试程序，请检查路径和权限。', 6); });
    if (interrupted || code === null || code < 0) throw new CliError(interrupted ?? 'TEST_INTERRUPTED', '测试超时或被中断，未采集报告。', 5);
    return String(code);
  } finally {
    clearTimeout(timer);
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
  }
}

export async function runLocalTest<T>(argv: string[], timeout: number, json: boolean, xml: boolean,
  collect: (report: string, exitStatus: string) => Promise<T>) {
  const temp = await realpath(tmpdir());
  const location = relative(await realpath(process.cwd()), temp);
  if (location !== '..' && !location.startsWith('..' + sep) && !isAbsolute(location)) {
    throw new CliError('INVALID_TEST_TEMP', '请将临时目录设置在工作区外。', 2);
  }
  const dir = await mkdtemp(join(temp, 'specmill-test-'));
  const report = join(dir, xml ? 'report.xml' : 'report.json');
  try {
    const start = performance.now();
    const exitStatus = await waitForTest(launch(argv, report, json), timeout);
    const durationMs = Math.round(performance.now() - start);
    const file = await lstat(report).catch(() => undefined);
    if (!file?.isFile() || file.nlink !== 1 || await realpath(dir) !== dir) {
      throw new CliError('TEST_REPORT_MISSING', '未生成本次运行的独立报告。请用 {report} 指定输出文件或让测试写入 SPECMILL_REPORT。', 5);
    }
    return { collected: await collect(report, exitStatus), durationMs };
  } finally {
    // The child may have created additional files. Only remove our own report in the original directory.
    if (await realpath(dir).catch(() => '') === dir) {
      await unlink(report).catch(() => undefined);
      await rmdir(dir).catch(() => undefined);
    }
  }
}
