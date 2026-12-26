import { execFile, spawn } from 'node:child_process';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { type TestResult } from '../../shared/studio.js';
import { installedNpm } from '../../shared/npm.js';
import { minimalEnvironment } from './git.js';
import { field, requireThat, StudioError, type Input } from './validation.js';

const commands = {
  node: { command: 'node --test', file: process.execPath, args: ['--test', '--test-reporter=tap'] },
  python: { command: 'python -B -m unittest discover', file: process.platform === 'win32' ? 'python' : 'python3', args: ['-B', '-m', 'unittest', 'discover'] },
  npm: { command: 'npm test', file: process.platform === 'win32' ? process.execPath : 'npm', args: ['--silent', 'test'] },
};
function npmEntry() {
  const entry = installedNpm();
  requireThat(entry, 'NO_NPM', '没有找到 npm。请安装本机 Node.js 和 npm，或改为手动验证。');
  return entry;
}
function passedTests(runner: string, output: string) {
  const text = stripVTControlCharacters(output);
  if (runner === 'python') {
    const summary = /^Ran (\d+) tests? in [^\r\n]+\s+OK(?: \(([^)]*)\))?\s*$/m.exec(text);
    if (!summary) return false;
    const skipped = Number(/\bskipped=(\d+)/.exec(summary[2])?.[1] ?? 0);
    const expected = Number(/\bexpected failures=(\d+)/.exec(summary[2])?.[1] ?? 0);
    return Number(summary[1]) > skipped + expected;
  }
  if (/^(?:#|ℹ) pass [1-9]\d*\s*$/m.test(text)) return true;
  if (runner === 'node' || /\bno tests? (?:found|specified)\b/i.test(text)) return false;
  // Node TAP, Jest, Vitest, Mocha and common pass-count summaries. An empty
  // script or an unrecognised runner can be recorded as a manual check.
  return /(?:^|\s)[1-9]\d*\s+(?:tests?\s+)?(?:passed|passing)\b/im.test(text) ||
    /^\s*#\s+pass\s+[1-9]\d*\b/im.test(text);
}
export function testConfig(data: Input) {
  const runner = field(data.runner, '测试方式', 16);
  if (runner === 'manual') {
    requireThat(typeof data.passed === 'boolean', 'NO_RESULT', '请明确记录测试结果。', 400);
    return { manual: true, command: field(data.command, '测试步骤', 500), output: field(data.output, '运行结果', 12000),
      passed: data.passed } as const;
  }
  requireThat(Object.hasOwn(commands, runner) && data.trusted === true, 'NEED_TRUST',
    '测试会在本机执行项目代码。请选择测试方式并确认信任当前改动。', 400);
  return { manual: false, ...commands[runner as keyof typeof commands], runner } as const;
}

export async function testCode(dir: string, target: string, data: Input, signal: AbortSignal): Promise<TestResult> {
  const config = testConfig(data);
  const { command } = config;
  if (config.manual) return { target, command, passed: config.passed, output: config.output, source: 'manual', at: new Date().toISOString() };
  signal.throwIfAborted();
  const args = config.runner === 'npm' && process.platform === 'win32' ? [npmEntry(), ...config.args] : config.args;
  const child = spawn(config.file, args, {
    cwd: dir, detached: process.platform !== 'win32', windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...minimalEnvironment(), CI: 'true', FORCE_COLOR: '0', PYTHONIOENCODING: 'utf-8' },
  });
  let output = '';
  const append = (chunk: string) => { output = (output + chunk).slice(-16000); };
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', append);
  const timeout = AbortSignal.timeout(180000);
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
    const empty = !passedTests(config.runner, output);
    if (timeout.aborted) append('\n测试超过 3 分钟，请手动运行并记录结果。');
    else if (empty && status === 0) append('\n没有识别到实际通过的用例。请检查测试入口，其他测试框架可手动验证。');
    return { target, command, passed: !timeout.aborted && status === 0 && !empty, source: 'runner', at: new Date().toISOString(),
      output: ('退出码 ' + (status ?? '未知') + '\n' + output).trim() };
  } finally { stop.removeEventListener('abort', kill); }
}
