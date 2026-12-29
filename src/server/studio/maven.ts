import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify, stripVTControlCharacters } from 'node:util';
import type { TestCase, TestFeedback, TestReport } from '../../shared/studio.js';
import { caseId } from '../../shared/studio-checks.js';
import { minimalEnvironment } from './git.js';
import { inside } from './paths.js';
import { requireThat, StudioError } from './validation.js';

const windows = process.platform === 'win32';
const helper = fileURLToPath(new URL('../../../java/Surefire.java', import.meta.url));
const run = promisify(execFile);

// Search only absolute system tool directories, never the project, its wrapper
// or a PATH entry relative to the directory under test.
function executable(dir: string, home: string | undefined, name: string) {
  const paths = [...(home && isAbsolute(home) ? [join(home, 'bin')] : []), ...(process.env.PATH ?? '').split(delimiter)];
  return paths.filter(isAbsolute).map(path => join(path, name)).find(file => {
    try {
      return statSync(file, { throwIfNoEntry: false })?.isFile() && !inside(dir, file) && !inside(dir, realpathSync.native(file));
    } catch { return false; }
  });
}
function java(dir: string) {
  const file = executable(dir, process.env.JAVA_HOME, windows ? 'java.exe' : 'java');
  requireThat(file, 'NO_JAVA', '请安装 JDK 11 或更高版本，检查 JAVA_HOME 后重启工作台。');
  return file;
}

export function safeClasses(suites: string[]) {
  return suites.length > 0 && suites.length <= 8 && suites.join(',').length <= 768 &&
    suites.every(s => /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(s));
}

