import { expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TaskPlan, TicketView } from '../../src/shared/studio.js';
import { git, main, mvc, tests, validator } from './petclinic-fixture.js';
import { checkInputs, checkScope, scope, testFile } from './petclinic-planning.js';
import * as recovery from './petclinic-continuous.js';
import * as speed from './petclinic-efficiency.js';
import { exercisePetclinic } from './petclinic-workbench.js';

const receipts = (item: TicketView) => item.events.flatMap(e => e.run ? [e.run.executor] : []);
const sorted = (paths: string[]) => [...paths].sort();

test('Petclinic: run three changes through real development, restart, isolated fixes and dual review', async ({ page }) => {
  test.skip(process.env.SPECMILL_REAL_CONTINUOUS !== '1', 'Requires the inspected 0.10 sample, Maven and two real CLIs.');
  test.setTimeout(3600000);
  const from = process.env.SPECMILL_PETCLINIC_010;
  if (!from) throw new Error('Provide the inspected Spring Petclinic 0.10 checkout with thirteen local deliveries.');
  await exerciseFlow(page, from, 'recovery');
});

test('Petclinic: measure three iterations with real agents, full regression and old-version comparisons', async ({ page }) => {
  test.skip(process.env.SPECMILL_REAL_EFFICIENCY !== '1', 'Requires the inspected 0.11 sample, Maven and two real CLIs.');
  test.setTimeout(3600000);
  const from = process.env.SPECMILL_PETCLINIC_011;
  if (!from) throw new Error('Provide the inspected 0.11 Spring Petclinic checkout with sixteen local deliveries.');
  const baseline = process.env.SPECMILL_EFFICIENCY_BASELINE === '1';
  const pkg = process.env.SPECMILL_TEST_PACKAGE_DIR ?? '.';
  if (baseline) expect(JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).version).toBe('0.11.0');
  await exerciseFlow(page, from, baseline ? 'baseline' : 'efficiency');
});

