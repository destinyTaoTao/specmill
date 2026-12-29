import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { testCode, testConfig } from '../../src/server/studio/testing.js';
import { mavenLaunch, readSurefire, watchSurefire } from '../../src/server/studio/maven.js';
import { formatFiles } from '../../src/server/studio/flow.js';
import { duration, executionTiming, failureLocation, frame } from '../../src/shared/studio-diagnostics.js';
import { coverage, pendingFailures, regressionGaps, repairHint, testsReady } from '../../src/shared/studio-checks.js';
import { reviewEvidence } from '../../src/shared/studio-handoff.js';
import { comparisonComplete, comparisonState, comparisonSummary } from '../../src/shared/studio-comparison.js';
import { failedImplementation, formattingRepair } from '../../src/shared/studio-assignment.js';
import { comparisonScope, finishComparison, startComparison } from '../../src/server/studio/comparison.js';
import { checkTestSelection, javaMarkers, linkEvidence, recordTest } from '../../src/server/studio/evidence.js';
import { attentionFor, nextStep, type TestCase, type TestResult, type Ticket } from '../../src/shared/studio.js';

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'specmill-maven-')); });
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
});

it('only runs Maven explicitly on a trusted project with a real root POM', async () => {
  expect(() => testConfig({ runner: 'maven' })).toThrow(/信任/);
  expect(() => testConfig({ runner: 'maven', trusted: 'true' })).toThrow();
  expect(() => testConfig({ runner: 'mvn test', trusted: true })).toThrow();
  const config = testConfig({ runner: 'maven', trusted: true, command: 'other', args: ['deploy'] });
  expect(config).toMatchObject({ command: 'mvn test', runner: 'maven', manual: false });
  const run = () => testCode(root, 'target', { runner: 'maven', trusted: true }, new AbortController().signal);
  await expect(run()).rejects.toMatchObject({ code: 'NO_POM' });
  await mkdir(join(root, 'pom.xml'));
  await expect(run()).rejects.toMatchObject({ code: 'NO_POM' });
});

it('never falls back to an executable or wrapper supplied by the checkout', async () => {
  await writeFile(join(root, 'pom.xml'), '<project/>');
  const signal = AbortSignal.abort();
  await expect(testCode(root, 'target', { runner: 'maven', trusted: true }, signal)).rejects.toMatchObject({ name: 'AbortError' });
  for (const binary of ['mvn', 'mvn.cmd', 'mvnw', 'mvnw.cmd']) await writeFile(join(root, binary), 'not trusted');
  vi.stubEnv('PATH', '.');
  vi.stubEnv('MAVEN_HOME', '');
  expect(() => mavenLaunch(root)).toThrow(/Maven/);
  vi.stubEnv('PATH', root);
  expect(() => mavenLaunch(root)).toThrow(/Maven/);
});

const suffix = 'sm0312ab';
const suite = (rows: string, counts: string) => '<testsuite name="shop.OrderTest(' + suffix + ')" ' + counts + '>' + rows + '</testsuite>';
const row = (name: string, body = '') => '<testcase classname="shop.OrderTest(' + suffix + ')" name="' + name + '">' + body + '</testcase>';
const good = suite(row('s001v2c1_ok') + row('订单 &amp; tax', '<skipped/>'), 'tests="2" failures="0" errors="0" skipped="1"');
async function report(module: string, content: string, tail = suffix) {
  const dir = join(root, module, 'target', 'surefire-reports');
  await mkdir(dir, { recursive: true });
  await writeFile(join(root, module, 'pom.xml'), '<project/>');
  await writeFile(join(dir, 'TEST-shop.OrderTest-' + tail + '.xml'), content);
}
const read = (log: string) => readSurefire(root, suffix, log, new AbortController().signal);

it('keeps nested Surefire identities under the exact XML suite for preview, line numbers and timing', async () => {
  const child = row('duplicate', '<failure type="java.lang.AssertionError">\n at shop.OrderTest$Edit.duplicate(OrderTest.java:47)</failure>')
    .replace('OrderTest(', 'OrderTest$Edit(');
  const content = suite(child + row('duplicate') + row('blank', '<skipped/>').replace('OrderTest(', 'OrderTest$Add$Empty('),
    'time="1.234" tests="3" failures="1" errors="0" skipped="1"');
  await report('api', content);
  const updates: unknown[] = [];
  const preview = watchSurefire(root, suffix, new AbortController().signal, {
    files: ['api/src/test/java/shop/OrderTest.java'], update: data => updates.push(data),
  });
  const log = '[ERROR] Tests run: 3, Failures: 1, Errors: 0, Skipped: 1';
  preview.append(log + ', Time elapsed: 1.234 s <<< FAILURE! -- in shop.OrderTest\n');
  await vi.waitFor(() => expect(updates).toHaveLength(1), { timeout: 12000 });
  const reportAll = await read(log);
  expect(preview.finish(reportAll)).toEqual(updates[0]);
  expect(updates[0]).toMatchObject({ suites: ['api:shop.OrderTest'], passed: 1, failed: 1, skipped: 1,
    failure: { name: 'duplicate', suite: 'api:shop.OrderTest$Edit', outerSuite: 'api:shop.OrderTest', line: 47 } });
  expect(reportAll?.slowest).toEqual({ suite: 'api:shop.OrderTest', durationMs: 1234 });
  expect(frame(reportAll!.cases![0])).toBe('断言失败 · OrderTest.java:47');
  expect(reportAll?.cases?.[2]).toMatchObject({ suite: 'api:shop.OrderTest$Add$Empty', outerSuite: 'api:shop.OrderTest' });
  await report('api', content.replaceAll('OrderTest$Edit', 'OtherTests$Edit'));
  const unrelated = await read(log);
  expect(unrelated?.cases?.[0]).not.toHaveProperty('outerSuite');
  expect(unrelated?.cases?.[0]).not.toHaveProperty('line');
}, 30000);

