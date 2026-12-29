import { execFile, spawn } from 'node:child_process';
import { join } from 'node:path';
import { testReport } from './test-reports.js';
import { type TestResult } from '../../shared/studio.js';
import { testCommands } from '../../shared/studio-checks.js';
import { installedNpm } from '../../shared/npm.js';
import { minimalEnvironment } from './git.js';
import { mavenLaunch, readSurefire, watchSurefire, type MavenProgress } from './maven.js';
import { field, requireThat, StudioError, type Input } from './validation.js';

const commands = {
  node: { command: testCommands.node, file: process.execPath, args: ['--test', '--test-reporter=tap'] },
  python: { command: testCommands.python, file: process.platform === 'win32' ? 'python' : 'python3', args: ['-B', '-m', 'unittest', 'discover', '-v'] },
  npm: { command: testCommands.npm, file: process.platform === 'win32' ? process.execPath : 'npm', args: ['--silent', 'test'] },
};
function npmEntry() {
  const entry = installedNpm();
  requireThat(entry, 'NO_NPM', '没有找到 npm。请安装本机 Node.js 和 npm，或改为手动验证。');
  return entry;
}
export function testConfig(data: Input) {
  const runner = field(data.runner, '测试方式', 16);
  if (runner === 'manual') {
    requireThat(typeof data.passed === 'boolean', 'NO_RESULT', '请明确记录测试结果。', 400);
    return { manual: true, command: field(data.command, '测试步骤', 500), output: field(data.output, '运行结果', 12000),
      passed: data.passed } as const;
  }
  requireThat((runner === 'maven' || Object.hasOwn(commands, runner)) && data.trusted === true, 'NEED_TRUST',
    '测试会在本机执行项目代码。请选择测试方式并确认信任当前改动。', 400);
  if (runner === 'maven') return { manual: false, command: testCommands.maven, runner } as const;
  const key = runner as keyof typeof commands;
  return { manual: false, ...commands[key], runner: key } as const;
}

export async function testCode(dir: string, target: string, data: Input, signal: AbortSignal, progress?: MavenProgress): Promise<TestResult> {
  return execute(dir, target, testConfig(data), signal, progress);
}

// Deliberately separate from testConfig: no request, command text or
// project path can add selectors to the current version's regression.
export function compareClasses(dir: string, target: string, suites: string[], signal: AbortSignal) {
  return execute(dir, target, { runner: 'maven', manual: false, command: testCommands.maven }, signal, undefined, suites);
}

async function execute(dir: string, target: string, config: ReturnType<typeof testConfig>, signal: AbortSignal,
  progress?: MavenProgress, compare?: string[]): Promise<TestResult> {
  const command = compare ? 'mvn -Dtest=' + compare.join(',') + ' test' : config.command;
  if (config.manual) return { target, command, passed: config.passed, output: config.output, source: 'manual', at: new Date().toISOString() };
  signal.throwIfAborted();
  const launch = config.runner === 'maven' ? mavenLaunch(dir, compare && { compare }) : {
    file: config.file, suffix: undefined,
    args: config.runner === 'npm' && process.platform === 'win32' ? [npmEntry(), ...config.args] : config.args,
    env: { ...minimalEnvironment(), CI: 'true', FORCE_COLOR: '0', PYTHONIOENCODING: 'utf-8' },
  };
  const minutes = launch.suffix ? 10 : 3;
  const start = performance.now();
  const watch = launch.suffix && progress?.files.length ? watchSurefire(dir, launch.suffix, signal, progress) : undefined;
  const result = await runLocal(dir, launch, signal, minutes, config.runner === 'maven', watch?.append).finally(watch?.close);
  const { status, timedOut } = result;
  let { output } = result;
  const report = launch.suffix ? (timedOut ? undefined : await readSurefire(dir, launch.suffix, output, signal)) :
    testReport(config.runner, output);
  const passed = !timedOut && status === 0 && !!report?.passed && !report.failed;
  const unverified = !passed && !timedOut && status === 0 && !report?.failed;
  if (timedOut) output += '\n测试超过 ' + minutes + ' 分钟，请手动运行并记录结果。';
  else if (unverified && launch.suffix) output += '\n未能核对本次 Surefire XML 和 Maven 汇总。请检查是否跳过测试、关闭了报告或修改了报告目录。';
  else if (unverified) output += '\n没有识别到实际通过的用例。请检查测试入口，其他测试框架可手动验证。';
  const feedback = watch?.finish(report);
  return { target, command, passed, source: 'runner', at: new Date().toISOString(), report, unverified,
    durationMs: Math.round(performance.now() - start), ...(feedback && { feedback }),
    output: ('退出码 ' + (status ?? '未知') + '\n' + (output.length > 16000 ? '…仅保留最后一段输出。\n' : '') + output.slice(-16000)).trim() };
}

export async function formatJava(dir: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const { status, timedOut } = await runLocal(dir, mavenLaunch(dir, 'format'), signal, 2, true);
  requireThat(!timedOut && status === 0, 'FORMAT_FAILED', timedOut ?
    '整理 Java 格式超时，请分步处理。' : '离线整理 Java 格式失败，请核对本地 Maven 插件。');
}

type Launch = { file: string; args: string[]; env: NodeJS.ProcessEnv };
async function runLocal(dir: string, launch: Launch, signal: AbortSignal, minutes: number, maven: boolean,
  observe?: (chunk: string) => void) {
  signal.throwIfAborted();
  const child = spawn(launch.file, launch.args, {
    cwd: dir, detached: process.platform !== 'win32', windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'],
    env: launch.env, windowsVerbatimArguments: maven && process.platform === 'win32',
  });
  let output = '';
  const append = (chunk: string) => { output = (output + chunk).slice(-1024 * 1024); };
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', append);
  if (observe) child.stdout.on('data', observe);
  const timeout = AbortSignal.timeout(minutes * 60000);
  const stop = AbortSignal.any([signal, timeout]);
  const kill = () => {
    if (!child.pid || child.exitCode !== null) return;
    if (process.platform === 'win32') {
      execFile(join(process.env.SystemRoot!, 'System32/taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
        { windowsHide: true, timeout: 4000 }, error => { if (error) child.kill('SIGKILL'); });
    } else {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
    }
  };
  stop.addEventListener('abort', kill, { once: true });
  try {
    const status = await new Promise<number | null>((resolve, reject) => {
      child.once('error', () => reject(new StudioError('TEST_START', '无法启动测试，请检查本机运行环境。')));
      child.once('close', resolve);
    });
    signal.throwIfAborted();
    return { status, timedOut: timeout.aborted, output };
  } finally { stop.removeEventListener('abort', kill); }
}
