import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { testCode, testConfig } from '../../src/server/studio/testing.js';
import { mavenLaunch, readSurefire } from '../../src/server/studio/maven.js';
import { pendingFailures } from '../../src/shared/studio-checks.js';
import type { TestCase, TestResult, Ticket } from '../../src/shared/studio.js';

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
const summary = '[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 1\n';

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
    { name: 's001v2c1_ok', suite: 'service:shop.OrderTest', status: 'failed' },
    { name: 'initialization', suite: 'service:shop.OrderTest', status: 'failed' },
  ]));
  expect(JSON.stringify(result)).not.toContain('local only');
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