it('previews completed changed suites only, without supplying a test result or accepting an incomplete final run', async () => {
  const controller = new AbortController();
  await report('api', good);
  await report('other', good);
  await report('api', '<invalid/>', 'stale');
  const messages: unknown[] = [];
  const preview = watchSurefire(root, suffix, controller.signal, {
    files: ['api/src/test/java/shop/OrderTest.java'], update: data => messages.push(data),
  });
  const info = '[WARNING] Tests run: 2, Failures: 0, Errors: 0, Skipped: 1, Time elapsed: 0.1 s -- in ';
  preview.append(info + 'shop.DifferentTest\n');
  preview.append('\x1b[0m' + info + 'shop.Or');
  expect(messages).toHaveLength(0);
  preview.append('derTest\r\n');
  await vi.waitFor(() => expect(messages).toHaveLength(1), { timeout: 12000 });
  expect(messages[0]).toEqual({ elapsedMs: expect.any(Number), passed: 1, failed: 0, skipped: 1, suites: ['api:shop.OrderTest'] });
  expect(await read('[INFO] Tests run: 5, Failures: 0, Errors: 0, Skipped: 2')).toBeUndefined();
  expect(preview.finish(undefined)).toBeUndefined();
  preview.append(info + 'shop.OrderTest\n');
  expect(messages).toHaveLength(1);
});

it('reports a failed companion test early and retains timing only when the final XML agrees', async () => {
  const failure = row('reject', '<failure type="java.lang.AssertionError">secret\n at shop.OrderTest.reject(OrderTest.java:36)</failure>');
  await report('', suite(failure, 'tests="1" failures="1" errors="0" skipped="0"'));
  const messages: unknown[] = [];
  const observe = () => watchSurefire(root, suffix, new AbortController().signal, {
    files: ['src/main/java/shop/Order.java'], update: data => messages.push(data),
  });
  const info = '[ERROR] Tests run: 1, Failures: 1, Errors: 0, Skipped: 0';
  const line = info + ', Time elapsed: 0.01 s <<< FAILURE! -- in shop.OrderTest\n';
  const preview = observe();
  preview.append(line.repeat(3));
  await vi.waitFor(() => expect(messages).toHaveLength(1), { timeout: 12000 });
  expect(messages[0]).toMatchObject({ failed: 1, suites: ['shop.OrderTest'],
    failure: { name: 'reject', line: 36, failureKind: 'assertion' } });
  expect(JSON.stringify(messages)).not.toMatch(/secret|output|target|report/);
  expect(preview.finish(await read(info))).toEqual(messages[0]);
  const changed = observe();
  changed.append(line);
  await vi.waitFor(() => expect(messages).toHaveLength(2), { timeout: 12000 });
  await report('', good);
  expect(changed.finish(await read(summary))).toBeUndefined();
});

it('promotes a late failure after an early green suite and never reads an unrelated half-written report for preview', async () => {
  await report('', good);
  await report('other', '<incomplete>');
  const updates: unknown[] = [];
  const preview = watchSurefire(root, suffix, new AbortController().signal, {
    files: ['src/test/java/shop/OrderTest.java', 'src/test/java/shop/CartTest.java'], update: data => updates.push(data),
  });
  preview.append('[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 1, Time elapsed: 0.1 s -- in shop.OrderTest\n');
  await vi.waitFor(() => expect(updates).toHaveLength(1), { timeout: 8500 });
  expect(updates[0]).toMatchObject({ passed: 1, failed: 0, skipped: 1 });
  const bad = suite(row('cart', '<failure type="java.lang.AssertionError"/>'), 'tests="1" failures="1" errors="0" skipped="0"');
  await writeFile(join(root, 'target', 'surefire-reports', 'TEST-shop.CartTest-' + suffix + '.xml'), bad.replaceAll('OrderTest', 'CartTest'));
  const info = '[ERROR] Tests run: 1, Failures: 1, Errors: 0, Skipped: 0';
  preview.append(info + ', Time elapsed: 4 s <<< FAILURE! -- in shop.CartTest\n');
  await vi.waitFor(() => expect(updates).toHaveLength(2), { timeout: 8500 });
  expect(updates[1]).toMatchObject({ passed: 1, failed: 1, firstMs: (updates[0] as { elapsedMs: number }).elapsedMs,
    suites: ['shop.CartTest', 'shop.OrderTest'], failure: { name: 'cart' } });
  await report('other', good);
  expect(preview.finish(await read(summary.repeat(2) + info))).toEqual(updates[1]);
}, 30000);

it('stops a pending preview and ignores a stale or unsafe path, even if the console claims success', async () => {
  await report('', good, 'previous');
  const controller = new AbortController();
  const update = vi.fn();
  const line = '[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 1, Time elapsed: 0.1 s -- in shop.OrderTest\n';
  const aborted = watchSurefire(root, suffix, controller.signal, { files: ['src/test/java/shop/OrderTest.java'], update });
  aborted.append(line);
  controller.abort();
  const stale = watchSurefire(root, suffix, new AbortController().signal, {
    files: ['../src/test/java/shop/OrderTest.java', 'src/test/java/shop/OrderTest.java'], update,
  });
  stale.append(line);
  expect(stale.finish(await read(summary))).toBeUndefined();
  expect(aborted.finish(undefined)).toBeUndefined();
  expect(update).not.toHaveBeenCalled();
});
const summary = '[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 1\n';