export function mavenLaunch(dir: string, mode: 'test' | 'format' | { compare: string[] } = 'test') {
  requireThat(lstatSync(join(dir, 'pom.xml'), { throwIfNoEntry: false })?.isFile(),
    'NO_POM', '没有找到根目录下的 pom.xml，请选择其他测试方式。');
  const mvn = executable(dir, process.env.MAVEN_HOME, windows ? 'mvn.cmd' : 'mvn');
  requireThat(mvn && (!windows || !/["%\r\n]/.test(mvn)), 'NO_MAVEN', '找不到 Maven，请检查 MAVEN_HOME 或 PATH，重启工作台后再试。');
  const javaBin = java(dir);
  const env = {
    ...minimalEnvironment(), MAVEN_SKIP_RC: '1', MAVEN_BASEDIR: dir, CI: 'true',
    ...(process.env.JAVA_HOME && javaBin === join(process.env.JAVA_HOME, 'bin', windows ? 'java.exe' : 'java')
      ? { JAVA_HOME: process.env.JAVA_HOME } : {}),
  };
  // Surefire tags both the filename and class names. This run must never
  // consume an older report, even after a failed build or -DskipTests.
  const suffix = mode !== 'format' ? 'sm' + randomUUID().replaceAll('-', '') : undefined;
  const filter: string[] = [];
  if (typeof mode === 'object') {
    requireThat(safeClasses(mode.compare), 'INVALID_TEST_SCOPE', '旧版对照的测试类无效。');
    filter.push('-Dtest=' + mode.compare.join(','));
  }
  const args = suffix ? ['-B', '-ntp', '-Dsurefire.reportNameSuffix=' + suffix, ...filter, 'test']
    : ['-o', '-B', '-ntp', 'spring-javaformat:apply'];
  if (!windows) return { file: mvn, args, suffix, env };
  // .cmd requires cmd.exe. Only the quoted system path, fixed flags and
  // validated Java identifiers enter the command. The cwd is a spawn option.
  return { file: join(process.env.SystemRoot!, 'System32', 'cmd.exe'), suffix, env,
    args: ['/d', '/v:off', '/s', '/c', '""' + mvn + '" ' + args.join(' ') + '"'] };
}

function totals(log: string) {
  const result = { total: 0, failed: 0, errors: 0, skipped: 0 };
  const output = stripVTControlCharacters(log).replaceAll('\r', '');
  for (const row of output.matchAll(/^\[(?:INFO|WARNING|ERROR)\] Tests run: (\d+), Failures: (\d+), Errors: (\d+), Skipped: (\d+)(?:, Flakes: 0)? *$/gm)) {
    result.total += Number(row[1]);
    result.failed += Number(row[2]) + Number(row[3]);
    result.errors += Number(row[3]);
    result.skipped += Number(row[4]);
  }
  return result;
}

export async function readSurefire(dir: string, suffix: string, log: string, signal: AbortSignal): Promise<TestReport | undefined> {
  signal.throwIfAborted();
  const summary = totals(log);
  if (!summary.total || summary.total > 5000) return;
  const report = await xmlReport(dir, suffix, signal);
  const cases = report?.cases;
  // Cross-check reactor totals. Missing a module, a truncated log or a
  // missing XML file must not turn a partial set of reports into evidence.
  if (!report || !cases || cases.length !== summary.total || report.failed !== summary.failed || report.skipped !== summary.skipped ||
    cases.filter(c => c.failureKind === 'error').length !== summary.errors) return;
  return report;
}

async function xmlReport(dir: string, suffix: string, signal: AbortSignal, preview: string[] = []): Promise<TestReport | undefined> {
  const runtime = java(dir);
  const cwd = dirname(helper);
  let stdout: string;
  try {
    // Keep the source launcher outside the tested checkout with a clean
    // classpath. The helper ignores system properties and test output in XML.
    ({ stdout } = await run(runtime, ['-Xmx96m', '-Dfile.encoding=UTF-8', '-cp', cwd, '--source', '11', helper, dir, suffix, ...preview],
      { cwd, env: minimalEnvironment(), timeout: 30000, signal, windowsHide: true, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }));
  } catch (error) {
    signal.throwIfAborted();
    if ((error as { code?: unknown }).code === 2) return;
    throw new StudioError('JUNIT_READER', '无法解析 Surefire 报告，请检查本机 JDK 11 以上版本，或改为手动验证。');
  }
  const cases: TestCase[] = [];
  const report: TestReport = { passed: 0, failed: 0, skipped: 0, todo: 0, expected: 0, cases };
  for (const line of stdout.trimEnd().split(/\r?\n/)) {
    const [status, owner, title, position, time, outer] = line.split('\t');
    if (!owner || !title) return;
    const suite = Buffer.from(owner, 'base64').toString('utf8');
    const name = Buffer.from(title, 'base64').toString('utf8');
    if ([suite, name].some(text => !text.trim() || /[\p{Cc}\p{Cf}]/u.test(text))) return;
    const outerSuite = outer && Buffer.from(outer, 'base64').toString('utf8');
    if (outerSuite && !suite.startsWith(outerSuite + '$')) return;
    const identity = { name, suite, ...(outerSuite && { outerSuite }) };
    const durationMs = Number(time);
    if (durationMs > (report.slowest?.durationMs ?? 0)) report.slowest = { suite: outerSuite || suite, durationMs };
    if (status === 'passed' || status === 'skipped') {
      report[status]++;
      cases.push({ ...identity, status });
    } else if (status === 'assertion' || status === 'failure' || status === 'error') {
      report.failed++;
      cases.push({ ...identity, status: 'failed', failureKind: status, ...(Number(position) && { line: Number(position) }) });
    } else return;
  }
  return report;
}

// Standard Maven source layout only. No project-supplied paths are opened,
// and the module is part of every match, even for identical Java packages.
export function javaSource(path: string) {
  const match = /^((?:[\w-][\w.-]*\/)*)src\/(main|test)\/java\/((?:[A-Za-z_]\w*\/)*[A-Za-z_]\w*)\.java$/.exec(path);
  if (!match) return;
  const module = match[1].slice(0, -1);
  const suite = (module && module + ':') + match[3].replaceAll('/', '.');
  return { module, suite, test: match[2] === 'test' };
}

export type MavenProgress = { files: string[]; update: (feedback: TestFeedback) => void };
export function watchSurefire(dir: string, suffix: string, signal: AbortSignal, progress: MavenProgress) {
  const start = performance.now();
  const stop = new AbortController();
  const active = AbortSignal.any([signal, stop.signal]);
  const sources = progress.files.flatMap(file => javaSource(file) ?? []);
  const direct = sources.filter(s => s.test).map(s => s.suite);
  const suites = new Set((direct.length ? direct : sources.flatMap(s => [s.suite + 'Test', s.suite + 'Tests']))
    .filter(suite => suite.length <= 500).slice(0, 32));
  const waiting = new Set([...suites].map(s => s.split(':').at(-1)));
  let partial = '', reading = false, pending = false, attempts = 0;
  let timer: NodeJS.Timeout | undefined;
  let shown: { data: TestFeedback; cases: TestCase[] } | undefined;

  // Console lines only wake the reader. Restrict the snapshot by class and
  // module so an unrelated XML file still being written can't suppress it.
  async function snapshot() {
    const xml = await xmlReport(dir, suffix, active, [...suites]);
    const cases = xml?.cases?.filter(c => c.suite && suites.has(c.outerSuite ?? c.suite));
    if (!cases?.length || active.aborted || new Set(cases.map(caseId)).size !== cases.length) return;
    const failure = cases.find(c => c.status === 'failed');
    const data: TestFeedback = { elapsedMs: Math.round(performance.now() - start),
      ...(shown && { firstMs: shown.data.elapsedMs }),
      suites: [...new Set(cases.map(c => c.outerSuite ?? c.suite!))].sort(),
      passed: cases.filter(c => c.status === 'passed').length, failed: cases.filter(c => c.status === 'failed').length,
      skipped: cases.filter(c => c.status === 'skipped').length, ...(failure && { failure }) };
    if (shown && (shown.data.failed > data.failed || data.suites.length <= shown.data.suites.length)) return;
    progress.update(data);
    shown = { data, cases };
  }
  // At most one follow-up if another affected class finishes later. Never
  // overlap readers or let optional preview errors affect the final parse.
  function inspect() {
    clearTimeout(timer);
    if (active.aborted || attempts >= 2 || shown?.data.suites.length === suites.size) return;
    if (reading) { pending = true; return; }
    reading = true;
    attempts++;
    void snapshot().catch(() => undefined).finally(() => {
      reading = false;
      if (pending) { pending = false; inspect(); }
    });
  }
  function close() {
    clearTimeout(timer);
    stop.abort();
  }
  return {
    close,
    append(chunk: string) {
      if (active.aborted || attempts >= 2 || !waiting.size) return;
      const lines = (partial + chunk).split('\n');
      partial = lines.pop()!.slice(-1024);
      for (const line of lines) {
        const row = /^\[(?:INFO|WARNING|ERROR)\] Tests run: \d+, Failures: (\d+), Errors: (\d+), Skipped: \d+, .* -- in ([\w.]+)$/
          .exec(stripVTControlCharacters(line).trimEnd());
        if (!row || !waiting.delete(row[3])) continue;
        if (Number(row[1]) || Number(row[2]) || !waiting.size) { inspect(); continue; }
        // Give adjacent suites a chance to finish, but don't depend on every
        // changed Java source being an executable test class.
        timer ??= setTimeout(inspect, 2000);
      }
    },
    finish(report?: TestReport) {
      close();
      if (!shown || !report?.cases || signal.aborted) return;
      const expected = new Set(shown.data.suites);
      const rows = report.cases.filter(c => c.suite && expected.has(c.outerSuite ?? c.suite));
      const final = new Map(rows.map(c => [caseId(c), c]));
      if (rows.length === shown.cases.length && shown.cases.every(c => {
        const item = final.get(caseId(c));
        return item?.status === c.status && item.outerSuite === c.outerSuite && item.failureKind === c.failureKind && item.line === c.line;
      })) return shown.data;
    },
  };
}
