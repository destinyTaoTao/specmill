import { expect, test } from '@playwright/test';
import type { Round, TaskPlan } from '../../src/shared/studio.js';
import { git, main, mvc, source, tests, validator } from './petclinic-fixture.js';
import { audit, checkChange, controller, edit, formatTrial, history, keys, paste, tab, width } from './petclinic-planning.js';
import { exercisePetclinic } from './petclinic-workbench.js';

const sorted = (files: string[]) => [...files].sort();
const approved = [main, tests, validator, mvc, controller];
// All other editable paths stay forbidden. Read-only domain references can
// include the public sample's Pet and BaseEntity definitions, for example.
const domainSource = /^src\/(main|test)\/java\/org\/springframework\/samples\/petclinic\/(owner|model)\/[A-Za-z]+\.java$/;
const testFile = (file: string) => file === tests || file === mvc;
const scope = (tasks: TaskPlan[]) => tasks.map(t => ({ worker: t.worker, files: t.files,
  context: t.context ?? [], inputs: t.inputs ?? [], checks: t.checks ?? [] }));

function checkScope(tasks: TaskPlan[], files: string[], numbers: number[]) {
  expect(sorted(tasks.flatMap(t => t.files))).toEqual(sorted(files));
  expect(tasks.every(t => (t.worker === 'codex' || t.worker === 'pi') &&
    (t.context ?? []).every(p => domainSource.test(p)) && (t.inputs ?? []).every(p => files.includes(p)))).toBe(true);
  expect([...new Set(tasks.flatMap(t => t.checks ?? []))].sort((a, b) => a - b)).toEqual(numbers);
}

function checkInputs(dev: Round) {
  for (const task of dev.tasks) {
    expect(task.status).toBe('done');
    const dir = task.directory!;
    if (!task.inputs?.length) expect(task.start).toBe(dev.parent);
    else {
      expect(git(dir, 'rev-parse', task.start + '^')).toBe(dev.parent);
      expect(git(dir, 'diff', '--name-only', dev.parent, task.start!).split('\n')).toEqual(sorted(task.inputs));
      for (const path of task.inputs) {
        const producer = dev.tasks.find(t => t.files.includes(path))!;
        expect(git(dir, 'rev-parse', task.start + ':' + path)).toBe(git(dir, 'rev-parse', producer.commit + ':' + path));
      }
    }
    expect(git(dir, 'diff', '--name-only', task.start!, task.commit!).split('\n')).toEqual(sorted(task.files));
  }
}