it('locates only an exact, unambiguous Surefire test frame without copying the exception or trusting its path', async () => {
  const stack = (method: string, position: string) => '\n\tat shop.OrderTest.' + method + '(' + position + ')';
  await report('orders', suite(
    row('reject', '<failure type="java.lang.AssertionError">private detail' + stack('helper', 'OrderTest.java:9') +
      stack('reject', 'OrderTest.java:42') + '</failure>') +
    row('other', '<error>' + stack('other', '../OrderTest.java:17') + '</error>') +
    row('recursive', '<error>' + stack('recursive', 'OrderTest.java:2') + stack('recursive', 'OrderTest.java:3') + '</error>') +
    row('wrong', '<failure>' + stack('wrong2', 'OrderTest.java:88') + '</failure>') +
    row('overflow', '<failure>' + stack('overflow', 'OrderTest.java:2147483648') + '</failure>'),
    'tests="5" failures="3" errors="2" skipped="0"'));
  const result = await read('[ERROR] Tests run: 5, Failures: 3, Errors: 2, Skipped: 0');
  expect(result?.cases?.map(item => item.line)).toEqual([42, undefined, undefined, undefined, undefined]);
  expect(JSON.stringify(result)).not.toMatch(/private|helper|\.\.\//);
});

it('reads matching Maven reactor reports only, preserving module and class identity across runs', async () => {
  await report('api', good);
  await report('service', suite(row('s001v2c1_ok', '<failure message="local only">stack</failure>') +
    row('initialization', '<error/>'), 'tests="2" failures="1" errors="1" skipped="0"'));
  await report('api', '<invalid/>', 'stale');
  const result = await read(summary + '[ERROR] Tests run: 2, Failures: 1, Errors: 1, Skipped: 0');
  expect(result).toMatchObject({ passed: 1, skipped: 1, failed: 2 });
  expect(result?.cases).toEqual(expect.arrayContaining([
    { name: 's001v2c1_ok', suite: 'api:shop.OrderTest', status: 'passed' },
    { name: '订单 & tax', suite: 'api:shop.OrderTest', status: 'skipped' },
    { name: 's001v2c1_ok', suite: 'service:shop.OrderTest', status: 'failed', failureKind: 'failure' },
    { name: 'initialization', suite: 'service:shop.OrderTest', status: 'failed', failureKind: 'error' },
  ]));
  expect(JSON.stringify(result)).not.toContain('local only');
}, 25000);

it('distinguishes assertion failures from errors and checks both against the Maven summary', async () => {
  const content = row('price', '<failure type="org.opentest4j.AssertionFailedError">private</failure>') +
    row('tax', '<failure type="java.lang.AssertionError"/>') +
    row('custom', '<failure type="example.NotAnAssertionError"/>') +
    row('setup', '<error type="java.lang.AssertionError"/>');
  await report('', suite(content, 'tests="4" failures="3" errors="1" skipped="0"'));
  const log = '[ERROR] Tests run: 4, Failures: 3, Errors: 1, Skipped: 0';
  expect(await read(log.replace('3, Errors: 1', '4, Errors: 0'))).toBeUndefined();
  const result = await read(log);
  expect(result?.failed).toBe(4);
  expect(result?.cases?.map(c => c.failureKind)).toEqual(['assertion', 'assertion', 'failure', 'error']);
  expect(JSON.stringify(result)).not.toMatch(/private|AssertionError/);
}, 25000);

it('rejects stale, partial, inconsistent, ambiguous, and DTD-bearing Surefire reports', async () => {
  await report('', good, 'previous');
  expect(await read(summary)).toBeUndefined();
  await report('', good);
  expect(await read(summary + summary)).toBeUndefined();
  for (const bad of [
    good.replace('tests="2"', 'tests="1"'),
    good.replaceAll(suffix, 'stale'),
    good.replace('<skipped/>', '<skipped/><failure/>'),
    good.replace('<skipped/>', '<flakyFailure/>'),
    '<!DOCTYPE testsuite [<!ENTITY value "x">]>' + good.replace('tax', '&value;'),
    good.replace('s001v2c1_ok', 's001v2c1_ok" status="notrun'),
  ]) {
    await report('', bad);
    expect(await read(summary)).toBeUndefined();
  }
}, 60000);

it('will not resolve a Java failure using the same method in another module or class', () => {
  const result = (target: string, cases: TestCase[]): TestResult => ({
    target, at: '', output: '', source: 'runner', command: 'mvn test', passed: target === 'fixed',
    report: { passed: Number(target === 'fixed'), failed: Number(target !== 'fixed'), skipped: 0, expected: 0, todo: 0, cases },
  });
  const failed = { name: 'reject', suite: 'sales:example.Stock', status: 'failed' } as const;
  const ok = { ...failed, status: 'passed' } as const;
  const attempt = (...cases: TestCase[]) => pendingFailures({ rounds: [
    { number: 1, target: 'broken', tests: [result('broken', [failed])] },
    { number: 2, target: 'fixed', tests: [result('fixed', cases)] },
  ] } as Ticket)[0];
  expect(attempt({ ...ok, suite: 'other:example.Stock' }).retest).toBeUndefined();
  expect(attempt({ ...ok, suite: 'sales:example.Item' }).retest).toBeUndefined();
  expect(attempt(ok, ok).retest).toBeUndefined();
  expect(attempt(ok, { ...ok, suite: 'sales:example.Item' }).retest).toBe(1);
});

function ticket() {
  return { number: 7, revision: 2, criteria: ['拒绝超卖', '库存可用'], revisions: [
    { revision: 2, criteria: ['拒绝超卖', '库存可用'] },
  ], rounds: [{ number: 1, target: 'commit', revision: 2, tests: [], tasks: [], parent: 'base', reason: '' }] } as unknown as Ticket;
}
function result(list: TestCase[], passed = true): TestResult {
  return { command: 'mvn test', source: 'runner', target: 'commit', output: 'never-share-this-log', at: 'today', passed, report: {
    passed: list.filter(c => c.status === 'passed').length, skipped: list.filter(c => c.status === 'skipped').length,
    failed: list.filter(c => c.status === 'failed').length, expected: 0, todo: 0, cases: list,
  } };
}
const example = { name: 's007v2c1_rejectOverselling', suite: 'orders:example.StockTests', status: 'passed' } as const;
it('separates active wall time from parallel receipts, paused time and prior requirements', () => {
  const issue = ticket();
  const event = { revision: issue.revision, version: 2, stage: 'develop', actor: 'system', title: 'work', detail: '', at: '2026-01-01' } as const;
  issue.events = [event, { ...event, run: { executor: 'pi', durationMs: 6000 } },
    { ...event, run: { executor: 'codex', durationMs: 7000 } }];
  expect(executionTiming(issue)).toBeUndefined();
  issue.events.push({ ...event, revision: 1, step: { kind: 'test', durationMs: 999999 } },
    { ...event, step: { kind: 'develop', durationMs: 8100 } },
    { ...event, step: { kind: 'test', durationMs: 2100, stopped: true } },
    { ...event, at: '2026-01-10', step: { kind: 'test', durationMs: 8900 } },
    { ...event, step: { kind: 'compare', durationMs: 3600 } });
  expect(executionTiming(issue)).toEqual({ total: 22700, stopped: 1, parts: [
    { name: '测试', ms: 11000, count: 2 }, { name: '开发', ms: 8100, count: 1 }, { name: '旧版对照', ms: 3600, count: 1 },
  ] });
  expect(duration(0)).toBe('0 毫秒');
  expect(duration(8100)).toBe('8.1 秒');
  expect(duration(61500)).toBe('1 分 2 秒');
});

it('ranks the slowest class by measured Surefire time, without forwarding suite names to review', async () => {
  await report('orders', good.replace('<testsuite ', '<testsuite time="3.4567" '));
  await report('fast', good.replace('<testsuite ', '<testsuite time="0.5" '));
  await report('bad', good.replace('<testsuite ', '<testsuite time="Infinity" '));
  const parsed = await read(summary.repeat(3));
  expect(parsed?.slowest).toEqual({ suite: 'orders:shop.OrderTest', durationMs: 3457 });
  const issue = ticket();
  issue.rounds[0].tests = [{ ...result([]), report: parsed }];
  const packet = JSON.stringify(reviewEvidence(issue));
  expect(packet).not.toMatch(/OrderTest|slowest/);
  expect(packet).toContain('"passed":3');
});

it('ties failures to this revision or the exact inherited module and method, never a reused marker', () => {
  const issue = ticket();
  const failed: TestCase = { ...example, status: 'failed', failureKind: 'assertion', line: 16 };
  const prior: TestCase = { name: 'available', suite: example.suite, status: 'failed', failureKind: 'error' };
  issue.previous = { id: 'old', number: 1, title: 'old', target: 'base', revision: 1, checks: [
    { text: issue.criteria[1], regression: { command: 'mvn test', cases: [prior] } },
  ] };
  const wrong = { ...prior, suite: 'other:example.StockTests' };
  const test = result([failed, prior, wrong], false);
  issue.rounds[0].tests.push(test);
  expect(failureLocation(issue, test, failed)).toBe('标准 1 · 断言失败 · StockTests.java:16');
  expect(failureLocation(issue, test, prior)).toBe('回归标准 2 · 运行异常');
  expect(failureLocation(issue, test, wrong)).toBe('运行异常');
  test.preexisting = [failed.name];
  expect(failureLocation(issue, test, failed)).toBe('断言失败 · StockTests.java:16');
  test.report!.cases!.push({ ...prior });
  expect(failureLocation(issue, test, prior)).toBe('运行异常');
  delete test.preexisting;
  issue.revision++;
  expect(failureLocation(issue, test, failed)).toBe('断言失败 · StockTests.java:16');
});

it('drafts a manual format repair only for a complete list of just-changed files from the current Maven checkout', () => {
  const round = ticket().rounds[0];
  const file = 'src/test/java/orders/StockTests.java';
  const other = 'src/main/java/orders/Stock.java';
  round.files = [other, file];
  round.tasks = [{ worker: 'pi', title: '实现', files: round.files, instructions: '', status: 'done' }];
  round.directory = 'C:\\Local Example\\merged';
  const heading = '[ERROR] Failed to execute goal io.spring.javaformat:spring-javaformat-maven-plugin:0.0.48:validate ' +
    '(default) on project orders: Formatting violations found in the following files:';
  const one = '[ERROR]  * C:\\Local Example\\merged\\src\\test\\java\\orders\\StockTests.java';
  const last = '[ERROR] Run `spring-javaformat:apply` to fix.';
  const output = ['never-share-this-log', heading, one, '[ERROR] ', last].join('\r\n');
  const failed: TestResult = { ...result([], false), output, report: undefined };
  round.tests = [failed];
  const task = formattingRepair(round);
  expect(task).toMatchObject({ files: [file], worker: 'manual' });
  expect(task?.instructions).toContain('Spring Java Format');
  expect(formatFiles(round)).toBeUndefined();
  const full = '退出码 1\n[INFO] BUILD FAILURE\n' + output;
  expect(formatFiles({ ...round, tests: [{ ...failed, output: full }] })).toEqual([file]);
  for (const log of [full.replace('1\n', '0\n'), full.replace('1\n', '1\n…仅保留最后一段输出。\n'),
    full + '\n测试超过 10 分钟', full + '\n[ERROR] Failed to execute goal other', full.replace('apply', 'other')]) {
    expect(formatFiles({ ...round, tests: [{ ...failed, output: log }] })).toBeUndefined();
  }
  expect(JSON.stringify(task)).not.toMatch(/never-share|Local Example|:apply/);
  for (const change of [
    { passed: true }, { source: 'manual' as const }, { target: 'other' }, { command: 'npm test' },
    { report: result([example]).report }, { unverified: true }, { output: one },
    { output: output.replace(last, '') }, { output: output.replace('merged', 'elsewhere') },
    { output: output.replace('StockTests.java', 'Unknown.java') },
    { output: output.replace(one, one + '\n' + one) },
    { output: output.replace(last, '[ERROR]  * /tmp/' + file + '\n' + last) },
    { output: output.replace('StockTests.java', '..\\orders\\StockTests.java') },
  ]) expect(formattingRepair({ ...round, tests: [failed, { ...failed, ...change }] })).toBeUndefined();
  expect(formattingRepair({ ...round, files: [other] })).toBeUndefined();
  expect(formattingRepair({ ...round, tasks: [] })).toBeUndefined();
  expect(formattingRepair({ ...round, baseline: true })).toBeUndefined();
  round.directory = '/work/merged';
  failed.output = [heading, ...[file, other].map(p => '[ERROR]  * /work/merged/' + p), last].join('\n');
  expect(formattingRepair(round)?.files).toEqual([file, other]);
});

it('offers a narrow repair only for one numbered assertion tied to a unique upstream change', () => {
  const issue = ticket(), round = issue.rounds[0];
  const code = 'orders/src/main/java/example/Stock.java', test = 'orders/src/test/java/example/StockTests.java';
  const audit = 'orders/src/test/java/example/StockAuditTests.java';
  const paths = [code, test, audit];
  const failed = { ...example, status: 'failed', failureKind: 'assertion' } as const;
  round.tests = [result([failed], false)];
  const task = { title: '库存', worker: 'codex', status: 'done', instructions: '仅第一轮', directory: 'old' } as const;
  round.tasks = [{ ...task, files: [code], checks: [1, 2] },
    { ...task, files: [audit], inputs: [code], worker: 'pi', checks: [2] },
    { ...task, files: [test], inputs: [code], worker: 'pi', checks: [1] }];
  issue.rounds.push({ number: 2, revision: 2, parent: 'commit', reason: '修复库存', tasks: [], tests: [] });
  expect(failedImplementation(issue, paths)).toEqual({
    title: '修正实现', worker: 'codex', files: [code], checks: [1], context: [test], instructions: '',
  });
  expect(failedImplementation(issue, [code, audit])).toBeUndefined();
  for (const list of [[failed, failed], [{ ...failed, failureKind: 'error' } as const],
    [{ ...failed, suite: 'other:example.StockTests' }], [{ ...failed, name: 's007v2c2_other' }],
    [{ ...failed, suite: failed.suite + ':other' }], [{ ...failed, name: failed.name + '[1]' }]]) {
    round.tests = [result(list, false)];
    expect(failedImplementation(issue, paths)).toBeUndefined();
  }
  round.tests = [result([failed], false)];
  round.tests[0].preexisting = [failed.name];
  expect(failedImplementation(issue, paths)).toBeUndefined();
  round.tests[0].preexisting = [];
  round.tasks[2].inputs = [code, audit];
  expect(failedImplementation(issue, paths)).toBeUndefined();
  round.tasks[2].inputs = [code];
  round.tasks[0].checks = [2];
  expect(failedImplementation(issue, paths)).toBeUndefined();
  round.tasks[0].checks = [1, 2];
  issue.rounds[1].parent = 'different';
  expect(failedImplementation(issue, paths)).toBeUndefined();
});

it('limits only an authorized old-version check on the identical fully tested tree to completely mapped classes', () => {
  const issue = ticket(), round = issue.rounds[0];
  const added = { ...example, suite: 'example.StockTests' };
  const legacy = { ...added, name: 'available' };
  issue.base = 'initial';
  issue.previous = { id: 'prior', number: 3, title: 'prior', target: 'delivered', revision: 1, checks: [
    { text: issue.criteria[1], regression: { command: 'mvn test', cases: [legacy] } },
  ] };
  const prior = { ...round, target: 'delivered', tree: 'verified', tests: [{ ...result([legacy]), target: 'delivered' }] };
  round.files = ['src/main/java/example/Stock.java', 'src/test/java/example/StockTests.java'];
  recordTest(issue, result([added, legacy]), {});
  startComparison(issue, { base: issue.base, target: 'commit', run: 1, trusted: true, suites: ['ignored'] });
  const attempt = round.comparisons![0];
  const select = () => comparisonScope(issue, prior, 'verified');
  expect(select()).toBeUndefined();
  issue.job = { kind: 'compare', startedAt: '', id: 'job',
    flow: { startRound: 1, revision: 2, base: issue.base, runner: 'maven', focusComparison: true } };
  expect(comparisonScope(issue, prior, undefined)).toBeUndefined();
  expect(comparisonScope(issue, prior, 'changed')).toBeUndefined();
  expect(comparisonScope(issue, undefined, 'verified')).toBeUndefined();
  prior.tests[0].passed = false;
  expect(select()).toBeUndefined();
  prior.tests[0].passed = true;
  for (const file of ['pom.xml', 'src/test/java/example/ExtraTest.java', 'api/src/main/java/Service.java', 'src/test/resources/a']) {
    round.files.push(file);
    expect(select()).toBeUndefined();
    round.files.pop();
  }
  attempt.cases[0].suite = 'other.StockTests';
  expect(select()).toBeUndefined();
  attempt.cases[0].suite = added.suite;
  const scope = select()!;
  expect(scope.suites).toEqual([added.suite]);
  const old = { ...added, status: 'failed', failureKind: 'assertion' } as const;
  const missing = structuredClone(attempt);
  finishComparison(missing, result([old], false), scope);
  expect(missing.scopeMismatch).toBe(true);
  expect(comparisonComplete(missing)).toBe(false);
  const extra = structuredClone(attempt);
  finishComparison(extra, result([old, legacy, { ...legacy, name: 'extra' }], false), scope);
  expect(comparisonComplete(extra)).toBe(false);
  finishComparison(attempt, { ...result([old, legacy], false), durationMs: 5421 }, scope);
  expect(attempt).toMatchObject({ suites: [added.suite], durationMs: 5421, otherFailures: 0 });
  expect(comparisonState(issue).pending).toBe(false);
  const summary = comparisonSummary(attempt);
  expect(summary.focusedClasses).toBe(1);
  expect(JSON.stringify(summary)).not.toContain('StockTests');
});

it('checks nested cases in both directions without passing nested identifiers to Maven', () => {
  const issue = ticket(), round = issue.rounds[0];
  const suite = 'example.StockTests';
  const top = { ...example, suite };
  const nested = { name: 's007v2c2_available', suite: suite + '$Details', outerSuite: suite, status: 'passed' } as const;
  const sibling = { ...nested, suite: suite + '$Other', name: 'unchanged' };
  issue.base = 'initial';
  issue.previous = { id: 'prior', number: 3, title: 'prior', target: 'delivered', revision: 1, checks: [] };
  const prior = { ...round, target: 'delivered', tree: 'verified', tests: [{ ...result([sibling]), target: 'delivered' }] };
  round.files = ['src/main/java/example/Stock.java', 'src/test/java/example/StockTests.java'];
  recordTest(issue, result([top, nested, sibling]), {});
  startComparison(issue, { base: issue.base, target: 'commit', run: 1, trusted: true });
  issue.job = { kind: 'compare', startedAt: '', id: 'job',
    flow: { startRound: 1, revision: 2, base: issue.base, runner: 'maven', focusComparison: true } };
  const scope = comparisonScope(issue, prior, 'verified');
  expect(scope).toEqual({ suites: [suite], expected: [top, nested, sibling] });
  const failed = [top, nested].map(c => ({ ...c, status: 'failed', failureKind: 'assertion' } as const));
  const verify = (list: TestCase[]) => {
    const attempt = structuredClone(round.comparisons![0]);
    finishComparison(attempt, result(list, false), scope);
    return comparisonComplete(attempt);
  };
  expect(verify([...failed, sibling])).toBe(true);
  expect(verify(failed)).toBe(false);
  expect(verify([...failed, { ...sibling, outerSuite: undefined }])).toBe(false);
  expect(verify([...failed, { ...sibling, status: 'skipped' }])).toBe(false);
  expect(verify([...failed, { ...sibling, suite: suite + '$Third' }])).toBe(false);
  expect(verify([...failed, sibling, sibling])).toBe(false);
});

it('accepts only bounded fully qualified class names in the internal old-version Maven selector', async () => {
  await writeFile(join(root, 'pom.xml'), '<project/>');
  const select = (suites: string[]) => mavenLaunch(root, { compare: suites }).args.join(' ');
  expect(select(['orders.StockTest', 'orders.CheckTests'])).toContain('-Dtest=orders.StockTest,orders.CheckTests test');
  expect(mavenLaunch(root).args.join(' ')).not.toContain('-Dtest=');
  for (const name of ['FooTest;other', 'FooTests$Nested', 'Foo#check', 'x & echo', 'x%PATH%', 'a^b', '!",', '*',
    'mod:orders.StockTest', '../StockTest', 'a\n', 'A'.repeat(1000)]) {
    expect(() => select([name])).toThrow(/测试类/);
  }
  expect(() => select([])).toThrow(/测试类/);
  expect(() => select(Array.from({ length: 20 }, (_, i) => 'Test' + i))).toThrow(/测试类/);
});

it('only credits a unique old assertion in the matching module and never forwards local comparison details', () => {
  const failed = { ...example, status: 'failed', failureKind: 'assertion' } as const;
  const other = { ...failed, suite: 'another:example.StockTests' };
  const scenarios: [TestCase[] | undefined, string, number | undefined][] = [
    [[failed], 'assertion', 0], [[example], 'same', 0], [[{ ...example, status: 'skipped' }], 'skipped', 0],
    [[{ ...failed, failureKind: 'error' }], 'error', 0], [[{ ...failed, failureKind: undefined }], 'failure', 0],
    [[other], 'missing', 1], [[failed, failed], 'duplicate', 2], [[failed, other], 'assertion', 1],
    [undefined, 'unknown', undefined],
  ];
  for (const [cases, expected, otherFailures] of scenarios) {
    const issue = ticket(), round = issue.rounds[0];
    issue.base = 'initial';
    round.files = ['orders/src/main/java/example/Stock.java', 'orders/src/test/java/example/StockTests.java'];
    recordTest(issue, result([example]), {});
    startComparison(issue, { base: issue.base, target: 'commit', run: 1, trusted: true });
    const check = round.comparisons![0];
    expect(comparisonState(issue).pending).toBe(true);
    const before = result(cases ?? [], !cases?.some(c => c.status === 'failed'));
    if (!cases) { delete before.report; before.passed = false; }
    finishComparison(check, { ...before, target: 'isolated' });
    expect(check.cases[0].status).toBe(expected);
    expect(check.otherFailures).toBe(otherFailures);
    expect(comparisonState(issue).pending).toBe(expected !== 'assertion' || otherFailures !== 0);
    expect(pendingFailures(issue)).toHaveLength(0);
    const packet = reviewEvidence(issue);
    expect(packet.comparison).toMatchObject({ run: 1, checks: [{ criterion: 1, assertions: +(expected === 'assertion'),
      bothPassed: +(expected === 'same'), inconclusive: +!['assertion', 'same'].includes(expected) }] });
    expect(JSON.stringify(packet)).not.toMatch(/StockTests|Overselling|never-share/);
  }
});
it('asks the owner to pair existing tests even when an imported Java marker happens to match', () => {
  const issue = ticket(), round = issue.rounds[0];
  round.baseline = true;
  const legacy = { ...example, name: 'stockIsAvailable' };
  recordTest(issue, result([example, legacy, { ...example, status: 'skipped', name: 'never' },
    { ...legacy, name: 'twice' }, { ...legacy, name: 'twice' }]), {});
  expect(coverage(issue).map(c => c.proof)).toEqual([undefined, undefined]);
  const link = (caseNumbers: unknown) => linkEvidence(issue, round, {
    target: round.target, run: 1, checks: [2, 1], caseNumbers,
  });
  for (const invalid of [[2], [1, -1], [1, 6], [1, 3], [1, 4], [2, '1']]) {
    expect(() => link(invalid)).toThrow();
    expect(coverage(issue).some(c => c.proof)).toBe(false);
  }
  link([2, 1]);
  expect(coverage(issue).map(c => c.proof)).toMatchObject([
    { via: 'owner', run: 1, names: ['orders:example.StockTests#s007v2c1_rejectOverselling'] },
    { via: 'owner', run: 1, names: ['orders:example.StockTests#stockIsAvailable'] },
  ]);
  recordTest(issue, result([example]), {});
  expect(() => link([2, 1])).toThrow();
  expect(coverage(issue).some(c => c.proof)).toBe(false);
});

it('requires every retained case on the new commit, including after reordering, supplements and a new round', () => {
  const issue = ticket();
  const first = { name: 'legacy', suite: 'orders:example.StockTests' };
  const second = { name: 'boundary', suite: 'db:example.StockTests' };
  issue.previous = { id: 'old', number: 3, title: '库存', revision: 1, target: 'previous',
    checks: [{ text: '改掉的旧标准' }, { text: '拒绝超卖', regression: { command: 'mvn test', cases: [first, second] } }] };
  issue.stage = 'test';
  const round = issue.rounds[0];
  const a = { ...first, status: 'passed' as const }, b = { ...second, status: 'passed' as const };
  expect(regressionGaps(issue)[0].run).toBeUndefined();
  const reasons = ['未找到', '未找到', '重名', '已跳过', '未找到'];
  for (const cases of [[a], [a, { ...b, suite: 'other:example.StockTests' }], [a, b, b],
    [a, { ...b, status: 'skipped' as const }], [a, { ...b, name: 'renamed' }]]) {
    recordTest(issue, result([...cases, example]), {});
    expect(testsReady(issue)).toBe(false);
    expect(coverage(issue)[0].proof).toBeUndefined();
    expect(nextStep(issue)).toBe('补齐回归用例');
    expect(attentionFor(issue)).toBe('blocked');
    expect(regressionGaps(issue)[0]).toMatchObject({ run: round.tests.length,
      missing: [{ name: 'db:example.StockTests#boundary', reason: reasons.shift() }] });
  }
  expect(() => linkEvidence(issue, round, { target: 'commit', checks: [1], run: 5, reason: '替代' })).toThrow();
  expect(() => checkTestSelection(issue, { runner: 'manual', passed: true, checks: [1], target: 'commit' })).toThrow();
  recordTest(issue, { ...result([a, b]), source: 'manual' }, {});
  expect(testsReady(issue)).toBe(false);
  recordTest(issue, result([b, a]), {});
  expect(testsReady(issue)).toBe(true);
  expect(coverage(issue)[0].proof).toMatchObject({ run: 7, regression: true, via: 'case',
    names: ['orders:example.StockTests#legacy', 'db:example.StockTests#boundary'] });
  expect(coverage(issue)[1].proof).toBeUndefined();
  recordTest(issue, result([a]), {});
  expect(testsReady(issue)).toBe(false);
  expect(coverage(issue)[0].proof).toBeUndefined();
  issue.rounds.push({ number: 2, revision: 2, target: 'next', parent: 'commit', reason: 'repair', tasks: [], tests: [] });
  expect(nextStep(issue)).toBe('运行测试');
  recordTest(issue, result([a, b]), {});
  expect(testsReady(issue)).toBe(false);
  recordTest(issue, { ...result([a, b]), target: 'next' }, {});
  expect(testsReady(issue)).toBe(true);
  expect(coverage(issue)[0].proof?.run).toBe(2);
});

it('explains a blocked regression when only an additional matching case is skipped or ambiguous', () => {
  const issue = ticket();
  const prior = { name: 'legacy', suite: 'orders:example.StockTests' };
  issue.previous = { id: 'old', number: 3, title: '库存', revision: 1, target: 'previous',
    checks: [{ text: '拒绝超卖', regression: { command: 'mvn test', cases: [prior] } }] };
  issue.stage = 'test';
  const original = { ...prior, status: 'passed' as const };
  for (const [extra, reason] of [[[{ ...example, status: 'skipped' }], '已跳过'], [[example, example], '重名']] as const) {
    recordTest(issue, result([original, ...extra]), {});
    expect(nextStep(issue)).toBe('补齐回归用例');
    expect(regressionGaps(issue)[0].missing).toEqual([{ name: example.suite + '#' + example.name, reason }]);
    expect(repairHint(issue)).toContain(example.name);
  }
  recordTest(issue, result([original, example]), {});
  expect(regressionGaps(issue)).toEqual([]);
  expect(coverage(issue)[0].proof?.names).toEqual([prior.suite + '#' + prior.name, example.suite + '#' + example.name]);
});

it('tells reviewers which criterion was restored without disclosing test names or logs', () => {
  const issue = ticket();
  const legacy = { name: 'privateName', suite: 'orders:example.StockTests', status: 'passed' as const };
  issue.previous = { id: 'old', number: 3, title: '库存', revision: 1, target: 'previous',
    checks: [{ text: '拒绝超卖', regression: { command: 'mvn test', cases: [legacy] } }] };
  recordTest(issue, result([{ ...legacy, name: 'renamed' }]), {});
  expect(reviewEvidence(issue).criteriaEvidence[0].regression).toBeUndefined();
  issue.rounds.push({ number: 2, revision: 2, target: 'next', parent: 'commit', reason: 'repair', tasks: [], tests: [] });
  recordTest(issue, { ...result([legacy, example]), target: 'next' }, {});
  const packet = reviewEvidence(issue);
  expect(packet.criteriaEvidence[0]).toEqual({ criterion: 1, via: 'case', run: 1, regression: { passed: 1, restored: 1 } });
  expect(packet.criteriaEvidence[1].regression).toBeUndefined();
  expect(JSON.stringify(packet)).not.toMatch(/privateName|renamed|StockTests|never-share-this-log/);
  recordTest(issue, { ...result([{ ...legacy, status: 'skipped' }]), target: 'next' }, {});
  expect(reviewEvidence(issue).criteriaEvidence[0].regression).toBeUndefined();
});

it('shows the same Maven action on the board and the ticket across a repair', () => {
  const issue = ticket();
  issue.stage = 'test';
  const check = (label: string, attention?: string) => {
    expect([nextStep(issue), attentionFor(issue)]).toEqual([label, attention]);
  };
  check('运行测试');
  recordTest(issue, result([{ ...example, status: 'failed' }], false), {});
  check('返修失败用例', 'blocked');
  issue.rounds.push({ ...issue.rounds[0], number: 2, target: 'fix', tests: [] });
  check('运行测试');
  recordTest(issue, { ...result([{ ...example, name: 'different' }]), target: 'fix' }, {});
  check('处理测试失败', 'blocked');
  recordTest(issue, { ...result([example]), target: 'fix' }, {});
  check('核对补测', 'decision');
});
it('maps Java identifiers and display names only for this ticket and revision', () => {
  const issue = ticket();
  expect(javaMarkers(issue)).toEqual(['s007v2c1_', 's007v2c2_']);
  recordTest(issue, result([example, { ...example, name: '[S-007.V2.C2] in stock' }]), {});
  expect(coverage(issue).map(row => row.proof?.names)).toEqual([
    ['orders:example.StockTests#s007v2c1_rejectOverselling'], ['orders:example.StockTests#[S-007.V2.C2] in stock'],
  ]);
  for (const cases of [
    [example, { ...example, status: 'skipped' as const }], [example, example],
    ['s007v1c1_reject', 's008v2c1_reject', 's007v2c11_reject', 's007v2c1_', 'reject'].map(name => ({ ...example, name })),
    [{ name: example.name, status: 'passed' as const }],
  ]) {
    recordTest(issue, result(cases), {});
    expect(coverage(issue).filter(row => row.proof)).toEqual([]);
  }
  recordTest(issue, result([{ ...example, name: 's007v2c2_available' }, { ...example, status: 'skipped' }]), {});
  expect(() => linkEvidence(issue, issue.rounds[0], { run: issue.rounds[0].tests.length, target: 'commit', checks: [1], reason: 'ok' })).toThrow(/没有通过/);
});
it('prepares editable failed case names only, and rechecks the latest result after a supplement', () => {
  const issue = ticket();
  const round = issue.rounds[0];
  recordTest(issue, result([{ ...example, status: 'failed' }, { ...example, name: 'privateSkipped', status: 'skipped' }], false), {});
  expect(repairHint(issue)).toContain('orders:example.StockTests#s007v2c1_rejectOverselling');
  expect(repairHint(issue)).not.toMatch(/privateSkipped|never-share-this-log/);
  expect(JSON.stringify(reviewEvidence(issue))).not.toMatch(/StockTests|privateSkipped|never-share-this-log/);
  recordTest(issue, result([example]), {});
  expect(pendingFailures(issue)[0].retest).toBe(2);
  expect(repairHint(issue)).toBe('');
  round.resolutions = [{ failure: '1/1', decision: 'retest', reason: 'confirmed', retest: 2, target: 'commit', at: 'today' }];
  expect(testsReady(issue)).toBe(true);
  recordTest(issue, result([{ ...example, name: 'renamed' }]), {});
  expect(testsReady(issue)).toBe(false);
  expect(pendingFailures(issue)[0].missing).toEqual(['orders:example.StockTests#s007v2c1_rejectOverselling']);
  expect(repairHint(issue)).toContain('s007v2c1_rejectOverselling');
  recordTest(issue, result([example]), {});
  expect(pendingFailures(issue)[0]?.retest).toBe(4);
  expect(testsReady(issue)).toBe(false);
  round.resolutions.push({ ...round.resolutions[0], retest: 4 });
  expect(testsReady(issue)).toBe(true);
  issue.rounds.push({ ...round, number: 2, target: 'new', resolutions: [],
    tests: [{ ...result([example]), target: 'new' }] });
  expect(pendingFailures(issue)[0]?.retest).toBe(1);
  expect(testsReady(issue)).toBe(false);
});
it('groups a shared Java class once and preserves distinct module names in repair notes', () => {
  const issue = ticket();
  const failed = { ...example, status: 'failed' as const };
  const other = { ...failed, name: 's007v2c2_available' };
  recordTest(issue, result([failed, other, failed], false), {});
  expect(repairHint(issue).split('\n').slice(1)).toEqual([example.suite, '- ' + example.name, '- ' + other.name]);
  recordTest(issue, result([{ ...failed, suite: 'billing:example.StockTests' }], false), {});
  expect(repairHint(issue)).toContain('billing:example.StockTests#' + example.name);
  expect(repairHint(issue)).toContain(example.suite + '#' + example.name);
});