async function exerciseFlow(page: Page, from: string, mode: 'recovery' | 'baseline' | 'efficiency') {
  const restartTrial = mode === 'recovery', optimized = mode === 'efficiency';
  const { audit, changes, checkChange, original, partial, tickets } = restartTrial ? recovery : speed;
  const ownerChecks = restartTrial ? [26, 30] : [33, 38];
  const lastCheck = restartTrial ? 32 : 40;
  const seen = new Map<string, number>();
  const prior = [...original];
  let id = 1, base = '';
  const launches: { id: number; step: string; dir: string; target: string; deferred: boolean }[] = [];
  // Check the exact integration before launching any project code. This also
  // inspects formatting worktrees, recovery checkouts and old-code comparisons.
  function beforeMaven(dir: string, step: 'test' | 'format' | 'compare') {
    try {
      const target = git(dir, 'rev-parse', 'HEAD');
      const spec = changes[id - 2];
      let deferred = false;
      if (id === 1) expect(target).toBe(base);
      else {
        const files = step === 'compare' ? spec.files.filter(testFile) : spec.files;
        expect(git(dir, 'diff', '--no-renames', '--name-only', base, 'HEAD').split('\n')).toEqual(sorted(files));
        expect(git(dir, 'diff', '--no-renames', '--summary', base, 'HEAD')).toBe('');
        for (const file of files) {
          const ids = spec.checks.flatMap((_, i) => {
            const n = prior.length + i + 1;
            const lookup = ownerChecks.includes(n);
            if ((file === tests && !lookup) || (file === mvc && lookup)) return [];
            return ['s00' + id + 'v1c' + n + '_'];
          });
          if (checkChange(dir, base, file, ids) === 'partial') deferred = true;
        }
      }
      const launch = { id, step, dir, target, deferred };
      launches.push(launch);
      console.log(JSON.stringify({ id, step, target, deferred, inspected: true }));
    } catch (error) {
      console.log('Stopped before Maven', String(error).slice(0, 1100));
      throw error;
    }
  }
  await exercisePetclinic(page, { from, depth: restartTrial ? 14 : 17, port: restartTrial ? 43521 : 43523, initialRevision: 1, useSuggestions: true,
    audit, inspect: checkChange, beforeMaven },
  async ({ repo, first, button, capture, connect, deliver, follow, restart, run }) => {
    const actions: string[] = [];
    page.on('request', request => {
      if (request.method() === 'POST' && request.url().includes('/issues/')) actions.push(request.postDataJSON().kind);
    });
    base = first;
    const units = [1, 2, 3, 4, 5, 9, 12, 13, 16, 23, ...(restartTrial ? [] : [26, 30])];
    await connect(first, prior, tickets, units, 80 + prior.length, recovery.imported);
    expect(launches).toHaveLength(1);
    const preview = page.getByRole('region', { name: '执行计划' });
    const option = page.getByRole('checkbox', { name: '连续执行到待交付' });
    const endpoint = () => {
      const url = new URL(page.url());
      return url.origin + '/api/v1/studio/issues/' + url.hash.split('/')[2];
    };
    async function read(): Promise<TicketView> {
      const response = await page.request.get(endpoint());
      expect(response.status()).toBe(200);
      return response.json();
    }
    const submit = async (name: string, kind: string) => {
      const url = endpoint();
      const pending = page.waitForResponse(r => r.url() === url && r.request().method() === 'POST' &&
        r.request().postDataJSON().kind === kind);
      await button(name).click();
      const response = await pending;
      expect(response.status()).toBe(200);
      return await response.json() as TicketView;
    };
    const wait = async (interrupt = false) => {
      let item!: TicketView;
      let last = '';
      await expect.poll(async () => {
        item = await read();
        const round = item.rounds.at(-1)!;
        const progress = JSON.stringify({ id, stage: item.stage, round: round.number, active: item.job?.kind,
          calls: receipts(item), tests: round.tests.map(t => t.passed), review: round.review?.state, error: item.error });
        if (last !== progress) console.log(progress);
        last = progress;
        if (optimized && item.liveTest && round.target && (seen.get(round.target) ?? -1) < item.liveTest.failed) {
          expect(item.job?.kind).toBe('test');
          expect(round.tests).toEqual([]);
          expect(round.evidence ?? []).toHaveLength(0);
          const workflow = page.locator('.workflow');
          await expect(workflow).toContainText('完整回归仍在运行');
          expect(await workflow.getByRole('button').allTextContents()).toEqual(['停止']);
          const sample = item.liveTest;
          expect(sample.suites.every(s => /\.(OwnerTests|PetControllerTests)$/.test(s))).toBe(true);
          if (sample.failed) {
            expect(sample.failure?.name).toMatch(/^s004v1c40_/);
            expect(sample.failure?.line).toBeGreaterThan(0);
            await expect(workflow).toContainText('PetControllerTests.java:' + sample.failure!.line);
          }
          seen.set(round.target, sample.failed);
          console.log(JSON.stringify({ id, round: round.number, shown: sample.elapsedMs,
            earlyPassed: sample.passed, earlyFailures: sample.failed, line: sample.failure?.line }));
          await capture(id + '-early-' + round.number);
        }
        if (!item.job) return true;
        return interrupt && item.job.kind === 'test' && launches.some(l => l.id === id && l.step === 'test' &&
          l.dir === round.directory && existsSync(join(l.dir, 'target', 'test-classes')));
      }, { timeout: 1100000, intervals: [500, 1000, 1500] }).toBe(true);
      if (item.error || item.stage === 'test' && !item.pausedFlow && !item.job) {
        console.log(JSON.stringify(item.events.slice(-3).map(e => [e.title, e.detail.slice(0, 180)])));
        console.log(item.rounds.at(-1)?.tests.at(-1)?.output.slice(-1200));
      }
      expect(item.error).toBeUndefined();
      return item;
    };
    for (const spec of changes) {
      id++;
      base = git(repo, 'rev-parse', 'HEAD');
      const offset = actions.length;
      const numbers = spec.checks.map((_, i) => prior.length + i + 1);
      await follow(id, spec.title, spec.scope, prior, spec.checks);
      let proposal: TaskPlan[] | undefined;
      if (id === 3) {
        await page.getByLabel('负责分工的 Agent').selectOption('pi');
        const planned = await run('生成计划', 'plan');
        proposal = planned.suggestions!;
        console.log(JSON.stringify({ id, split: scope(proposal) }));
        checkScope(proposal, spec.files, numbers);
        expect(proposal).toHaveLength(2);
        expect(receipts(planned)).toEqual(['pi']);
      } else await expect(preview).toContainText('本机拆分');
      await expect(preview).toContainText('另有 ' + prior.length + ' 条沿用标准');
      await expect(preview).not.toContainText('尚未分配');
      expect(sorted(await preview.locator('.plan-path code').allTextContents())).toEqual(sorted(spec.files));
      if (id === 4) {
        await button('调整分工').click();
        const editor = page.locator('.task-editor').nth(1);
        await expect(editor.getByLabel('任务名称 2')).toHaveValue(/PetValidator/);
        await editor.getByText('任务说明与参考文件', { exact: false }).first().click();
        await editor.getByLabel('任务说明 2').fill(partial);
        const suite = page.locator('.task-editor').nth(3);
        await expect(suite.getByLabel('任务名称 4')).toHaveValue(/PetControllerTests/);
        await suite.getByText('任务说明与参考文件', { exact: false }).first().click();
        await suite.getByLabel('任务说明 4').fill(restartTrial ? recovery.unformatted : speed.completeTests);
        await button('预览计划').click();
      }
      await expect(option).not.toBeChecked();
      await option.check();
      await expect(page.locator('.workflow')).toContainText('mvn -o spring-javaformat:apply');
      if (optimized) await expect(page.locator('.workflow')).toContainText('旧版优先对照相关测试类');
      await capture(id + '-plan');
      await page.setViewportSize({ width: 360, height: 810 });
      await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 360);
      await capture(id + '-plan-mobile');
      await page.setViewportSize({ width: 1440, height: 960 });
      expect(actions.slice(offset)).toEqual(proposal ? ['confirm', 'plan'] : ['confirm']);
      const start = await submit('连续执行', 'startFlow');
      if (optimized) expect(start.job?.flow?.focusComparison).toBe(true);
      const dev = start.rounds[0];
      checkScope(dev.tasks, spec.files, numbers);
      if (proposal) expect(scope(dev.tasks)).toEqual(scope(proposal));
      else for (const task of dev.tasks) {
        const file = task.files[0];
        expect(task.worker).toBe(testFile(file) ? 'pi' : 'codex');
        if (testFile(file)) expect(task.inputs).toEqual([id === 4 && file === mvc ? validator : main]);
      }
      expect(start.job?.flow).toMatchObject({ base, retry: 'available', repair: 'available', format: 'available', runner: 'maven' });
      await expect(button('停止')).toBeVisible();
      await capture(id + '-running');
      let item = await wait(restartTrial && id === 2);
      if (restartTrial && id === 2) {
        expect(item.job?.kind).toBe('test');
        const running = item.rounds.at(-1)!;
        const saved = item.rounds[0].tasks.map(t => t.commit);
        expect(saved.every(Boolean)).toBe(true);
        await capture('2-interrupt');
        await restart();
        await expect(button('继续执行')).toBeEnabled();
        const paused = await read();
        expect(paused.job).toBeUndefined();
        expect(paused.pausedFlow?.base).toBe(base);
        expect(paused.rounds.at(-1)!.tests).toHaveLength(0);
        expect(receipts(paused)).toEqual(receipts(item));
        await capture('2-paused');
        const resumed = await submit('继续执行', 'resumeFlow');
        expect(resumed.job?.kind).toBe('test');
        expect(resumed.rounds[0].tasks.map(t => t.commit)).toEqual(saved);
        item = await wait();
        const completed = item.rounds[running.number - 1];
        expect(completed.target).toBe(running.target);
        expect(completed.directory).not.toBe(running.directory);
        expect(completed.tests).toHaveLength(1);
        expect(item.rounds[0].tasks.map(t => t.commit)).toEqual(saved);
      }
      checkInputs(item.rounds[0]);
      expect(item.rounds[0].parent).toBe(base);
      const rounds = item.rounds;
      const current = rounds.at(-1)!;
      expect(current.tests).toHaveLength(1);
      expect(current.tests[0]).toMatchObject({ source: 'runner', command: 'mvn test', target: current.target, passed: true,
        report: { passed: 80 + prior.length + numbers.length, failed: 0, skipped: 4 } });
      const failed = rounds.slice(0, -1);
      expect(failed.length).toBeLessThanOrEqual(2);
      if (id === 4 && !restartTrial) {
        expect(item.pausedFlow?.repair).toBe('used');
        expect(failed.filter(r => r.tests[0].report?.failed)).toHaveLength(1);
      }
      if (id === 4 && restartTrial && process.env.SPECMILL_REQUIRE_RECOVERY === '1') {
        expect(item.pausedFlow).toMatchObject({ format: 'used', repair: 'used' });
        expect(failed).toHaveLength(2);
      }
      const launched = launches.filter(l => l.id === id);
      expect(launched.filter(l => l.step === 'format')).toHaveLength(rounds.filter(r => r.formatted).length);
      for (const [index, round] of failed.entries()) {
        expect(round.tests).toHaveLength(1);
        const result = round.tests[0], next = rounds[index + 1];
        expect(result.passed).toBe(false);
        expect(next.parent).toBe(round.target);
        const changed = git(next.directory!, 'diff', '--name-only', next.parent, next.target!).split('\n');
        if (next.formatted) {
          expect(result.report).toBeUndefined();
          expect(result.output).toContain('Formatting violations found');
          expect(changed).toEqual(next.formatted);
          expect(next.tasks).toEqual([]);
        } else {
          expect(id).toBe(4);
          expect(launched.some(l => l.target === round.target && l.deferred)).toBe(true);
          expect(result.report).toMatchObject({ failed: 1, passed: 79 + lastCheck, skipped: 4 });
          expect(result.report!.cases!.filter(c => c.status === 'failed')).toMatchObject([
            { failureKind: 'assertion', name: expect.stringMatching(new RegExp('^s004v1c' + lastCheck + '_')) },
          ]);
          expect(next.tasks).toMatchObject([{ worker: 'codex', files: [validator], context: [mvc], checks: [lastCheck] }]);
          checkInputs(next);
          expect(changed).toEqual([validator]);
        }
      }
      expect(launched.find(l => l.target === current.target && l.step === 'test')?.deferred).toBe(false);
      if (optimized) {
        for (const round of rounds.filter(r => r.tests[0].report)) {
          expect(seen.get(round.target!)).toBe(round.tests[0].report!.failed);
          const result = round.tests[0];
          const feedback = result.feedback!;
          expect(feedback.elapsedMs).toBeLessThan(result.durationMs!);
          expect(feedback.failed).toBe(result.report!.failed);
          const selected = result.report!.cases!.filter(c => feedback.suites.some(s => c.suite === s || c.suite?.startsWith(s + '$')));
          expect(feedback.passed + feedback.failed + feedback.skipped).toBe(selected.length);
          if (feedback.suites.some(s => s.endsWith('.PetControllerTests'))) {
            expect(selected.filter(c => c.suite?.includes('$'))).toHaveLength(10);
          }
        }
      }
      if (failed.length) {
        expect(item.stage).toBe('test');
        expect(current.resolutions).toBeUndefined();
        expect(current.review).toBeUndefined();
        await expect(button('确认补测并继续')).toBeEnabled();
        await page.reload();
        await expect(button('确认补测并继续')).toBeEnabled();
        await capture(id + '-retest');
        await page.setViewportSize({ width: 360, height: 820 });
        await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 360);
        if (failed.some(r => r.tests[0].report?.failed)) {
          await expect(page.getByText('标准 ' + lastCheck + ' 补测通过', { exact: true })).toBeVisible();
          await expect(page.locator('.workflow').getByText(spec.checks[2], { exact: true })).toBeVisible();
          await expect(button('确认补测并继续')).toBeInViewport({ ratio: 1 });
        }
        await capture(id + '-retest-mobile');
        await page.setViewportSize({ width: 1440, height: 960 });
        const resumed = await submit('确认补测并继续', 'confirmFlow');
        expect(resumed.job?.kind).toBe('compare');
        expect(resumed.rounds.at(-1)!.resolutions).toMatchObject(failed.map(row => ({
          decision: 'retest', failure: row.number + '/1', target: current.target, retest: 1,
        })));
        item = await wait();
      }
      const last = item.rounds.at(-1)!;
      const comparison = last.comparisons!.at(-1)!;
      expect(comparison).toMatchObject({ base, target: current.target, run: 1, otherFailures: 0 });
      expect(comparison.cases.map(c => [c.criterion, c.status])).toEqual(numbers.map(n => [n, 'assertion']));
      expect(comparison.decision).toBeUndefined();
      expect(git(last.directory!, 'rev-parse', comparison.checkout! + '^')).toBe(base);
      expect(git(last.directory!, 'diff', '--name-only', base, comparison.checkout!).split('\n')).toEqual(sorted(spec.files.filter(testFile)));
      if (optimized) {
        const owners = spec.files.filter(testFile).map(file => file.slice('src/test/java/'.length, -5).replaceAll('/', '.'));
        expect(comparison.suites).toEqual(owners.sort());
        expect(comparison.scopeMismatch).toBeUndefined();
        expect(comparison.durationMs).toBeGreaterThan(0);
        expect(comparison.totals?.skipped).toBe(0);
        const selected = last.tests[0].report!.cases!.filter(c => owners.some(s => c.suite === s || c.suite?.startsWith(s + '$')));
        expect(selected.filter(c => c.suite?.includes('$'))).toHaveLength(10);
        expect(selected).toHaveLength(comparison.totals!.passed + comparison.totals!.failed);
      } else if (!restartTrial) {
        expect(comparison.suites).toBeUndefined();
        expect(comparison.totals).toMatchObject({ passed: 80 + prior.length, failed: numbers.length, skipped: 4 });
      }
      expect(last.review?.target).toBe(current.target);
      expect(last.deliveredAt).toBeUndefined();
      expect(git(repo, 'rev-parse', 'HEAD')).toBe(base);
      expect(git(repo, 'status', '--porcelain')).toBe('');
      expect(actions.slice(offset)).toEqual(['confirm', ...(proposal ? ['plan'] : []), 'startFlow',
        ...(restartTrial && id === 2 ? ['resumeFlow'] : []), ...(failed.length ? ['confirmFlow'] : [])]);
      console.log(JSON.stringify({ id, actions: actions.slice(offset), previous: prior.length, added: numbers.length,
        rounds: rounds.length, coverage: last.evidence?.length, state: item.stage, calls: receipts(item) }));
      await deliver(id, current.target!, prior.length, numbers.length, sorted(spec.files), item);
      prior.push(...spec.checks);
    }
    expect(prior).toHaveLength(lastCheck);
    expect(git(repo, 'rev-parse', 'HEAD~3')).toBe(first);
    expect(git(repo, 'diff', '--name-only', first, 'HEAD').split('\n')).toEqual(sorted([main, validator, tests, mvc]));
    git(repo, 'diff', '--check', first, 'HEAD');
  });
}