test('Petclinic: confirm local and agent plans, check file dependencies and repair a deferred rule', async ({ page }) => {
  test.skip(process.env.SPECMILL_REAL_PLANNING !== '1', 'Opt in to a public Petclinic checkout, Maven, Codex and Pi.');
  test.setTimeout(3600000);
  const from = process.env.SPECMILL_PETCLINIC_09;
  if (!from) throw new Error('Provide the inspected Spring Petclinic 0.9 checkout with nine local deliveries.');
  await exercisePetclinic(page, { from, depth: 10, port: 43520, initialRevision: 1, audit, inspect: checkChange, useSuggestions: true },
    async ({ repo, first, button, capture, compare, connect, deliver, follow, run, testRun, verify }) => {
      const preview = page.getByRole('region', { name: '执行计划' });
      const prior = [...history];
      const requests: string[] = [];
      page.on('request', r => {
        if (r.method() === 'POST' && r.url().includes('/issues/')) requests.push(r.postDataJSON().kind);
      });
      await connect(first, prior, keys, [1, 2, 3, 4, 5, 9, 12, 13], 95);

      async function plan(id: number, spec: typeof width, files: string[], planner?: 'codex' | 'pi') {
        const start = git(repo, 'rev-parse', 'HEAD');
        const numbers = spec.checks.map((_, i) => prior.length + i + 1);
        const offset = requests.length;
        await follow(id, spec.title, spec.scope, prior, spec.checks);
        let proposal: TaskPlan[] | undefined;
        if (planner) {
          await expect(button('生成计划')).toBeEnabled();
          await page.getByLabel('负责分工的 Agent').selectOption(planner);
          const item = await run('生成计划', 'plan');
          expect(item.events.flatMap(e => e.run ? [e.run.executor] : [])).toEqual([planner]);
          expect(item.rounds[0]).toMatchObject({ planBase: start, tasks: [] });
          proposal = item.suggestions!;
          console.log(JSON.stringify({ id, planner, plan: scope(proposal) }));
          checkScope(proposal, files, numbers);
          expect(proposal.length).toBeGreaterThan(1);
        } else {
          await expect(preview).toContainText('本机拆分');
          await expect(preview).toContainText(files.length + ' 项任务');
          if (id === 5) await expect(preview).toContainText('2 项可同时开始');
        }
        await expect(preview).toContainText('另有 ' + prior.length + ' 条沿用标准');
        await expect(preview).not.toContainText('尚未分配');
        await expect(page.locator('.task-editor')).toHaveCount(0);
        await expect(preview.getByRole('listitem')).toHaveCount(proposal?.length ?? files.length);
        expect(sorted(await preview.locator('.plan-path code').allTextContents())).toEqual(sorted(files));
        await capture(id + '-plan');
        await page.setViewportSize({ width: 360, height: 810 });
        await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 360);
        await capture(id + '-plan-mobile');
        await page.setViewportSize({ width: 1440, height: 960 });
        expect(git(repo, 'rev-parse', 'HEAD')).toBe(start);
        expect(git(repo, 'status', '--porcelain')).toBe('');
        expect(requests.slice(offset)).toEqual(planner ? ['confirm', 'plan'] : ['confirm']);
        return { proposal, numbers };
      }

      async function develop(id: number, files: string[], numbers: number[], proposal?: TaskPlan[], repair = false) {
        const base = git(repo, 'rev-parse', 'HEAD');
        const item = await run(repair ? '开始开发' : '按计划开始', 'develop');
        const dev = item.rounds.at(-1)!;
        console.log(JSON.stringify({ id, repair, actual: scope(dev.tasks), start: dev.parent }));
        checkScope(dev.tasks, files, numbers);
        if (proposal) expect(scope(dev.tasks)).toEqual(scope(proposal));
        if (!proposal && !repair) {
          for (const task of dev.tasks) {
            if (testFile(task.files[0])) {
              expect(task.worker).toBe('pi');
              expect(task.inputs).toEqual([id === 5 && task.files[0] === mvc ? validator : main]);
            } else expect(task.worker).toBe('codex');
          }
        }
        checkInputs(dev);
        const merged = (await run('合并改动', 'integrate')).rounds.at(-1)!;
        const dir = merged.directory!;
        expect(git(dir, 'rev-parse', 'HEAD')).toBe(merged.target);
        expect(git(dir, 'diff', '--no-renames', '--name-only', merged.parent, 'HEAD').split('\n')).toEqual(sorted(files));
        expect(git(repo, 'status', '--porcelain')).toBe('');
        let deferred = false;
        for (const file of files) {
          const subset = !testFile(file) ? numbers : numbers.filter(n => file === tests ? [16, 23].includes(n) : ![16, 23].includes(n));
          const ids = repair ? [] : subset.map(n => 's00' + id + 'v1c' + n + '_');
          if (checkChange(dir, base, file, ids) === 'partial') deferred = true;
        }
        git(dir, 'diff', '--check', merged.parent, 'HEAD');
        return { merged, deferred };
      }

      async function testDelivery(merged: Round, files: string[], passed: number) {
        const item = await testRun();
        const result = item.rounds.at(-1)!.tests.at(-1)!;
        if (!result.report && !result.passed && result.output.includes('Formatting violations found')) {
          expect(result).toMatchObject({ target: merged.target, command: 'mvn test', source: 'runner' });
          const listed = result.output.replaceAll('\\', '/').split('\n').map(s => s.trim());
          const bad = files.filter(path => listed.some(s => s.endsWith('/' + path)));
          expect(bad.length).toBeGreaterThan(0);
          console.log(JSON.stringify({ formatting: bad, target: merged.target }));
          await capture(item.number + '-format');
          await button('退回开发').click();
          await expect(page.getByLabel('需要修正什么')).toHaveValue(/仅按 Spring Java Format/);
          await run('退回开发', 'return');
          await expect(page.getByLabel('执行者 1')).toHaveValue('manual');
          await expect(page.getByLabel('任务名称 1')).toHaveValue('整理 Java 格式');
          for (const file of bad) await expect(button('移除 ' + file)).toBeVisible();
          await capture(item.number + '-format-plan');
          const task = (await run('创建工作目录', 'develop')).rounds.at(-1)!.tasks[0];
          expect(task).toMatchObject({ status: 'manual', start: merged.target, files: bad });
          formatTrial(task.directory!, bad);
          await run('收集改动', 'collect');
          const fixed = (await run('合并改动', 'integrate')).rounds.at(-1)!;
          expect(fixed.parent).toBe(merged.target);
          expect(git(fixed.directory!, 'diff', '--name-only', fixed.parent, 'HEAD').split('\n')).toEqual(sorted(bad));
          await verify(passed);
          await button('核对补测').click();
          const resolved = await run('确认补测已解决', 'resolveFailure');
          expect(resolved.rounds.at(-1)?.resolutions).toMatchObject([{ decision: 'retest', target: fixed.target }]);
          return fixed;
        }
        if (!result.report) console.log(result.output.slice(-1200));
        expect(result).toMatchObject({ target: merged.target, command: 'mvn test', source: 'runner', passed: true,
          report: { passed, failed: 0, skipped: 4 } });
        return merged;
      }

      async function accept(id: number, spec: typeof width, files: string[], merged: Round) {
        const suites = files.filter(testFile);
        await compare(id, merged.target!, prior.length, spec.checks.length, suites);
        // The lookup can pass for literal fullwidth data. Independently enforce
        // the frozen Java escape convention before the scripted owner signs off.
        const patch = git(merged.directory!, 'diff', '--no-ext-diff', '--unified=0',
          git(repo, 'rev-parse', 'HEAD'), merged.target!, '--', ...suites);
        expect(patch).not.toMatch(/^\+.*[Ａ-Ｚａ-ｚ０-９－]/m);
        await deliver(id, merged.target!, prior.length, spec.checks.length, sorted(files));
        prior.push(...spec.checks);
      }

      for (const [id, spec, files, planner] of [
        [2, width, [main, tests, mvc], undefined],
        [3, edit, [main, controller, mvc], 'codex'],
        [4, tab, [validator, mvc], 'pi'],
      ] as const) {
        const { numbers, proposal } = await plan(id, spec, [...files], planner);
        const { merged } = await develop(id, [...files], numbers, proposal);
        const checked = await testDelivery(merged, [...files], 95 + prior.length - history.length + spec.checks.length);
        await accept(id, spec, [...files], checked);
      }

      // Use one owner edit to exercise the failure path. Both test files and
      // the full requirement stay untouched while the validator ships in steps.
      const files = [main, validator, tests, mvc];
      const { numbers } = await plan(5, paste, files);
      await button('调整分工').click();
      const editor = page.locator('.task-editor').nth(1);
      await expect(editor.getByLabel('任务名称 2')).toHaveValue(/PetValidator/);
      await editor.getByText('任务说明与参考文件', { exact: false }).first().click();
      await editor.getByLabel('任务说明 2').fill('本轮分步实施。仅在 U+2029 检查后追加 name.contains("\\u0085")，' +
        '保持原错误。U+000B 在下一轮实现，本轮不能提前加上。按 Spring 格式在最后新增的 || 前换行，续行缩进四个制表符。');
      await button('预览计划').click();
      const { merged: initial, deferred } = await develop(5, files, numbers);
      console.log(JSON.stringify({ id: 5, deferred }));
      const checked = deferred ? await repairDeferred(initial) : await testDelivery(initial, files, 105);
      await accept(5, paste, files, checked);
      expect(prior).toHaveLength(25);
      expect(git(repo, 'rev-parse', 'HEAD~4')).toBe(first);
      expect(git(repo, 'diff', '--no-renames', '--name-only', first, 'HEAD').split('\n')).toEqual(sorted(approved));
      git(repo, 'diff', '--check', first, 'HEAD');

      async function repairDeferred(partial: Round) {
        const red = await verify(104, 1);
        const failures = red.rounds[0].tests[0].report!.cases!.filter(c => c.status === 'failed');
        expect(failures).toMatchObject([{ failureKind: 'assertion', name: expect.stringMatching(/^s005v1c25_/) }]);
        await capture('5-failed');
        await button('返修失败用例').click();
        await expect(page.getByLabel('需要修正什么')).toHaveValue(/s005v1c25_/);
        await run('退回开发', 'return');
        await expect(page.getByText(/标准 25 未通过。只读参考 PetControllerTests/)).toBeVisible();
        await capture('5-repair');
        await button('只修实现').click();
        const { merged: fixed } = await develop(5, [validator], [25], undefined, true);
        expect(fixed.tasks).toMatchObject([{ worker: 'codex', files: [validator], context: [mvc], checks: [25], instructions: '' }]);
        expect(fixed.parent).toBe(partial.target);
        for (const file of [main, tests, mvc]) expect(source(fixed.directory!, 'HEAD', file)).toBe(source(partial.directory!, 'HEAD', file));
        await verify(105);
        await button('核对补测').click();
        const resolved = await run('确认补测已解决', 'resolveFailure');
        expect(resolved.rounds.at(-1)?.resolutions).toMatchObject([{ decision: 'retest', target: fixed.target }]);
        return fixed;
      }
    });
});
