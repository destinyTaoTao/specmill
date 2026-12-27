import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { TicketView } from '../../src/shared/studio.js';
import { checkFixture } from '../fixtures/studio-arithmetic.js';

// Explicit opt-in only. No model double, existing workbench, or user repository.
test('real Chrome delivery with Codex and Pi on the installed workbench', async ({ page }) => {
  test.skip(process.env.SPECMILL_REAL_STUDIO_WEB !== '1', 'Requires two configured local agents and may incur charges.');
  test.setTimeout(900000);
  const pkg = resolve(process.env.SPECMILL_TEST_PACKAGE_DIR ?? '.');
  const { buildApp } = await import(pathToFileURL(join(pkg, 'dist-server/server/app.js')).href) as typeof import('../../src/server/app.js');
  const root = await mkdtemp(join(await realpath(tmpdir()), 'specmill-live-web-'));
  const repo = join(root, 'sum');
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Trial',
    '-c', 'user.email=trial@example.invalid', '-c', 'core.hooksPath=disabled', '-c', 'commit.gpgSign=false', ...args],
  { windowsHide: true, encoding: 'utf8' }).trim();
  const port = 43419, origin = 'http://127.0.0.1:' + port;
  const env = ['SPECMILL_CODEX_BIN', 'SPECMILL_PI_BIN', 'SPECMILL_PI_MODEL'];
  const previous = env.map(name => process.env[name]);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const screenshot = async (name: string) => {
    if (process.env.SPECMILL_STUDIO_CAPTURES) await page.screenshot({
      path: join(process.env.SPECMILL_STUDIO_CAPTURES, 'live-' + name + '.png'), animations: 'disabled', fullPage: true,
    });
  };
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => { if (response.status() >= 500) errors.push(new URL(response.url()).pathname); });
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;
  try {
    ['SPECMILL_REAL_CODEX', 'SPECMILL_REAL_PI', 'SPECMILL_REAL_PI_MODEL'].forEach((source, i) => {
      if (process.env[source]) process.env[env[i]] = process.env[source];
    });
    await mkdir(repo);
    git('init', '-q'); git('config', 'core.autocrlf', 'false');
    await writeFile(join(repo, 'sum.cjs'), 'module.exports = () => 0;\n');
    await writeFile(join(repo, 'sum.test.cjs'), '// Add node:test checks here.\n');
    git('add', '.'); git('commit', '-qm', 'synthetic example');
    const initial = git('rev-parse', 'HEAD');
    const launchToken = randomUUID();
    app = await buildApp({ port, dataDir: join(root, 'store'), webDir: join(pkg, 'dist'),
      ownerToken: randomUUID(), agentToken: randomUUID(), launchToken });
    await app.listen({ host: '127.0.0.1', port });
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto(origin + '/#start=' + launchToken);
    await page.getByLabel('项目名称').fill('整数工具');
    await page.getByLabel('项目目录').fill(repo);
    await button('创建项目').click();
    await page.getByLabel('需求标题').fill('两个整数相加');
    await page.getByLabel('需求描述').fill('sum.cjs 使用 CommonJS 导出整数加法函数。两个输入都是 -100 到 100 的整数。用 node:test 覆盖正数、负数和零。不要其他依赖。');
    await button('创建需求').click();
    await expect(button('帮我梳理')).toBeVisible();
    // Every mutation goes through a visible control. Only inspect the returned
    // ticket and poll the same read endpoint as the UI to await long model jobs.
    const run = async (action: string, kind: string) => {
      const endpoint = origin + '/api/v1/studio/issues/' + new URL(page.url()).hash.split('/')[2];
      const result = page.waitForResponse(r => r.url() === endpoint && r.request().method() === 'POST' &&
        r.request().postDataJSON().kind === kind, { timeout: 30000 });
      await button(action).click({ timeout: 25000 });
      const response = await result;
      expect(response.status()).toBe(200);
      let issue: TicketView = await response.json();
      if (issue.job) await expect.poll(async () => {
        issue = await (await page.request.get(endpoint)).json();
        return !!issue.job;
      }, { timeout: 300000, intervals: [700, 1500, 2000] }).toBe(false);
      console.log(JSON.stringify({ kind, stage: issue.stage, error: issue.errorCode,
        workers: issue.events.flatMap(e => e.run ? [e.run.executor] : []) }));
      expect(issue.error).toBeUndefined();
      return issue;
    };
    await page.getByLabel('梳理需求的 Agent').selectOption('pi');
    await page.getByLabel('附上项目文件名').check();
    const draft = await run('帮我梳理', 'refine');
    await expect(page.getByLabel('验收标准')).toHaveValue(draft.criteria.join('\n'), { timeout: 15000 });
    await screenshot('refine');
    // Owner choices for this reproducible fixture are fixed across model runs.
    while (await button('移除问题 1').count()) await button('移除问题 1').click();
    await page.getByLabel('要实现什么').fill('返回整数之和。sum.cjs 使用 CommonJS 直接 module.exports = (a, b) => a + b。');
    const scope = page.getByLabel('范围与限制');
    if (!await scope.isVisible()) await page.getByText('范围与限制', { exact: true }).click();
    await scope.fill('两个参数都是 -100 到 100 的整数，不需要校验和类型转换。');
    const criteria = ['用 node:test 验证正数和零相加的结果', '用 node:test 验证负数相加，包含第二个参数为负数'];
    await page.getByLabel('验收标准').fill(criteria.join('\n'));
    await run('确认需求，进入开发', 'confirm');
    const inline = await button('生成计划').isVisible();
    if (!inline) await button('帮我分工').click();
    await page.getByLabel('负责分工的 Agent').selectOption('codex');
    const plan = await run(inline ? '生成计划' : '生成分工', 'plan');
    expect(plan.suggestions?.length).toBeGreaterThan(0);
    if (plan.suggestions!.length > 1) await button('调整分工').click();
    const editors = page.locator('.task-editor');
    await expect(page.getByLabel('任务名称 1')).toHaveValue(plan.suggestions![0].title, { timeout: 15000 });
    await expect(page.getByLabel('任务名称 1')).toBeEnabled();
    await screenshot('plan');
    while (await editors.count() > 1) await button('删除任务 2').click();
    await button('添加任务').click();
    const assignments = [
      ['codex', '实现加法', 'sum.cjs', '只实现需求中的加法函数，测试由另一任务完成。'],
      ['pi', '验证加法', 'sum.test.cjs', "使用 const test = require('node:test')、const assert = require('node:assert/strict') 和 const sum = require('./sum.cjs')。按两条标准分别写带标记的测试，直接用 assert.strictEqual 检查正数、负数、零、-100、100 和第二个参数为负数。不用循环、数组和外部模块。"],
    ];
    for (const [i, [worker, task, file, instructions]] of assignments.entries()) {
      const edit = editors.nth(i);
      await edit.locator('summary').filter({ hasText: '任务说明与参考文件' }).click();
      const remove = edit.getByRole('button', { name: /^(移除|取消参考) / });
      while (await remove.count()) await remove.first().click();
      await edit.getByLabel('执行者 ' + (i + 1)).selectOption(worker);
      await edit.getByLabel('任务名称 ' + (i + 1)).fill(task);
      const input = edit.getByLabel('要修改的文件 ' + (i + 1));
      await input.fill(file); await input.press('Enter');
      await expect(button('移除 ' + file)).toBeVisible();
      await edit.getByLabel('任务说明 ' + (i + 1)).fill(instructions);
    }
    await editors.nth(1).getByText('参考本轮结果', { exact: true }).click();
    await page.getByRole('checkbox', { name: '参考任务 1 的 sum.cjs' }).check();
    await screenshot('selected-result');
    const delivery = await run('按分工开发', 'develop');
    const tasks = delivery.rounds[0].tasks;
    expect(tasks.map(t => t.status)).toEqual(['done', 'done']);
    expect(tasks[0].directory).not.toBe(tasks[1].directory);
    expect(tasks[1].inputs).toEqual(['sum.cjs']);
    expect(tasks[1].start).not.toBe(initial);
    const blob = (id: string) => git('-C', tasks[1].directory!, 'rev-parse', id + ':sum.cjs');
    expect(blob(tasks[1].start!)).toBe(blob(tasks[0].commit!));
    expect(blob(tasks[1].start!)).not.toBe(blob(initial));
    expect(git('-C', tasks[1].directory!, 'diff', '--name-only', tasks[1].start!, tasks[1].commit!)).toBe('sum.test.cjs');
    expect(git('status', '--porcelain')).toBe('');
    await screenshot('delivered-input');
    const merged = await run('合并改动', 'integrate');
    const round = merged.rounds[0];
    await checkFixture(round.directory!);
    await page.getByLabel(/我信任/).check();
    const tested = await run('运行测试', 'test');
    expect(tested.rounds[0].evidence).toMatchObject([{ criterion: 1, via: 'case' }, { criterion: 2, via: 'case' }]);
    await expect(page.getByLabel('评审人 1')).toHaveValue('codex', { timeout: 15000 });
    await expect(page.getByLabel('评审人 2')).toHaveValue('pi');
    const reviewed = await run('发起并行评审', 'review');
    expect(reviewed.rounds[0].review).toMatchObject({ target: round.target, state: 'approved' });
    expect(reviewed.events.filter(e => e.run)).toHaveLength(8);
    await expect(button('确认交付')).toBeEnabled({ timeout: 15000 });
    await screenshot('accept');
    const done = await run('确认交付', 'accept');
    expect(done.stage).toBe('done');
    expect(done.rounds[0].publication?.mode).toBe('add');
    expect(git('status', '--porcelain')).toBe('');
    await button('应用到项目').click();
    const applied = await run('确认写入', 'apply');
    expect(applied.applied).toBe(true);
    expect(git('rev-parse', 'HEAD')).toBe(initial);
    expect(git('diff', '--cached', '--name-only')).toBe('');
    await button('查看项目规格').click();
    await expect(page.getByText('2 个文件有差异', { exact: true })).toBeVisible();
    await checkFixture(repo);
    git('add', 'sum.cjs', 'sum.test.cjs'); git('commit', '-qm', 'accept synthetic work');
    await button('重新核对').click();
    await expect(page.getByText('交付文件一致', { exact: true })).toBeVisible();
    expect(await readFile(join(done.folder, '..', 'PROJECT.md'), 'utf8')).toContain(git('rev-parse', 'HEAD'));
    await screenshot('project');
    await button('查看来源 S-001').click();
    await button('发起后续变更').click();
    await page.getByLabel('需求标题').fill('增加相反数的回归用例');
    await button('创建需求').click();
    await button('编辑全部标准').click();
    await expect(page.getByLabel('验收标准')).toHaveValue(criteria.join('\n'));
    const additional = '用 node:test 验证 100 和 -100 以两种顺序相加都等于零';
    await page.getByLabel('要实现什么').fill('保持整数加法和已有验证，补充相反数测试。只修改 sum.test.cjs，按本次三条标准分别写测试。');
    await page.getByLabel('验收标准').fill([...criteria, additional].join('\n'));
    await run('确认需求，进入开发', 'confirm');
    await expect(page.getByLabel('任务名称 1')).toBeVisible({ timeout: 15000 });
    await page.getByLabel('执行者 1').selectOption('pi');
    const file = page.getByLabel('要修改的文件 1');
    await file.fill('sum.test.cjs'); await file.press('Enter');
    await expect(page.getByText('预计影响 1 组规则')).toBeVisible();
    await page.getByText('任务说明与参考文件').click();
    await page.getByLabel('任务说明 1').fill('保留原有两条标准下的所有测试、名称和断言不变。只追加一个带本轮 spec.testMarkers[2] 的测试，直接用 assert.strictEqual 验证两种顺序。不用循环、数组和外部模块。');
    const reference = page.getByLabel('参考文件 1');
    await reference.fill('sum.cjs'); await reference.press('Enter');
    await screenshot('follow-up');
    await run('开始开发', 'develop');
    const next = await run('合并改动', 'integrate');
    const follow = next.rounds[0];
    expect(follow.files).toEqual(['sum.test.cjs']);
    expect(follow.inheritedFiles).toEqual(['sum.cjs']);
    await checkFixture(follow.directory!);
    await expect(page.getByLabel(/我信任/)).toHaveCount(0);
    const regression = await run('信任并运行 node --test', 'test');
    expect(regression.rounds[0].evidence?.map(e => e.criterion)).toEqual([1, 2, 3]);
    expect(regression.rounds[0].evidence?.map(e => !!e.regression)).toEqual([true, true, false]);
    const review = await run('发起并行评审', 'review');
    expect(review.rounds[0].review).toMatchObject({ target: follow.target, state: 'approved' });
    await expect(button('确认交付')).toBeDisabled({ timeout: 15000 });
    await expect(page.getByText('保留原有 2 条标准')).toBeVisible();
    await screenshot('replace');
    await page.getByLabel(/我已核对.*替代/).check();
    const replaced = await run('确认交付', 'accept');
    expect(replaced.rounds[0].publication).toMatchObject({ mode: 'replace', basis: done.rounds[0].publication!.key });
    const original = await readFile(join(repo, 'sum.cjs'));
    await button('应用到项目').click();
    const written = await run('确认写入', 'apply');
    expect(written.applied).toBe(true);
    expect(git('diff', '--name-only')).toBe('sum.test.cjs');
    // Deliberately drop the inherited code in this disposable repository.
    await writeFile(join(repo, 'sum.cjs'), 'module.exports = () => 0;\n');
    git('add', 'sum.cjs', 'sum.test.cjs'); git('commit', '-qm', 'simulate missing predecessor');
    await button('查看项目规格').click();
    await expect(page.getByText('1 个文件有差异', { exact: true })).toBeVisible();
    await page.getByText('交付依据', { exact: true }).click();
    await expect(page.getByText(/与原项目提交有差异.*sum\.cjs/)).toBeVisible();
    await screenshot('inherited');
    await button('查看来源 S-002').click();
    await button('发起后续变更').click();
    await page.getByLabel('需求标题').fill('继续核对边界条件');
    await button('创建需求').click();
    await expect(page.getByLabel('验收标准')).toHaveValue([...criteria, additional].join('\n'));
    await run('确认需求，进入开发', 'confirm');
    await expect(button('从上次交付继续')).toBeVisible();
    await expect(button('开始开发')).toHaveCount(0);
    await screenshot('choose-start');
    await writeFile(join(repo, 'sum.cjs'), original);
    git('add', 'sum.cjs'); git('commit', '-qm', 'include predecessor');
    await button('已在项目中提交，重新检查').click();
    await expect(page.getByLabel('任务名称 1')).toBeVisible({ timeout: 15000 });
    await button('项目文档').click();
    await expect(page.getByText('交付文件一致', { exact: true })).toBeVisible();
    await expect(page.getByText('版本记录 · 2', { exact: true })).toBeVisible();
    await checkFixture(repo);
    await screenshot('verified');
    expect(errors).toEqual([]);
  } finally {
    await app?.close();
    previous.forEach((v, i) => { if (v === undefined) delete process.env[env[i]]; else process.env[env[i]] = v; });
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
