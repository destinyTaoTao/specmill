import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { buildApp } from '../../src/server/app.js';
import type { TicketView } from '../../src/shared/studio.js';
import { rm } from './cleanup.js';

async function start(page: Page, review: 'approve' | 'dispute' | 'repair' | 'split' | 'continuous' = 'approve') {
  const dispute = review === 'dispute';
  page.setDefaultTimeout(9000);
  const root = await mkdtemp(join(tmpdir(), 'specmill-console-'));
  const repo = join(root, 'checkout'); await mkdir(repo);
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'core.hooksPath=disabled', '-c', 'core.autocrlf=false', '-c', 'commit.gpgSign=false', ...args], { windowsHide: true, encoding: 'utf8' }).trim();
  git('init', '-q'); git('config', 'core.autocrlf', 'false');
  await writeFile(join(repo, 'sum.cjs'), 'module.exports = () => 0;\n');
  git('add', '.'); git('commit', '-qm', 'initial');
  const app = await buildApp({ dataDir: join(root, 'data'), port: 43418, ownerToken: 'test-only', agentToken: 'test-cli',
    launchToken: 'temporary-login', webDir: resolve('dist'), studio: { ask: async ({ purpose, worker, prompt }) => {
      if (purpose === 'plan' && review === 'split') return JSON.stringify({ tasks: [
        { title: '检验两件商品的价格合计是否正确', worker: 'pi', files: ['sum.test.cjs'], inputs: ['sum.cjs'], checks: [1], instructions: '断言加法的结果' },
        { title: '计算实付金额并导出订单合计函数', worker: 'codex', files: ['sum.cjs'], checks: [1], instructions: '直接导出加法函数' },
        { title: '更新示例', worker: 'manual', files: ['README.md'], instructions: '补充实际用法' },
      ] });
      if (purpose === 'refine') return JSON.stringify({ goal: '计算两项价格之和', scope: '按分计算',
        criteria: ['10 加 20 等于 30'], questions: ['需要小数吗？'], tasks: [
          { title: '实现加法', files: ['sum.cjs'], worker: 'codex' }, { title: '补上自动化用例', files: ['sum.test.cjs'], worker: 'pi' },
        ] });
      if (purpose === 'develop' && worker === 'pi' && prompt.includes('增加零元订单')) {
        const files = JSON.parse(prompt.split('\nDATA\n').at(-1)!).files;
        const existing = files.find((f: { path: string }) => f.path === 'sum.test.cjs');
        return JSON.stringify({ summary: '补充零元订单', edits: [{ path: 'sum.test.cjs', content: existing.content +
          "require('node:test')('zero',()=>require('node:assert').equal(require('./sum.cjs')(0,0),0));\n" }] });
      }
      if (purpose === 'develop') return JSON.stringify({ summary: '已完成', edits: [worker === 'codex' ?
        { path: 'sum.cjs', content: 'module.exports = (a,b) => a+b;\n' } :
        { path: 'sum.test.cjs', content: "require('node:test')('" + (review === 'continuous' ? '[S-001.V1.C1] ' : '') +
          "sum',()=>require('node:assert').equal(require('./sum.cjs')(10,20),30));\n" }] });
      if (review === 'repair' && purpose === 'review') return JSON.stringify({
        summary: '需要补齐边界测试', findings: ['检查优惠后的实付金额\n保留多行重现步骤。', '检查门槛含等号', '补充零元订单', '验证满减后差一分'],
      });
      if (review === 'repair' && purpose === 'discuss') return JSON.stringify({
        reasoning: '双方意见都要处理', fix: ['A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'B4'],
      });
      if (dispute && purpose === 'review') return JSON.stringify({ summary: worker === 'codex' ? '基础实现正确' : '缺少零价覆盖',
        findings: worker === 'pi' ? ['补充零价商品用例'] : [] });
      if (purpose === 'review') return JSON.stringify({ summary: worker === 'codex' ? '实现符合预期' : '已检查边界', findings: [] });
      if (dispute && purpose === 'discuss') {
        const revise = worker === 'pi' || prompt.includes('再检查零价');
        return JSON.stringify({ reasoning: revise ? '同意补充验证' : '目前已符合标准', fix: revise ? ['B1'] : [] });
      }
      if (dispute && purpose === 'plan') return JSON.stringify({
        tasks: [{ title: '补充零价边界测试', files: ['total.test.cjs'], worker: 'manual' }],
      });
      return JSON.stringify({ reasoning: '两份意见一致', fix: [] });
    } },
  });
  const errors: string[] = [];
  app.addHook('onError', async (request, _reply, error) => {
    if (request.url.includes('/handoff')) errors.push(error.message);
  });
  await app.listen({ host: '127.0.0.1', port: 43418 });
  page.on('pageerror', err => errors.push(err.message));
  const screenshot = async (name: string) => {
    if (process.env.SPECMILL_STUDIO_CAPTURES) await page.screenshot({
      path: join(process.env.SPECMILL_STUDIO_CAPTURES, name + '.png'), animations: 'disabled', fullPage: true,
    });
  };
  const finish = async () => {
    await app.close(); await rm(root, { recursive: true, force: true, maxRetries: 4 }); expect(errors).toEqual([]);
  };
  return { finish, repo, root, git, screenshot, origin: 'http://127.0.0.1:43418/' };
}

async function openPlan(page: Page, origin: string, repo: string) {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto(origin + '#start=temporary-login');
  await page.getByLabel('项目名称').fill('青羽记账');
  await page.getByLabel('项目目录').fill(repo);
  await button('创建项目').click();
  await page.getByLabel('需求标题').fill('计算订单总价');
  await button('创建需求').click();
  await button('帮我梳理').click();
  await page.getByLabel('需要小数吗？').fill('只需要整数');
  await button('确认需求，进入开发').click();
  await expect(button('开始并行开发')).toBeEnabled();
}

test('warns before exceeding the criteria limit without discarding any input', async ({ page }) => {
  const { origin, finish } = await start(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await page.goto(origin + '#start=temporary-login');
    await page.getByLabel('项目名称').fill('订单');
    await button('创建项目').click();
    await page.getByLabel('需求标题').fill('多轮回归');
    await button('创建需求').click();
    const input = page.getByLabel('验收标准', { exact: true });
    const all = Array.from({ length: 61 }, (_, i) => '订单 ' + (i + 1));
    await input.fill(all.join('\n'));
    await expect(page.getByRole('alert')).toContainText('已超出 1 条');
    for (const name of ['保存草案', '帮我梳理', '确认需求，进入开发']) await expect(button(name)).toBeDisabled();
    await expect(input).toHaveValue(all.join('\n'));
    await input.fill(all.slice(0, 60).join('\n'));
    await expect(button('帮我梳理')).toBeDisabled();
    await expect(button('确认需求，进入开发')).toBeEnabled();
    await input.fill(all.slice(0, 31).join('\n'));
    await expect(button('帮我梳理')).toBeEnabled();
    await button('确认需求，进入开发').click();
    await expect(page.getByText('目标与验收标准 · 31', { exact: true })).toBeVisible();
  } finally { await finish(); }
});

test('opts into a continuous run on the exact preview and leaves delivery to the owner', async ({ page }) => {
  const { repo, git, origin, screenshot, finish } = await start(page, 'continuous');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await writeFile(join(repo, 'sum.test.cjs'), '// initial\n');
    git('add', '.'); git('commit', '-qm', 'node tests');
    await openPlan(page, origin, repo);
    await button('预览计划').click();
    const option = page.getByRole('checkbox', { name: '连续执行到待交付' });
    await expect(option).toBeVisible();
    await expect(option).not.toBeChecked();
    await option.check();
    await expect(page.locator('.workflow')).toContainText('node --test');
    await expect(page.locator('.workflow')).toContainText('Codex 和 Pi');
    await button('调整分工').click();
    await button('预览计划').click();
    await expect(option).not.toBeChecked();
    await option.check();
    await screenshot('flow-authorize');
    await page.setViewportSize({ width: 350, height: 820 });
    await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 350);
    await screenshot('flow-mobile');
    await button('连续执行').click();
    await expect(button('停止')).toBeEnabled();
    await expect(button('停止')).toBeInViewport({ ratio: 1, timeout: 3000 });
    await screenshot('flow-running');
    const id = new URL(page.url()).hash.split('/')[2];
    const read = async (): Promise<TicketView> => (await page.request.get(origin + 'api/v1/studio/issues/' + id)).json();
    await button('停止').click();
    await expect(button('继续执行')).toBeVisible({ timeout: 10000 });
    await page.reload();
    await expect(button('继续执行')).toBeEnabled();
    await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 350);
    await screenshot('flow-paused');
    expect((await read()).job).toBeUndefined();
    await button('继续执行').click();
    await expect(button('停止')).toBeEnabled();
    await page.reload();
    await expect.poll(async () => (await read()).stage, { timeout: 30000 }).toBe('accept');
    await expect(page.getByText('请核对验收标准和测试结果，再确认交付。')).toBeVisible();
    const issue = await read();
    expect(issue.rounds[0].review?.state).toBe('approved');
    expect(issue.rounds[0].deliveredAt).toBeUndefined();
    expect(git('status', '--porcelain')).toBe('');
  } finally { await finish(); }
});

test('previews a proposed plan, checks dependencies and starts exactly the edited work', async ({ page }) => {
  const { repo, git, origin, screenshot, finish } = await start(page, 'split');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await page.goto(origin + '#start=temporary-login');
    await page.getByLabel('项目名称').fill('价格');
    await page.getByLabel('项目目录').fill(repo);
    await button('创建项目').click();
    await page.getByLabel('需求标题').fill('计算价格并更新使用示例');
    await button('创建需求').click();
    await page.getByLabel('验收标准').fill('10 加 20 得到 30\n示例可以复现');
    await button('确认需求，进入开发').click();
    await expect(page.getByText(/最多 600 个文件名/)).toBeVisible();
    await expect(page.getByLabel('负责分工的 Agent')).toHaveValue('codex');
    await button('生成计划').click();
    const preview = page.getByRole('region', { name: '执行计划' });
    await expect(preview).toBeVisible();
    await expect(page.locator('.task-editor')).toHaveCount(0);
    await expect(preview).toContainText('2 项可同时开始');
    await expect(preview).toContainText('最多调用 Agent 2 次');
    await expect(preview).toContainText('等任务 2 完成');
    await expect(preview).toContainText('标准 2 尚未分配');
    await expect(preview).toContainText('新建 sum.test.cjs');
    await expect(preview.getByRole('listitem').first()).toContainText('计算实付金额');
    const id = new URL(page.url()).hash.split('/')[2];
    const read = async (): Promise<TicketView> => (await page.request.get(origin + 'api/v1/studio/issues/' + id)).json();
    const proposed = await read();
    expect(proposed.rounds[0].tasks).toHaveLength(0);
    await screenshot('plan-split');
    await page.setViewportSize({ width: 320, height: 805 });
    const names = preview.locator('.plan-owner');
    await expect(names).toHaveCount(3);
    expect(await names.evaluateAll(labels => labels.map(label => {
      const range = document.createRange();
      range.selectNodeContents(label.lastChild!);
      return range.getClientRects().length;
    }))).toEqual([1, 1, 1]);
    await preview.getByText('说明与参考文件').first().click();
    await expect(preview.getByText('直接导出加法函数')).toBeVisible();
    await expect(preview.getByText('标准 2 尚未分配')).toBeInViewport();
    await preview.getByText('标准 2 尚未分配').click();
    await expect(preview.getByText('2. 示例可以复现')).toBeVisible();
    await preview.getByText('标准 2 尚未分配').click();
    await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 320);
    await screenshot('plan-split-mobile');
    await button('调整分工').click();
    await page.locator('.task-editor').nth(2).getByText('负责标准', { exact: true }).click();
    await page.getByLabel('任务 3 负责标准 2').check();
    await button('预览计划').click();
    await expect(preview).not.toContainText('尚未分配');
    expect((await read()).version).toBe(proposed.version);
    await button('保存分工').click();
    await expect(page.getByText('分工已保存到开发文档')).toBeVisible();
    await writeFile(join(repo, 'later.cjs'), 'unrelated');
    git('add', '.'); git('commit', '-qm', 'new base');
    await page.reload();
    await expect(button('按计划开始')).toBeDisabled();
    await expect(preview).toContainText('标准 2');
    await button('确认新起点').click();
    await expect(button('按计划开始')).toBeEnabled();
    await button('按计划开始').click();
    await expect(button('收集改动')).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('已完成', { exact: true }).first()).toBeVisible({ timeout: 20000 });
    await expect.poll(async () => (await read()).rounds[0].tasks.map(t => t.status), { timeout: 25000 })
      .toEqual(['done', 'done', 'manual']);
    const result = await read();
    expect(result.rounds[0].tasks.map(t => t.checks)).toEqual([[1], [1], [2]]);
    expect(result.base).toBe(git('rev-parse', 'HEAD'));
    expect(result.rounds[0].tests).toEqual([]);
    expect(git('status', '--porcelain')).toBe('');
  } finally { await finish(); }
});

test('opens a local split without a planning call and keeps manual and baseline alternatives', async ({ page }) => {
  const { repo, git, origin, screenshot, finish } = await start(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const submitted: string[] = [];
  page.on('request', r => {
    if (r.method() === 'POST' && r.url().includes('/issues/')) submitted.push(r.postDataJSON().kind);
  });
  try {
    for (const path of ['tax.cjs', 'tax.test.cjs', 'sum.test.cjs']) await writeFile(join(repo, path), '// original\n');
    git('add', '.'); git('commit', '-qm', 'tax module');
    await page.goto(origin + '#start=temporary-login');
    await page.getByLabel('项目名称').fill('订单');
    await page.getByLabel('项目目录').fill(repo);
    await button('创建项目').click();
    await page.getByLabel('需求标题').fill('计算总价和税费');
    await page.getByLabel('需求描述').fill('涉及 sum.cjs、tax.cjs、sum.test.cjs、tax.test.cjs');
    await button('创建需求').click();
    await page.getByLabel('验收标准').fill('sum 支持空订单\ntax 使用整数');
    await button('确认需求，进入开发').click();
    const preview = page.getByRole('region', { name: '执行计划' });
    await expect(preview).toContainText('本机拆分');
    await expect(preview).toContainText('4 项任务 · 2 项可同时开始 · 开发最多调用 Agent 4 次');
    await page.setViewportSize({ width: 350, height: 800 });
    const flow = page.getByRole('checkbox', { name: '连续执行到待交付' });
    await expect(flow).toBeInViewport({ ratio: 1, timeout: 3000 });
    await flow.check();
    await expect(preview).toContainText('全程最多调用 Agent 9 次');
    await expect(preview).not.toContainText('开发最多调用');
    await expect(page.getByText(/交付与写回由你确认/)).toBeInViewport({ ratio: 1 });
    await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 350);
    await screenshot('flow-four-mobile');
    await flow.uncheck();
    await page.setViewportSize({ width: 1440, height: 960 });
    await expect(preview.getByRole('listitem').last()).toContainText('等任务 2 完成 · 标准 2');
    await expect(preview).not.toContainText('尚未分配');
    await screenshot('plan-local');
    expect(submitted).toEqual(['confirm']);
    await button('核验已有功能').click();
    await button('返回开发分工').click();
    await button('调整分工').click();
    await expect(page.getByLabel('任务名称 2')).toHaveValue(/tax.cjs/);
    await page.getByLabel('任务名称 2').fill('处理税额取整');
    const original = git('rev-parse', 'HEAD');
    await writeFile(join(repo, 'later.cjs'), 'unrelated');
    git('add', '.'); git('commit', '-qm', 'new base before saving the draft');
    await page.reload();
    await expect(page.getByLabel('任务名称 2')).toHaveValue('处理税额取整');
    await button('预览计划').click();
    await expect(preview).toContainText('处理税额取整');
    await expect(button('按计划开始')).toBeDisabled();
    await expect(page.getByText('分工起点 ' + original.slice(0, 9), { exact: false })).toBeVisible();
    await button('确认新起点').click();
    await expect(page.getByText('分工已保存到开发文档')).toBeVisible();
    await page.reload();
    await expect(preview).toContainText('处理税额取整');
    await expect(preview).not.toContainText('本机拆分');
    expect(submitted).toEqual(['confirm', 'savePlan']);
    expect(git('status', '--porcelain')).toBe('');
  } finally { await finish(); }
});

test('can verify existing code after assisted planning without losing a draft when switching back', async ({ page }) => {
  const { repo, git, origin, finish } = await start(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await openPlan(page, origin, repo);
    const title = page.getByLabel('任务名称 1');
    await expect(button('核验已有功能')).toBeEnabled();
    await title.fill('先确认已有金额计算');
    await button('核验已有功能').click();
    await expect(page.getByText(/将清除未执行的开发分工/)).toBeVisible();
    await button('返回开发分工').click();
    await expect(title).toHaveValue('先确认已有金额计算');
    await page.reload();
    await button('核验已有功能').click();
    const field = page.getByLabel('核验文件', { exact: true });
    await field.fill('sum.cjs'); await field.press('Enter');
    await button('准备测试').click();
    await expect(button('运行测试')).toBeDisabled({ timeout: 17000 });
    await expect(page.getByLabel('测试方式')).toHaveValue('');
    await expect(page.getByLabel(/我信任/)).toHaveCount(0);
    await expect(button('复制测试任务')).toBeDisabled();
    const item: TicketView = await (await page.request.get(origin + 'api/v1/studio/issues/' + new URL(page.url()).hash.split('/')[2])).json();
    expect(item.suggestions).toBeUndefined();
    expect(item.rounds[0]).toMatchObject({ tasks: [], files: ['sum.cjs'], baseline: true, tests: [] });
    expect(await page.evaluate(id => sessionStorage.getItem('studio:draft:' + id + ':plan:1'), item.id)).toBeNull();
    expect(git('status', '--porcelain')).toBe('');
  } finally { await finish(); }
});

test('keeps verification available after revising a requirement before the first task', async ({ page }) => {
  const { repo, origin, finish, git } = await start(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await openPlan(page, origin, repo);
    await button('需求操作').click();
    await button('变更需求').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('仍可核验已有功能');
    await dialog.getByLabel('变更原因').fill('先核验现有代码');
    await dialog.getByRole('button', { name: '变更需求' }).click();
    await page.getByLabel('验收标准').fill('当前实现返回 0');
    await button('确认需求，进入开发').click();
    await page.getByText('查看需求变更原因', { exact: true }).click();
    await expect(page.locator('.workflow')).toContainText('先核验现有代码');
    await button('核验已有功能').click();
    const field = page.getByLabel('核验文件', { exact: true });
    await field.fill('sum.cjs'); await field.press('Enter');
    await button('准备测试').click();
    await expect(button('运行测试')).toBeDisabled({ timeout: 20000 });
    await page.reload();
    await expect(button('查看核验文件')).toBeVisible();
    await button('退回开发').click();
    await dialog.getByLabel('需要修正什么').fill('按新要求补测试');
    await dialog.getByRole('button', { name: '退回开发' }).click();
    await expect(page.getByLabel('执行者 1')).toBeEnabled();
    await expect(button('核验已有功能')).toHaveCount(0);
    expect(git('status', '--porcelain')).toBe('');
  } finally { await finish(); }
});

test('brings an existing repository into verification without editing, applying or downloading a patch', async ({ page }) => {
  const { repo, git, origin, screenshot, finish } = await start(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true }).last();
  try {
    await writeFile(join(repo, 'sum.test.cjs'), "require('node:test')('起始金额为零',()=>require('node:assert').equal(require('./sum.cjs')(),0));\n");
    git('add', 'sum.test.cjs'); git('commit', '-qm', 'existing feature');
    const base = git('rev-parse', 'HEAD');
    await page.goto(origin + '#start=temporary-login');
    await page.getByLabel('项目目录').fill(repo);
    await expect(page.getByLabel('项目名称')).toHaveValue('checkout');
    await button('创建项目').click();
    await page.getByLabel('需求标题').fill('核对现有金额规则');
    await button('创建需求').click();
    await page.getByLabel('验收标准').fill('起始金额为零');
    await button('确认需求，进入开发').click();
    await button('核验已有功能').click();
    await expect(button('开始开发')).toHaveCount(0);
    await expect(button('准备测试')).toBeDisabled();
    for (const file of ['sum.cjs', 'sum.test.cjs']) {
      const input = page.getByLabel('核验文件', { exact: true });
      await input.fill(file); await input.press('Enter');
    }
    await page.setViewportSize({ width: 375, height: 812 });
    await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 375);
    await screenshot('existing-files-mobile');
    await button('准备测试').click();
    await expect(button('运行测试')).toBeDisabled({ timeout: 20000 });
    await page.getByLabel(/我信任/).check();
    await button('运行测试').click();
    await expect(page.getByText(/所选的 2 个文件/)).toBeVisible({ timeout: 18000 });
    await button('发起并行评审').click();
    await button('确认交付').click({ timeout: 16000 });
    await expect(button('发起后续变更')).toBeVisible();
    await expect(button('下载补丁')).toHaveCount(0);
    await expect(button('应用到项目')).toHaveCount(0);
    await button('查看核验文件').click();
    await expect(page.getByText('sum.test.cjs', { exact: true }).first()).toBeVisible();
    await expect(button('下载补丁')).toHaveCount(0);
    const deliveredUrl = page.url();
    await button('当前步骤').click();
    await button('返回需求看板').click();
    await button('新建需求').click();
    await page.getByLabel('需求标题').fill('金额规则再核对');
    await button('沿用 S-001').click();
    const second = await page.context().newPage();
    try {
      await second.goto(deliveredUrl);
      await second.getByRole('button', { name: '当前步骤', exact: true }).click();
      await second.getByRole('button', { name: '发起后续变更' }).click();
      await second.getByLabel('需求标题').fill('另一条后续变更');
      await second.getByRole('button', { name: '创建需求' }).click();
      await expect(second.getByLabel('新增验收标准')).toBeVisible();
    } finally { await second.close(); }
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    const source = page.getByLabel('沿用已交付需求');
    await expect(source.locator('option:checked')).toHaveText('原需求已变化，请重选');
    await expect(button('创建需求')).toBeDisabled();
    await source.selectOption('');
    await expect(button('沿用 S-001')).toBeVisible();
    await button('创建需求').click();
    await expect(page.getByLabel('验收标准', { exact: true })).toHaveValue('');
    await expect(page.getByLabel('新增验收标准')).toHaveCount(0);
    expect(git('rev-parse', 'HEAD')).toBe(base);
    expect(git('status', '--porcelain')).toBe('');
  } finally { await finish(); }
});

test('reuses a delivered requirement from the board and blocks a green run that skipped its selected case', async ({ page }) => {
  test.setTimeout(100000);
  const { repo, git, origin, screenshot, finish } = await start(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true }).last();
  const add = async (label: string, file: string) => {
    const input = page.getByLabel(label, { exact: true });
    await input.fill(file); await input.press('Enter');
  };
  const verify = async (repeat = false) => {
    if (repeat) {
      await expect(button('信任并运行 node --test')).toBeEnabled({ timeout: 18000 });
      await expect(page.getByLabel(/我信任/)).toHaveCount(0);
      await page.getByLabel('测试方式').selectOption('npm');
      await expect(page.getByLabel(/我信任/)).not.toBeChecked();
      await expect(button('运行测试')).toBeDisabled();
      await page.getByLabel('测试方式').selectOption('node');
      await page.reload();
      await expect(button('信任并运行 node --test')).toBeEnabled();
      await screenshot('single-run');
      await button('信任并运行 node --test').click();
      return;
    }
    await page.getByLabel(/我信任/).check({ timeout: 18000 });
    await button('运行测试').click();
  };
  try {
    const original = "const test = require('node:test'), assert = require('node:assert');\n" +
      "test('legacyZero', () => assert.equal(require('./sum.cjs')(), 0));\n";
    await writeFile(join(repo, 'sum.test.cjs'), original);
    git('add', '.'); git('commit', '-qm', 'existing tests');
    await page.goto(origin + '#start=temporary-login');
    await page.getByLabel('项目目录').fill(repo);
    await button('创建项目').click();
    await page.getByLabel('需求标题').fill('金额初始值');
    await button('创建需求').click();
    await page.getByLabel('验收标准').fill('起始金额为零');
    await button('确认需求，进入开发').click();
    await button('核验已有功能').click();
    await add('核验文件', 'sum.cjs'); await add('核验文件', 'sum.test.cjs');
    await button('准备测试').click();
    await verify();
    await button('核对已有测试').click({ timeout: 15000 });
    await expect(button('保存依据')).toBeDisabled();
    await page.getByLabel('标准 1 的回归用例').selectOption({ label: 'legacyZero' });
    await button('保存依据').click();
    await expect(page.getByText('已关联 1/1', { exact: true })).toBeVisible();
    await button('发起并行评审').click();
    await button('确认交付').click({ timeout: 18000 });
    await button('返回需求看板').click();
    await button('新建需求').click();
    const title = page.getByLabel('需求标题');
    await title.fill('空输入返回零');
    await expect(button('沿用 S-001')).toHaveCount(0);
    await title.fill('空输入时金额初始值为零');
    await expect(page.getByLabel('沿用已交付需求')).toHaveValue('');
    await page.setViewportSize({ width: 375, height: 812 });
    await expect(button('沿用 S-001')).toBeVisible();
    await screenshot('history-suggestion');
    await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 375);
    await button('沿用 S-001').click();
    await expect(title).toHaveValue('空输入时金额初始值为零');
    await expect(page.getByLabel('沿用已交付需求')).not.toHaveValue('');
    await page.getByLabel('沿用已交付需求').selectOption('');
    await page.getByLabel('沿用已交付需求').selectOption({ label: 'S-001 · 金额初始值' });
    await button('创建需求').click();
    await expect(page.getByLabel('新增验收标准')).toHaveValue('');
    await page.getByLabel('新增验收标准').fill('空输入返回零');
    await page.reload();
    await expect(page.getByLabel('新增验收标准')).toHaveValue('空输入返回零');
    await button('编辑全部标准').click();
    await expect(page.getByLabel('验收标准', { exact: true })).toHaveValue('起始金额为零\n空输入返回零');
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByLabel('验收标准').fill('空输入返回零\n起始金额为零');
    await expect(page.getByText(/沿用 1 条.*新增 1 条/)).toBeVisible();
    await button('确认需求，进入开发').click();
    await page.locator('.plan-checks > summary').click();
    await expect(page.getByLabel('任务 1 负责标准 1')).toBeVisible();
    const retained = page.getByLabel('任务 1 负责标准 2');
    await expect(retained).toBeHidden();
    await page.getByText('沿用的 1 条标准', { exact: true }).click();
    await retained.check();
    await expect(page.locator('.plan-checks > summary')).toContainText('负责标准 · 2');
    await page.locator('.plan-checks > summary').click();
    await page.getByLabel('执行者 1').selectOption('manual');
    await add('要修改的文件 1', 'sum.test.cjs');
    await button('创建工作目录').click();
    await expect(button('收集改动')).toBeVisible({ timeout: 18000 });
    const issue = origin + 'api/v1/studio/issues/' + new URL(page.url()).hash.split('/')[2];
    const state: TicketView = await (await page.request.get(issue)).json();
    const extra = "test('空输入返回零', () => assert.equal(require('./sum.cjs')(null), 0));\n";
    await writeFile(join(state.rounds[0].tasks[0].directory!, 'sum.test.cjs'), original.replace("test('legacy", "test.skip('legacy") + extra);
    await button('收集改动').click();
    await button('合并改动').click({ timeout: 18000 });
    await verify(true);
    await expect(page.locator('.workflow').getByRole('heading', { name: '补齐回归用例' })).toBeVisible({ timeout: 17000 });
    await page.reload();
    await expect(page.getByText('legacyZero', { exact: true }).first()).toBeVisible();
    await expect(page.locator('.regression-gap')).toContainText('已跳过');
    await expect(button('发起并行评审')).toHaveCount(0);
    await expect(button('确认交付')).toHaveCount(0);
    await page.setViewportSize({ width: 375, height: 812 });
    await screenshot('missing-regression-mobile');
    await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 375);
    await button('退回开发').click();
    await expect(page.getByRole('dialog').getByRole('textbox')).toHaveValue(/legacyZero/);
    expect(git('status', '--porcelain')).toBe('');
  } finally { await finish(); }
});

test('recognizes the committed npm entry and waits for explicit trust before running it', async ({ page }) => {
  const { repo, git, origin, finish } = await start(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await writeFile(join(repo, 'package.json'), JSON.stringify({ scripts: { test: 'node --test --test-reporter=tap' } }));
    git('add', 'package.json'); git('commit', '-qm', 'use npm');
    await openPlan(page, origin, repo);
    await button('开始并行开发').click();
    await button('合并改动').click({ timeout: 25000 });
    await expect(page.getByLabel('测试方式')).toHaveValue('npm', { timeout: 18000 });
    await expect(page.getByText(/已识别.*package.json/)).toBeVisible();
    await expect(button('运行测试')).toBeDisabled();
    await page.getByLabel(/我信任/).check();
    await button('运行测试').click();
    await expect(page.getByText('1 通过').first()).toBeVisible({ timeout: 20000 });
    const id = new URL(page.url()).hash.split('/')[2];
    const item: TicketView = await (await page.request.get(origin + 'api/v1/studio/issues/' + id)).json();
    expect(item.rounds[0].tests).toMatchObject([{ source: 'runner', passed: true, command: 'npm test', report: { passed: 1 } }]);
    expect(git('status', '--porcelain')).toBe('');
  } finally { await finish(); }
});

test('a committed root POM suggests Maven without authorizing a run or resetting a manual selection', async ({ page }) => {
  test.setTimeout(55000);
  const { repo, git, origin, screenshot, finish } = await start(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await writeFile(join(repo, 'pom.xml'), '<project/>');
    git('add', 'pom.xml'); git('commit', '-qm', 'Maven marker');
    await openPlan(page, origin, repo);
    await button('开始并行开发').click();
    await button('合并改动').click({ timeout: 25000 });
    const selection = page.getByLabel('测试方式');
    const trust = page.getByLabel(/我信任/);
    await expect(selection).toHaveValue('maven', { timeout: 18000 });
    await expect(page.getByText(/已识别.*pom.xml/)).toBeVisible();
    await expect(button('运行测试')).toBeDisabled();
    await expect(page.getByText(/10 分钟/)).toBeVisible();
    await trust.check();
    await expect(button('运行测试')).toBeEnabled();
    await selection.selectOption('node');
    await expect(trust).not.toBeChecked();
    await selection.selectOption('manual');
    await page.getByLabel('测试步骤或命令').fill('verify locally');
    await page.reload();
    await expect(selection).toHaveValue('manual');
    await expect(page.getByLabel('测试步骤或命令')).toHaveValue('verify locally');
    await selection.selectOption('maven');
    await page.setViewportSize({ width: 375, height: 812 });
    await expect(trust).not.toBeChecked();
    await expect(button('运行测试')).toBeDisabled();
    await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 375);
    await screenshot('maven-mobile');
    expect(git('status', '--porcelain')).toBe('');
  } finally { await finish(); }
});

test('keeps a recognized formatting failure local, editable and separate from running a command', async ({ page }) => {
  const { repo, origin, screenshot, finish } = await start(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true }).last();
  try {
    await openPlan(page, origin, repo);
    const endpoint = origin + 'api/v1/studio/issues/' + new URL(page.url()).hash.split('/')[2];
    const issue: TicketView = await (await page.request.get(endpoint)).json();
    const target = 'b'.repeat(40), file = 'src/test/java/StockTests.java';
    issue.stage = 'test'; issue.base = target;
    delete issue.suggestions;
    const round = issue.rounds[0];
    round.target = target; round.directory = '/work/merged'; round.files = [file];
    round.tasks = [{ title: '检查总价', instructions: '', status: 'done', worker: 'pi', files: [file] }];
    const output = [
      'private build output',
      '[ERROR] Failed to execute goal io.spring.javaformat:spring-javaformat-maven-plugin:0.0.48:validate ' +
        '(default) on project orders: Formatting violations found in the following files:',
      '[ERROR]  * /work/merged/' + file, '[ERROR] ', '[ERROR] Run `spring-javaformat:apply` to fix.',
    ].join('\n');
    round.tests = [{ target, command: 'mvn test', source: 'runner', passed: false, output, at: new Date().toISOString() }];
    const actions: string[] = [];
    await page.route(endpoint + '/files', route => route.fulfill({ json: { base: target, paths: [file], limited: false } }));
    await page.route(endpoint, async route => {
      if (route.request().method() === 'POST') {
        const { kind, reason } = route.request().postDataJSON();
        actions.push(kind);
        issue.stage = 'develop';
        issue.rounds.push({ number: 2, parent: target, reason, revision: round.revision, tasks: [], tests: [] });
        issue.version++;
      }
      await route.fulfill({ json: issue });
    });
    await page.reload();
    await button('退回开发').click();
    const reason = page.getByLabel('需要修正什么');
    await expect(reason).toHaveValue(/Spring Java Format.*\nsrc\/test\/java\/StockTests.java/);
    await expect(reason).not.toHaveValue(/private|\/work|:apply/);
    await expect(page.getByText(/不会自动运行命令/)).toBeVisible();
    await reason.fill('重查实现');
    await expect(page.getByText(/不会自动运行命令/)).toHaveCount(0);
    await button('取消').click();
    expect(actions).toEqual([]);
    await button('退回开发').click();
    await page.getByRole('dialog').getByRole('button', { name: '退回开发' }).click();
    await expect(page.getByLabel('执行者 1')).toHaveValue('manual');
    await expect(button('移除 ' + file)).toBeVisible();
    await expect(button('创建工作目录')).toBeEnabled();
    await screenshot('format-assignment');
    await page.getByLabel('任务名称 1').fill('只检查测试文件格式');
    await page.reload();
    await expect(page.getByLabel('任务名称 1')).toHaveValue('只检查测试文件格式');
    await expect(button('创建工作目录')).toBeEnabled();
    expect(actions).toEqual(['return']);
  } finally { await finish(); }
});

test('keeps numbered existing tests as an editable draft until the owner saves the exact report positions', async ({ page }) => {
  const { repo, origin, screenshot, finish } = await start(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await openPlan(page, origin, repo);
    const endpoint = origin + 'api/v1/studio/issues/' + new URL(page.url()).hash.split('/')[2];
    const issue: TicketView = await (await page.request.get(endpoint)).json();
    const target = 'b'.repeat(40), at = new Date().toISOString();
    issue.stage = 'review'; issue.base = target;
    issue.criteria = issue.revisions[0].criteria = ['数量为零', '订单金额为整数'];
    const cases = ['s004v1c2_integerTotal', 'extra', 's001v2c1_empty'].map(name => ({
      name, status: 'passed' as const, suite: 'order.checkout.billing.TotalsTests',
    }));
    const round = issue.rounds[0];
    round.baseline = true; round.parent = target; round.target = target; round.directory = repo;
    round.files = ['src/test/java/TotalsTests.java'];
    round.tests = [{ target, command: 'mvn test', source: 'runner', passed: true, output: 'current', at,
      report: { passed: 3, failed: 0, expected: 0, skipped: 0, todo: 0, cases } }];
    const actions: unknown[] = [];
    await page.route(endpoint, async route => {
      if (route.request().method() === 'POST') actions.push(route.request().postDataJSON());
      await route.fulfill({ json: issue });
    });
    await page.reload();
    await page.setViewportSize({ width: 375, height: 812 });
    await button('核对已有测试').click();
    await expect(button('保存依据')).toBeDisabled();
    await button('按编号填入 2 项').click();
    const one = page.getByLabel('标准 1 的回归用例');
    await expect(one).toHaveValue('3');
    await expect(page.getByLabel('标准 2 的回归用例')).toHaveValue('1');
    await screenshot('numbered-draft');
    await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 375);
    await button('清空选择').click();
    await expect(one).toHaveValue('');
    await expect(button('保存依据')).toBeDisabled();
    await button('按编号填入 2 项').click();
    await one.selectOption('2');
    expect(actions).toEqual([]);
    await button('保存依据').click();
    await expect.poll(() => actions.length).toBe(1);
    expect(actions[0]).toMatchObject({ kind: 'linkEvidence', target, run: 1, checks: [1, 2], caseNumbers: [2, 1] });
  } finally { await finish(); }
});

test('shows affected cases as provisional with no extra approval, even on a phone', async ({ page }) => {
  const { repo, origin, screenshot, finish } = await start(page);
  try {
    await openPlan(page, origin, repo);
    const endpoint = origin + 'api/v1/studio/issues/' + new URL(page.url()).hash.split('/')[2];
    const issue: TicketView = await (await page.request.get(endpoint)).json();
    issue.stage = 'test';
    const base = issue.base = 'a'.repeat(40);
    issue.rounds[0].target = 'b'.repeat(40);
    issue.job = { id: 'test-job', kind: 'test', startedAt: new Date().toISOString(),
      flow: { runner: 'maven', base, revision: 1, startRound: 1 } };
    issue.events.push({ ...issue.events[0], revision: issue.revision, step: { kind: 'develop', durationMs: 2100 } });
    const suite = 'billing:example.orders.OrderTotalsTests';
    const method = 's001v1c1_addsLargeNumbersWithoutOverflow';
    issue.liveTest = { elapsedMs: 3210, suites: [suite], passed: 17, failed: 1, skipped: 2,
      failure: { name: method, suite, status: 'failed', failureKind: 'assertion', line: 93 } };
    const actions: string[] = [];
    await page.route(endpoint, async route => {
      if (route.request().method() === 'POST') actions.push(route.request().postDataJSON().kind);
      await route.fulfill({ json: issue });
    });
    await page.setViewportSize({ width: 345, height: 800 });
    await page.reload();
    const workflow = page.locator('.workflow');
    await expect(workflow).toContainText('完整回归仍在运行');
    await expect(workflow).toContainText('17 通过 · 1 失败 · 2 跳过');
    await expect(workflow).toContainText('OrderTotalsTests.java:93');
    await expect(page.locator('.execution-time summary')).toHaveText('此前步骤用时 · 2.1 秒');
    await expect(workflow).toContainText(method);
    await expect(workflow.getByRole('button')).toHaveCount(1);
    await expect(workflow.getByRole('button', { name: '停止' })).toBeEnabled();
    await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 345);
    await screenshot('live-tests');
    delete issue.job.flow;
    issue.liveTest = { elapsedMs: 5190, suites: [suite], passed: 20, failed: 0, skipped: 0 };
    await expect(workflow).toContainText('20 通过');
    await expect(workflow).not.toContainText(method);
    await expect(workflow).toContainText('完整回归仍在运行');
    expect(actions).toEqual([]);
  } finally { await finish(); }
});

test('lets the owner compare both Maven runs before confirming a pinned retest and continuing', async ({ page }) => {
  const { repo, origin, screenshot, finish } = await start(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await openPlan(page, origin, repo);
    const endpoint = origin + 'api/v1/studio/issues/' + new URL(page.url()).hash.split('/')[2];
    const issue: TicketView = await (await page.request.get(endpoint)).json();
    const first = issue.rounds[0];
    const base = 'a'.repeat(40), before = 'b'.repeat(40), target = 'c'.repeat(40);
    const at = new Date().toISOString();
    const item = { suite: 'billing:shop.OrderTests', name: 's001v1c1_addsTwoOrders' };
    const location = '标准 1 · 断言失败 · OrderTests.java:24';
    issue.documents['04-测试.md'] = '    失败用例 ' + item.suite + '#' + item.name +
      'WithRepeatedDiscountsInTheSameBillingPeriodAndTheSameCurrency · ' + location;
    issue.stage = 'test';
    issue.base = first.parent = base;
    first.target = before;
    first.revision = 1;
    for (const event of issue.events) delete event.step;
    const saved = issue.events.at(-1)!;
    issue.events.push({ ...saved, revision: 1, version: 51, step: { kind: 'develop', durationMs: 24400 } },
      { ...saved, revision: 1, version: 52, step: { kind: 'test', durationMs: 21100, stopped: true } },
      { ...saved, revision: 1, version: 53, step: { kind: 'test', durationMs: 27900 } });
    issue.pausedFlow = { runner: 'maven', base, startRound: 1, revision: 1, repair: 'used' };
    first.tests = [{ target: before, at, source: 'runner', command: 'mvn test', passed: false, output: 'first log',
      report: { passed: 8, failed: 1, skipped: 1, expected: 0, todo: 0, cases: [{ ...item, status: 'failed', failureKind: 'assertion', line: 24 }] } }];
    issue.rounds.push({ ...first, number: 2, parent: before, target, directory: repo,
      evidence: [{ criterion: 1, run: 1, at, via: 'case', names: [item.suite + '#' + item.name] }],
      tests: [{ ...first.tests[0], target, passed: true, output: 'fixed log', report: {
        passed: 9, failed: 0, skipped: 1, expected: 0, todo: 0, cases: [{ ...item, status: 'passed' }] } }] });
    const full = issue.rounds[1].tests[0];
    full.durationMs = 27300;
    full.feedback = { elapsedMs: 14300, suites: [item.suite], passed: 4, failed: 0, skipped: 0 };
    full.report!.slowest = { suite: 'billing:shop.VeryLongIntegrationOrderTests', durationMs: 8000 };
    const actions: unknown[] = [];
    await page.route(endpoint, async route => {
      if (route.request().method() === 'POST') actions.push(route.request().postDataJSON());
      await route.fulfill({ json: issue });
    });
    await page.setViewportSize({ width: 350, height: 820 });
    await page.reload();
    await expect(button('确认补测并继续')).toBeVisible();
    await expect(page.getByText('标准 1 补测通过', { exact: true })).toBeVisible();
    await expect(page.locator('.workflow').getByText(issue.criteria[0], { exact: true })).toBeVisible();
    await expect(page.locator('.workflow')).toContainText(item.name);
    await expect(page.locator('.workflow')).toContainText(target.slice(0, 9));
    await expect(page.locator('.workflow')).toContainText('1 跳过');
    await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 350);
    await screenshot('flow-retest');
    const timing = page.locator('.overview .execution-time');
    await expect(timing.locator('summary')).toContainText('执行用时 · 1 分 13 秒');
    await expect(timing.getByText('测试 · 2 次')).toBeHidden();
    await timing.locator('summary').click();
    await expect(timing).toContainText('测试 · 2 次');
    await expect(timing).toContainText('49.0 秒');
    await expect(timing).toContainText('提前 13.0 秒');
    await expect(timing).toContainText('VeryLongIntegrationOrderTests');
    await expect(timing).toContainText('1 次中断');
    await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 350);
    await screenshot('execution-mobile');
    await timing.locator('summary').click();
    const prior = page.locator('.workflow').getByText('查看第 1 轮原失败', { exact: false });
    await expect(page.locator('.workflow').getByText(item.name, { exact: false })).toBeHidden();
    await prior.click();
    await expect(page.locator('.workflow .maven-failures')).toContainText(item.name);
    await expect(page.locator('.workflow .maven-failures')).toContainText(location);
    await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 350);
    await expect(page.locator('.workflow').getByText('first log', { exact: true })).toBeVisible();
    await prior.click();
    await button('Markdown').click();
    await button('04-测试.md').click();
    const entry = page.locator('.markdown pre').filter({ hasText: location });
    await expect(entry).toBeVisible();
    expect(await entry.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await button('当前步骤').click();
    await button('分步处理').click();
    await expect(button('核对补测')).toBeVisible();
    await button('返回连续执行').click();
    expect(actions).toEqual([]);
    await button('确认补测并继续').click();
    await expect.poll(() => actions.length).toBe(1);
    expect(actions[0]).toMatchObject({ expectedVersion: issue.version, kind: 'confirmFlow', target, run: 1, failures: ['1/1'],
      runner: 'maven', base, trusted: true, review: true, repair: false });
  } finally { await finish(); }
});

test('shows only the new criteria and asks before comparing old Java code or acknowledging both passes', async ({ page }) => {
  const { repo, origin, screenshot, finish } = await start(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await openPlan(page, origin, repo);
    const endpoint = origin + 'api/v1/studio/issues/' + new URL(page.url()).hash.split('/')[2];
    // Exercise the UI without requiring Maven in the default browser suite.
    const issue: TicketView = await (await page.request.get(endpoint)).json();
    const round = issue.rounds[0];
    const target = 'b'.repeat(40), base = 'a'.repeat(40), at = new Date().toISOString();
    const suite = 'billing:example.orders.OrderTotalsTests', name = 's001v1c4_addsLargeNumbersWithoutOverflow';
    issue.stage = 'review'; issue.base = base;
    issue.criteria = ['只收整数', '不改变订单顺序', '保留零元订单', '大额订单相加不会溢出'];
    issue.revisions[0].criteria = issue.criteria;
    const cases = issue.criteria.map((_, i) => ({ suite, name: i === 3 ? name : 'previous' + i, status: 'passed' as const }));
    issue.previous = { id: 'previous', number: 9, revision: 1, target: base, title: '订单计价',
      checks: issue.criteria.slice(0, 3).map((text, i) => ({ text, regression: { command: 'mvn test', cases: [cases[i]] } })) };
    round.parent = base; round.target = target; round.directory = repo;
    round.files = ['billing/src/main/java/example/orders/OrderTotals.java', 'billing/src/test/java/example/orders/OrderTotalsTests.java'];
    round.tests = [{ target, command: 'mvn test', source: 'runner', passed: true, output: 'current', at,
      report: { passed: 4, failed: 0, expected: 0, skipped: 0, todo: 0, cases } }];
    round.evidence = cases.map((c, i) => ({ criterion: i + 1, names: [suite + '#' + c.name], run: 1, via: 'case', at,
      regression: i < 3 ? true : undefined }));
    const actions: string[] = [];
    await page.route(endpoint, async route => {
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON();
        expect(body).toMatchObject({ target, base, run: 1, expectedVersion: issue.version });
        actions.push(body.kind);
        issue.version++;
        if (body.kind === 'compare') {
          expect(body.trusted).toBe(true);
          round.comparisons = [{ target, base, run: 1, at, through: 1, criteria: [4],
            cases: [{ suite, name, criterion: 4, status: 'same' }], otherFailures: 0,
            totals: { passed: 4, failed: 0, skipped: 0, todo: 0, expected: 0 }, output: 'local output' }];
        } else {
          expect(body.kind).toBe('resolveComparison');
          round.comparisons![0].decision = { at, reason: body.reason };
        }
      }
      await route.fulfill({ json: issue });
    });
    await page.reload();
    await expect(button('用旧版验证')).toBeVisible();
    const toggle = button('本轮回归 3/3');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('.evidence-list').getByText('只收整数')).toBeHidden();
    await toggle.click();
    await expect(page.locator('.evidence-list').getByText('只收整数')).toBeVisible();
    await toggle.click();
    await page.getByLabel('评审分工 2').fill('大额订单异常场景');
    await screenshot('compare-ready');
    await button('用旧版验证').click();
    await expect(page.getByRole('dialog')).toContainText(base.slice(0, 9));
    await page.keyboard.press('Escape');
    expect(actions).toEqual([]);
    await page.setViewportSize({ width: 375, height: 812 });
    await button('用旧版验证').click();
    await screenshot('compare-consent');
    await button('确认运行旧版').click();
    await expect(page.getByText(/两版都通过/).first()).toBeVisible();
    await expect(button('发起并行评审')).toHaveCount(0);
    await expect(page.getByText('local output')).toBeHidden();
    await screenshot('compare-same-mobile');
    await button('退回开发').click();
    await expect(page.getByLabel('需要修正什么')).toHaveValue(new RegExp(name));
    await expect(page.getByLabel('需要修正什么')).not.toHaveValue(/local output/);
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 320, height: 700 });
    await page.getByText('查看对照详情', { exact: true }).click();
    const comparison = page.getByRole('region', { name: '新旧版本对照' });
    await expect(comparison.getByText(suite + '#' + name, { exact: true })).toBeVisible();
    await expect(comparison).toContainText('两版都通过');
    await expect(comparison.getByText('local output')).toBeHidden();
    await comparison.getByText('查看旧版日志').click();
    await expect(comparison.getByText('local output')).toBeVisible();
    await screenshot('compare-detail-small');
    await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 320);
    await button('说明原因并继续').click();
    await expect(button('继续评审')).toBeDisabled();
    await page.getByLabel('继续评审的原因').fill('仅确认原行为，另行核对金额上限。');
    await button('继续评审').click();
    await expect(button('发起并行评审')).toBeEnabled();
    await expect(page.getByLabel('评审分工 2')).toHaveValue('大额订单异常场景');
    await expect(page.getByText('仅确认原行为，另行核对金额上限。')).toBeVisible();
    expect(actions).toEqual(['compare', 'resolveComparison']);
  } finally { await finish(); }
});

test('Enter creates a new output and closes the suggestions above peer files', async ({ page }) => {
  const { repo, origin, finish, screenshot } = await start(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await page.setViewportSize({ width: 375, height: 812 });
    await openPlan(page, origin, repo);
    await button('添加任务').click();
    await page.getByLabel('执行者 3').selectOption('manual');
    await page.getByLabel('任务名称 3').fill('核对价格边界');
    const editor = page.locator('.task-editor').nth(2);
    const input = page.getByLabel('要修改的文件 3');
    await input.fill('examples.md');
    const create = editor.getByRole('button', { name: '新建文件' });
    const fits = await create.evaluate(e => e.scrollWidth <= e.clientWidth + 1);
    await screenshot('new-file');
    await input.press('Enter');
    await expect(button('移除 examples.md')).toBeVisible({ timeout: 2500 });
    await expect(input).toHaveValue('');
    await expect(editor.locator('.suggestions')).toHaveCount(0);
    expect(fits).toBe(true);
    await editor.getByText('参考本轮结果', { exact: true }).click();
    await editor.getByRole('checkbox', { name: '参考任务 1 的 sum.cjs' }).check();
    await expect(button('按分工开发')).toBeEnabled();
    await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 375);
  } finally { await finish(); }
});

test('an unavailable worker never redirects saved files to another provider', async ({ page }) => {
  const { repo, origin, finish } = await start(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await openPlan(page, origin, repo);
    await button('保存分工').click();
    await expect(page.getByText('分工已保存到开发文档')).toBeVisible();
    await page.route(origin + 'api/v1/studio', async route => {
      const response = await route.fetch();
      const current = await response.json();
      current.agents.pi = false;
      await route.fulfill({ response, json: current });
    });
    await page.reload();
    await expect(page.getByRole('region', { name: '执行计划' })).toContainText('Pi');
    await expect(button('按计划开始')).toBeDisabled();
    await expect(page.getByText(/任务 2 的 Pi 未配置/)).toBeVisible();
    await button('调整分工').click();
    await expect(page.getByLabel('执行者 2')).toHaveValue('pi', { timeout: 2500 });
    await expect(button('开始并行开发')).toBeDisabled();
    await expect(page.getByText(/任务 2 的 Pi 未配置/)).toBeVisible();
    await page.getByLabel('执行者 2').selectOption('manual');
    await expect(button('开始并行开发')).toBeEnabled();
    await expect(page.getByText(/最多调用 Agent 1 次/)).toBeVisible();
  } finally { await finish(); }
});

test('selects a peer file, prevents cycles and pauses for owner confirmation after a manual handoff', async ({ page }) => {
  test.setTimeout(90000);
  const { repo, git, origin, screenshot, finish } = await start(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await page.setViewportSize({ width: 1440, height: 960 });
    await openPlan(page, origin, repo);
    const editors = page.locator('.task-editor');
    const choices = (index: number) => editors.nth(index).getByText('参考本轮结果', { exact: true });
    const include = page.getByRole('checkbox', { name: '参考任务 1 的 sum.cjs' });
    await choices(1).click();
    await include.check();
    await choices(1).click();
    await expect(button('取消参考 sum.cjs')).toBeVisible();
    await expect(page.getByText(/最多调用 Agent 2 次/).first()).toBeVisible();
    await screenshot('peer-plan');
    await choices(0).click();
    const reverse = page.getByRole('checkbox', { name: '参考任务 2 的 sum.test.cjs' });
    await reverse.check();
    await expect(page.getByText(/互相等待/)).toBeVisible();
    await expect(button('按分工开发')).toBeDisabled();
    await expect(button('保存分工')).toBeDisabled();
    await reverse.uncheck();
    await choices(0).click();
    await button('移除 sum.cjs').click();
    await expect(page.getByText(/无人修改/)).toBeVisible();
    await expect(button('按分工开发')).toBeDisabled();
    const output = page.getByLabel('要修改的文件 1');
    await output.fill('sum.cjs');
    await output.press('Enter');
    await page.getByLabel('执行者 1').selectOption('manual');
    await expect(page.getByText(/只准备目录，不调用 Agent/).first()).toBeVisible();
    await button('保存分工').click();
    await expect(page.getByText('分工已保存到开发文档')).toBeVisible();
    await page.reload();
    const savedPlan = page.getByRole('region', { name: '执行计划' });
    await expect(savedPlan).toContainText('等任务 1 完成，需再次确认');
    await expect(savedPlan).toContainText('仅创建手动目录');
    await button('调整分工').click();
    await expect(button('取消参考 sum.cjs')).toBeVisible();
    await page.setViewportSize({ width: 375, height: 812 });
    await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 375);
    await screenshot('peer-mobile');
    await button('创建工作目录').click();
    await expect(button('收集改动')).toBeVisible({ timeout: 20000 });
    await expect(editors.nth(1)).toContainText('等待任务 1');
    await expect(button('继续开发')).toHaveCount(0);
    const id = new URL(page.url()).hash.split('/')[2];
    const read = async (): Promise<TicketView> => (await page.request.get(origin + 'api/v1/studio/issues/' + id)).json();
    const first = (await read()).rounds[0].tasks[0];
    const code = 'module.exports = (price, fee) => price + fee;\n';
    await writeFile(join(first.directory!, 'sum.cjs'), code);
    await button('收集改动').click();
    await expect(button('继续开发')).toBeEnabled({ timeout: 20000 });
    await page.reload();
    await expect(button('继续开发')).toBeEnabled();
    expect((await read()).rounds[0].tasks[1].status).toBe('waiting');
    await expect(page.getByText(/任务 2 · 最多调用 Agent 1 次/).first()).toBeVisible();
    await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 375);
    await screenshot('peer-resume-mobile');
    await page.setViewportSize({ width: 1440, height: 960 });
    await screenshot('peer-resume');
    await button('继续开发').click();
    await expect(button('合并改动')).toBeEnabled({ timeout: 25000 });
    const second = (await read()).rounds[0].tasks[1];
    expect(await readFile(join(second.directory!, 'sum.cjs'), 'utf8')).toBe(code);
    await button('合并改动').click();
    await page.getByLabel(/我信任/).check({ timeout: 20000 });
    await button('运行测试').click();
    await expect(button('发起并行评审')).toBeEnabled({ timeout: 20000 });
    // A repair can keep just the test task without asking for a new plan,
    // silently dropping its input, or charging for another implementation.
    const prior = (await read()).rounds[0];
    await button('退回开发').click();
    await page.getByLabel('需要修正什么').fill('增加零元订单的回归测试');
    await page.getByRole('dialog').getByRole('button', { name: '退回开发' }).click();
    await button('沿用上轮分工').click();
    await expect(button('取消参考 sum.cjs')).toBeVisible();
    await expect(page.getByLabel('执行者 1')).toHaveValue('manual');
    await expect(page.getByLabel('执行者 2')).toHaveValue('pi');
    await expect(button('沿用上轮分工')).toHaveCount(0);
    expect((await read()).rounds[1].tasks).toEqual([]);
    await button('删除任务 1').click();
    await expect(button('保存分工')).toBeDisabled();
    await button('改用起点的 sum.cjs').click();
    await expect(button('取消参考 sum.cjs')).toHaveCount(0);
    await expect(page.getByText(/起点 sum.cjs/)).toBeVisible();
    await expect(page.getByText(/任务 1 · 最多调用 Agent 1 次/).first()).toBeVisible();
    await screenshot('repair-one');
    await button('开始开发').click();
    await expect(button('合并改动')).toBeEnabled({ timeout: 20000 });
    const repair = (await read()).rounds[1];
    expect(repair.tasks).toHaveLength(1);
    expect(repair.tasks[0]).toMatchObject({ start: prior.target, worker: 'pi', context: ['sum.cjs'], files: ['sum.test.cjs'] });
    expect(repair.tasks[0].directory).not.toBe(second.directory);
    expect(repair.tasks[0].inputs).toBeUndefined();
    await button('合并改动').click();
    const posted = page.waitForRequest(r => r.method() === 'POST' && r.postDataJSON()?.kind === 'test');
    await button('信任并运行 node --test').click({ timeout: 20000 });
    expect((await posted).postDataJSON()).toMatchObject({ trusted: true, runner: 'node', target: (await read()).rounds[1].target });
    await expect(button('发起并行评审')).toBeEnabled({ timeout: 20000 });
    const verified = (await read()).rounds[1];
    expect(verified.tests).toHaveLength(1);
    expect(verified.tests[0].report?.passed).toBe(2);
    expect(verified.tests[0].target).not.toBe(prior.target);
    expect(git('status', '--porcelain')).toBe('');
  } finally { await finish(); }
});

test('new console creates a real project, hands off, develops twice in parallel, tests and reviews one diff', async ({ page }) => {
  const { repo, git, screenshot, origin, finish } = await start(page);
  try {
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto(origin + '#start=temporary-login');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await expect(page.getByLabel('项目名称')).toBeVisible();
    expect(page.url()).not.toContain('temporary-login');
    await screenshot('welcome');
    await page.getByLabel('项目名称').fill('青羽记账');
    await page.getByLabel('项目目录').fill(repo);
    await button('创建项目').click();
    await page.getByLabel('需求标题').fill('计算订单总价');
    await page.getByLabel('需求描述').fill('需要对账单金额求和，不允许丢分。');
    await button('创建需求').click();
    await expect(page.getByRole('heading', { name: '计算订单总价', level: 1, exact: true })).toBeVisible();
    await button('帮我梳理').click();
    await page.getByLabel('需要小数吗？').fill('只需要整数');
    await screenshot('clarify');
    await button('确认需求，进入开发').click();
    await expect(button('开始并行开发')).toBeVisible();
    await screenshot('develop');
    await button('开始并行开发').click();
    await button('合并改动').click({ timeout: 30000 });
    await expect(button('运行测试')).toBeVisible({ timeout: 15000 });
    await screenshot('test');
    await page.getByLabel(/我信任/).check();
    await button('运行测试').click();
    await button('发起并行评审').click({ timeout: 15000 });
    await expect(button('确认交付')).toBeVisible({ timeout: 15000 });
    await expect(button('确认交付')).toBeDisabled();
    await expect(page.getByText('已关联 0/1', { exact: true })).toBeVisible();
    await screenshot('evidence-missing');
    await button('核对已有测试').click();
    const confirm = page.getByRole('dialog');
    await expect(confirm.locator("pre")).toContainText("sum");
    await confirm.getByRole('checkbox', { name: '10 加 20 等于 30' }).check();
    await expect(button('保存依据')).toBeDisabled();
    await confirm.getByLabel('核对依据').fill('sum 断言 10 + 20 的结果是 30');
    await button('保存依据').click();
    await expect(page.getByText('已关联 1/1', { exact: true })).toBeVisible();
    await expect(button('确认交付')).toBeEnabled();
    await screenshot('accept');
    await button('代码差异').click();
    await expect(page.getByText(/module.exports = \(a,b\)/).first()).toBeVisible();
    await screenshot('diff');
    await button('当前步骤').click();
    await button('确认交付').click();
    await expect(button('下载补丁').first()).toBeVisible();
    expect(git('status', '--porcelain')).toBe('');
    await button('Markdown').click();
    await expect(page.getByText('05-评审.md', { exact: true })).toBeVisible();
    const download = page.waitForEvent('download');
    await button('下载文档').click();
    const doc = await download;
    expect(doc.suggestedFilename()).toContain('NEXT.md');
    expect(await readFile(await doc.path(), 'utf8')).toContain('只需要整数');
    await screenshot('documents');
    await page.reload();
    await expect(page.getByRole('heading', { name: '计算订单总价', level: 1, exact: true })).toBeVisible();
    await button('当前步骤').click();
    await button('应用到项目').click();
    await button('确认写入').click();
    await expect(page.getByRole('heading', { name: '已应用到本机项目', exact: true })).toBeVisible({ timeout: 20000 });
    expect(git('diff', '--cached', '--name-only')).toBe('');
    expect(await readFile(join(repo, 'sum.cjs'), 'utf8')).toContain('a+b');
    await button('发起后续变更').click();
    await page.getByRole('dialog').getByLabel('需求标题').fill('支持订单折扣');
    await button('创建需求').click();
    await button('编辑全部标准').click();
    await expect(page.getByLabel('验收标准')).toHaveValue('10 加 20 等于 30');
    await page.locator('.overview').getByRole('button', { name: 'S-001' }).click();
    await expect(page.locator('.overview').getByRole('button', { name: 'S-002' })).toBeVisible();
    await page.locator('.overview').getByRole('button', { name: 'S-002' }).click();
    await button('确认需求，进入开发').click();
    await expect(button('从上次交付继续')).toBeVisible();
    await screenshot('choose-start');
    await button('从上次交付继续').click();
    await expect(page.getByLabel('任务名称 1')).toBeVisible({ timeout: 15000 });
    await page.setViewportSize({ width: 375, height: 812 });
    await expect(button('带入分工')).toBeEnabled();
    await expect(page.getByText(/sum.cjs.*sum.test.cjs/).first()).toBeVisible();
    await screenshot('suggested-assignment');
    await expect(page.locator('.main-scroll')).toHaveJSProperty('scrollWidth', 375);
    await button('带入分工').click();
    await expect(page.getByLabel('执行者 1')).toHaveValue('codex');
    await expect(page.getByLabel('执行者 2')).toHaveValue('pi');
    await expect(page.getByText(/起点 sum.test.cjs/)).toBeVisible();
    await expect(page.getByText(/起点 sum.cjs/)).toBeVisible();
    await expect(button('开始并行开发')).toBeEnabled();
    const pending = (await (await page.request.get(origin + 'api/v1/studio/issues/' + new URL(page.url()).hash.split('/')[2])).json()) as TicketView;
    expect(pending.rounds.at(-1)?.tasks).toEqual([]);
    await button('撤销带入').click();
    await page.setViewportSize({ width: 1440, height: 900 });
    const file = page.getByLabel('要修改的文件 1');
    await file.fill('sum.test');
    await file.press('Enter');
    await expect(button('移除 sum.test.cjs')).toBeVisible();
    await expect(button('移除 sum.test')).toHaveCount(0);
    await page.getByText('任务说明与参考文件').click();
    await page.getByLabel('参考文件 1').fill('made-up-path');
    await page.getByLabel('参考文件 1').press('Enter');
    await expect(button('移除 made-up-path')).toHaveCount(0);
    await button('项目文档').click();
    await expect(page.getByText('2 个文件有差异', { exact: true })).toBeVisible();
    await expect(page.getByText(/只核对原项目提交/)).toBeVisible();
    await screenshot('project-differs');
    git('add', '.'); git('commit', '-qm', 'accept in synthetic source');
    expect(git('show', 'HEAD:sum.test.cjs')).not.toContain('\r');
    await button('重新核对').click();
    await expect(page.getByText('交付文件一致', { exact: true })).toBeVisible();
    await expect(page.getByText(git('rev-parse', 'HEAD').slice(0, 8), { exact: true })).toBeVisible();
    await screenshot('project-matches');
    await button('查看来源 S-001').click();
    await page.reload();
    const delivery = page.locator('.review-pass');
    await expect(delivery).toContainText('已应用到本机项目');
    await expect(delivery).not.toContainText('未提交的改动');
    await expect(delivery).toContainText('项目文档');
  } finally { await finish(); }
});

test('new board has an actionable example, search, revision history and a usable small-screen layout', async ({ page, browser }) => {
  const { screenshot, finish, origin } = await start(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const clean = await browser.newContext();
  try {
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto(origin + '#start=temporary-login');
    await button('使用指南').click();
    const guide = page.getByRole('dialog');
    await expect(guide).toContainText('核验已有功能');
    await expect(guide).toContainText('沿用已交付需求');
    await button('知道了').click();
    await button('打开示例项目').click();
    await expect(page.getByRole('heading', { level: 1, name: '需求看板' })).toBeVisible({ timeout: 25000 });
    await expect(page.getByText('订单满 99 元免运费')).toBeVisible();
    const replay = await clean.newPage();
    await replay.goto(origin + '#start=temporary-login');
    await expect(replay.getByLabel('本次登录口令')).toBeVisible();
    await expect(replay.getByText('订单满 99 元免运费')).toHaveCount(0);
    await screenshot('board');
    await page.locator('nav').getByRole('button', { name: /待我处理/ }).click();
    await expect(page.getByRole('heading', { name: /需要确认/ })).toBeVisible();
    await expect(page.getByText('按价格区间筛选商品')).toBeVisible();
    await expect(page.getByText('汇总购物车商品金额')).toHaveCount(0);
    await expect(page.getByText('订单满 99 元免运费')).toHaveCount(0);
    await screenshot('todo');
    await page.locator('nav').getByRole('button', { name: '需求看板' }).click();
    await button('列表').click();
    await expect(page.locator('.list-row:not(.labels)')).toHaveCount(5);
    await screenshot('list');
    await button('筛选需求').click();
    await button('高优先级').click();
    await expect(page.locator('.list-row:not(.labels)')).toHaveCount(2);
    await page.keyboard.press('Control+k');
    await page.getByLabel('搜索内容').fill('免运费');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: '订单满 99 元免运费' })).toBeVisible();
    await page.getByLabel('进展说明').fill('先覆盖临界值');
    await button('记录').click();
    await button('需求操作').click();
    await button('变更需求').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('变更原因').fill('将门槛改为 89 元');
    await dialog.getByRole('button', { name: '变更需求' }).click();
    await expect(button('确认需求，进入开发')).toBeVisible();
    await button('全部动态').click();
    await expect(page.getByText('将门槛改为 89 元', { exact: true })).toBeVisible();
    await expect(page.getByText('先覆盖临界值', { exact: true })).toBeVisible();
    await button('当时的文档').first().click();
    await expect(dialog.getByText(/第 2 版/).first()).toBeVisible();
    await page.keyboard.press('Escape');
    await button('需求操作').click();
    await button('归档需求').click();
    await button('已归档').click();
    await expect(page.getByText('订单满 99 元免运费')).toBeVisible();
    await page.getByText('订单满 99 元免运费').click();
    await button('恢复到看板').click();
    await expect(button('确认需求，进入开发')).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await screenshot('mobile');
    expect(await page.locator('.main-scroll').evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
    await button('切换侧栏').click();
    await page.locator('nav').getByRole('button', { name: '需求看板' }).click();
    await expect(page.locator('.list-row:not(.labels)')).toHaveCount(5);
    await screenshot('mobile-list');
    expect(await page.locator('.main-scroll').evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
  } finally { await clean.close(); await finish(); }
});

test('a different passing check leaves the failure visible until a person explicitly handles it', async ({ page }) => {
  const { origin, finish, screenshot } = await start(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await page.goto(origin + '#start=temporary-login');
    await button('打开示例项目').click();
    await button('去测试').click({ timeout: 25000 });
    await page.getByLabel('测试方式').selectOption('manual');
    await page.getByLabel('测试步骤或命令').fill('检查折扣券');
    await page.getByLabel('实际结果').fill('优惠券暂时无法使用');
    await page.getByLabel('测试结论').selectOption('fail');
    await button('保存测试结果').click();
    await expect(page.getByText('还有 1 项失败待处理')).toBeVisible();
    await page.getByLabel('测试方式').selectOption('node');
    await page.getByLabel(/我信任/).check();
    await button('运行测试').click();
    await expect(page.getByText('本次测试通过，仍需处理之前的失败。')).toBeVisible({ timeout: 15000 });
    await expect(button('发起并行评审')).toHaveCount(0);
    await screenshot('unresolved');
    await button('处理失败').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('处理方式').selectOption('risk');
    await expect(button('确认接受风险')).toBeDisabled();
    await dialog.getByLabel('处理依据').fill('本次内部演示暂时禁用优惠券');
    await button('确认接受风险').click();
    await expect(page.getByText('已接受 1 项风险')).toBeVisible();
    await button('发起并行评审').click();
    await expect(button('确认交付')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('已接受 1 项风险')).toBeVisible();
  } finally { await finish(); }
});

test('lists the matching cases and requires a new review when the owner adds a check', async ({ page }) => {
  const { origin, finish, screenshot } = await start(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await page.goto(origin + '#start=temporary-login');
    await button('打开示例项目').click();
    await button('去测试').click({ timeout: 25000 });
    await page.getByLabel(/我信任/).check();
    await button('运行测试').click();
    await expect(page.getByText('已关联 2/2', { exact: true })).toBeVisible({ timeout: 15000 });
    await expect(button('核对已有测试')).toHaveCount(0);
    await button('发起并行评审').click();
    await expect(button('确认交付')).toBeEnabled({ timeout: 15000 });
    await expect(page.getByRole('heading', { name: '交付概览' })).toBeVisible();
    await expect(page.locator('.overview').getByText('2 通过', { exact: true })).toBeVisible();
    await expect(page.locator('.overview').getByText('2 人一致通过', { exact: true })).toBeVisible();
    await screenshot('evidence-automatic');
    await button('补充测试').click();
    await button('返回测试').click();
    await expect(button('确认交付')).toHaveCount(0);
    await page.getByLabel('测试方式').selectOption('manual');
    await page.getByLabel('测试步骤或命令').fill('手动添加购物车商品');
    await page.getByLabel('实际结果').fill('3900 分');
    await page.getByLabel('测试结论').selectOption('pass');
    await page.getByRole('checkbox', { name: '两件 19 元商品和一件 1 元商品共 3900 分' }).check();
    await button('保存测试结果').click();
    await expect(button('发起并行评审')).toBeEnabled({ timeout: 10000 });
    await button('发起并行评审').click();
    await expect(button('确认交付')).toBeEnabled({ timeout: 15000 });
    await page.setViewportSize({ width: 375, height: 850 });
    await screenshot('evidence-mobile');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    await button('确认交付').click();
    await expect(button('下载补丁').first()).toBeVisible();
  } finally { await finish(); }
});

test('keeps project rules current through a follow-up, previews removals and preserves the earlier evidence', async ({ page }) => {
  test.setTimeout(100000);
  const { origin, finish, screenshot } = await start(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const testAndReview = async (repeat = false) => {
    if (repeat) await button('信任并运行 node --test').click({ timeout: 22000 });
    else {
      await page.getByLabel(/我信任/).check({ timeout: 22000 });
      await button('运行测试').click();
    }
    await button('发起并行评审').click({ timeout: 20000 });
    await expect(button('确认交付')).toBeVisible({ timeout: 18000 });
  };
  try {
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto(origin + '#start=temporary-login');
    await button('打开示例项目').click();
    await button('去测试').click({ timeout: 25000 });
    await testAndReview();
    await button('调整规则').click();
    await page.getByLabel('规则主题').fill('订单金额');
    await button('代码差异').click();
    await button('当前步骤').click();
    await expect(page.getByText('将验收标准加入项目规格 · 订单金额')).toBeVisible({ timeout: 3000 });
    await button('确认交付').click();
    await button('查看项目规格').click();
    await expect(page.getByRole('heading', { name: '订单金额', exact: true })).toBeVisible();
    await expect(page.getByText('空购物车金额为 0', { exact: true })).toBeVisible();
    await button('查看来源 S-005').click();
    await button('发起后续变更').click();
    await page.getByLabel('需求标题').fill('支持空输入');
    await button('创建需求').click();
    await button('编辑全部标准').click();
    await page.getByLabel('验收标准', { exact: true }).fill('空购物车金额为 0\n不传参数时返回 0');
    await expect(button('只填新增标准')).toHaveCount(0);
    await button('确认需求，进入开发').click();
    await button('从上次交付继续').click();
    await page.getByLabel('执行者 1').selectOption('manual', { timeout: 18000 });
    for (const name of ['total.cjs', 'total.test.cjs']) {
      await page.getByLabel('要修改的文件 1').fill(name);
      await page.getByLabel('要修改的文件 1').press('Enter');
    }
    await expect(page.getByText('预计影响 1 组规则', { exact: true })).toBeVisible();
    await page.getByText('预计影响 1 组规则', { exact: true }).click();
    await expect(page.locator('.rule-impact')).toContainText('两件 19 元');
    await screenshot('plan-impact');
    await button('创建工作目录').click();
    await expect(button('收集改动')).toBeVisible({ timeout: 20000 });
    const id = new URL(page.url()).hash.split('/')[2];
    const snapshot = await page.request.get(origin + 'api/v1/studio/issues/' + id);
    const dir = (await snapshot.json()).rounds[0].tasks[0].directory;
    await writeFile(join(dir, 'total.cjs'), 'module.exports = (items = []) => items.reduce((sum, i) => sum + i.price * i.qty, 0);\n');
    const path = join(dir, 'total.test.cjs');
    await writeFile(path, (await readFile(path, 'utf8')) + "\ntest('不传参数时返回 0', () => assert.equal(total(), 0));\n");
    await button('收集改动').click();
    await button('合并改动').click({ timeout: 20000 });
    await expect(page.getByText('建议回归 1 组规则', { exact: true })).toBeVisible({ timeout: 20000 });
    await expect(page.getByText(/测试后自动核对 1 条沿用标准/)).toBeVisible();
    await page.getByText('建议回归 1 组规则', { exact: true }).click();
    await expect(page.locator('.rule-impact')).toContainText('total.cjs');
    await screenshot('test-impact');
    await testAndReview(true);
    await expect(button('确认交付')).toBeDisabled();
    await expect(page.getByText('本轮回归 1/1', { exact: true })).toBeVisible();
    await expect(page.locator('.rule-impact')).toHaveCount(0);
    await expect(page.getByText(/移除.*两件 19 元/)).toBeVisible();
    await expect(page.getByText(/新增.*不传参数时/)).toBeVisible();
    await screenshot('replace');
    await button('调整规则').click();
    await page.getByLabel('更新方式').selectOption('extend');
    await expect(button('确认交付')).toBeDisabled();
    await expect(page.getByText('核对关联规则 · 1 组', { exact: true })).toBeVisible();
    await page.getByLabel(/已核对.*关联规则/).check();
    await expect(button('确认交付')).toBeEnabled();
    await page.getByLabel('更新方式').selectOption('later');
    await expect(button('确认交付')).toBeDisabled();
    await page.getByLabel('更新方式').selectOption('replace');
    await expect(page.getByLabel(/已核对.*关联规则/)).toHaveCount(0);
    await page.getByLabel(/我已核对.*替代/).check();
    await button('代码差异').click();
    await button('当前步骤').click();
    await expect(button('确认交付')).toBeDisabled();
    await page.getByLabel(/我已核对.*替代/).check();
    await button('确认交付').click();
    await button('查看项目规格').click();
    await expect(page.getByText('不传参数时返回 0', { exact: true }).first()).toBeVisible();
    await page.getByText('交付依据', { exact: true }).click();
    await expect(page.getByText(/标准 1 · 回归通过 · 测试 1\/1/)).toBeVisible();
    await expect(page.getByText(/标准 2 · 匹配用例 · 测试 1\/1/)).toBeVisible();
    await page.getByText('交付依据', { exact: true }).click();
    await expect(page.getByText('两件 19 元商品和一件 1 元商品共 3900 分', { exact: true })).not.toBeVisible();
    await page.getByLabel('搜索当前规格').fill('不存在的规则');
    await expect(page.getByText('没有匹配的规则')).toBeVisible();
    await page.getByLabel('搜索当前规格').fill('total.cjs');
    await expect(button('查看来源 S-006')).toBeVisible();
    await screenshot('current-rules');
    await page.getByText('版本记录 · 2', { exact: true }).click();
    await expect(page.getByText('两件 19 元商品和一件 1 元商品共 3900 分', { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 375, height: 825 });
    expect(await page.locator('.main-scroll').evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
    await screenshot('rules-mobile');
    await button('需求记录').click();
    await expect(page.locator('.list-row:not(.labels)')).toHaveCount(6);
  } finally { await finish(); }
});

test('an unfinished requirement survives a doc lookup and reload but cannot overwrite a concurrent edit', async ({ page }) => {
  const { origin, finish } = await start(page);
  try {
    await page.goto(origin + '#start=temporary-login');
    await page.getByLabel('项目名称').fill('草稿校验');
    await page.getByRole('button', { name: '创建项目' }).click();
    await page.getByLabel('需求标题').fill('补充搜索');
    await page.getByRole('button', { name: '创建需求' }).click();
    const goal = page.getByLabel('要实现什么');
    await goal.fill('当前标签页尚未保存的目标');
    await page.getByLabel('验收标准').fill('返回匹配项');
    await page.getByRole('button', { name: 'Markdown', exact: true }).click();
    await page.getByRole('button', { name: '当前步骤' }).click();
    await expect(goal).toHaveValue('当前标签页尚未保存的目标');
    await page.reload();
    await expect(goal).toHaveValue('当前标签页尚未保存的目标');
    const second = await page.context().newPage();
    try {
      await second.goto(page.url());
      await second.getByLabel('要实现什么').fill('另一个标签页保存的目标');
      await second.getByRole('button', { name: '保存草案' }).click();
      await expect(second.getByText('已保存需求草案')).toBeVisible();
    } finally { await second.close(); }
    await page.reload();
    await expect(page.getByText(/另一处已更新/)).toBeVisible();
    await expect(goal).toHaveValue('当前标签页尚未保存的目标');
    await expect(page.getByRole('button', { name: '确认需求，进入开发' })).toBeDisabled();
    await page.getByRole('button', { name: '使用已保存的版本' }).click();
    await expect(goal).toHaveValue('另一个标签页保存的目标');
  } finally { await finish(); }
});

test('long repair lists keep the first finding and assignment visible, with every agreed item one click away', async ({ page }) => {
  const { origin, finish, screenshot } = await start(page, 'repair');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await page.setViewportSize({ width: 1280, height: 768 });
    await page.goto(origin + '#start=temporary-login');
    await button('打开示例项目').click();
    await button('去测试').click({ timeout: 25000 });
    await page.getByLabel(/我信任/).check();
    await button('运行测试').click();
    await button('发起并行评审').click({ timeout: 20000 });
    await expect(page.getByLabel('任务名称 1')).toBeVisible({ timeout: 20000 });
    const summary = page.getByText('第 2 轮 · 8 条返修意见', { exact: true });
    await expect(summary).toBeVisible();
    await expect(page.getByLabel('任务名称 1')).toBeInViewport({ ratio: 0.95 });
    await expect(page.getByText(/A1 检查优惠后的实付金额/).filter({ visible: true })).toHaveCount(1);
    const notice = page.locator('details').filter({ has: summary });
    const last = notice.getByText('B4 验证满减后差一分', { exact: true });
    await expect(last).toBeHidden();
    await screenshot('repair-compact');
    await summary.click();
    await expect(last).toBeVisible();
    await expect(page.getByText('A1 检查优惠后的实付金额 保留多行重现步骤。', { exact: true }).filter({ visible: true })).toHaveCount(1);
    await summary.press('Enter');
    await expect(last).toBeHidden();
    await page.setViewportSize({ width: 375, height: 820 });
    await expect(summary).toBeVisible();
    await expect(page.getByLabel('任务名称 1')).toBeInViewport();
    await screenshot('repair-mobile');
    await summary.click();
    await expect(last).toBeVisible();
    expect(await page.locator('.main-scroll').evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
  } finally { await finish(); }
});

test('a disputed review stays open until a shared fix list, with editable assignments and preserved directories', async ({ page }) => {
  const { origin, screenshot, finish } = await start(page, 'dispute');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await page.setViewportSize({ width: 1420, height: 940 });
    await page.goto(origin + '#start=temporary-login');
    await button('打开示例项目').click();
    await button('去测试').click({ timeout: 25000 });
    await page.getByLabel(/我信任/).check();
    await button('运行测试').click();
    await button('发起并行评审').click({ timeout: 20000 });
    await expect(page.getByLabel('补充讨论依据')).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('修复 B1')).toBeVisible();
    await expect(button('确认交付')).toHaveCount(0);
    await expect(button('再次核对意见')).toBeDisabled();
    await page.getByLabel('补充讨论依据').fill('再检查零价，确保赠品不影响小计。');
    await screenshot('dispute');
    await button('再次核对意见').click();
    await expect(page.getByText('B1 补充零价商品用例', { exact: true }).first()).toBeVisible({ timeout: 16000 });
    await expect(page.getByText('查看上一轮的评审和讨论')).toBeVisible();
    await button('帮我分工').click();
    await button('生成分工').click();
    const title = page.getByLabel('任务名称 1');
    await expect(title).toHaveValue('补充零价边界测试');
    await title.fill('补充赠品测试');
    await button('保存分工').click();
    await expect(page.getByText('分工已保存到开发文档')).toBeVisible();
    await page.reload();
    await expect(title).toHaveValue('补充赠品测试');
    await screenshot('repair');
    await button('创建工作目录').click();
    await expect(button('收集改动')).toBeVisible({ timeout: 20000 });
    const id = new URL(page.url()).hash.split('/')[2];
    const snapshot = await page.request.get(origin + 'api/v1/studio/issues/' + id);
    expect(snapshot.ok()).toBe(true);
    const { base, rounds } = await snapshot.json();
    expect(rounds[0].target).not.toBe(base);
    const directory = rounds[1].tasks[0].directory;
    expect(execFileSync('git', ['-C', directory, 'rev-parse', 'HEAD'],
      { encoding: 'utf8', windowsHide: true }).trim()).toBe(rounds[0].target);
    await button('重新分工').click({ timeout: 20000 });
    await page.getByLabel('调整原因').fill('也要覆盖混合购物车');
    await button('调整分工').click();
    await expect(title).toHaveValue('补充赠品测试');
    await expect(page.getByText('B1 补充零价商品用例', { exact: true }).first()).toBeVisible();
    await button('Markdown').click();
    await page.getByText('05-评审.md', { exact: true }).click();
    await expect(page.getByText('第 2 次核对', { exact: true })).toBeVisible();
    await expect(page.getByText('确认需要修复', { exact: true })).toBeVisible();
  } finally { await finish(); }
});

test('switching to the diff preserves notes and reviewer drafts, and a requirement change shows a comparison', async ({ page }) => {
  const { origin, screenshot, finish } = await start(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await page.goto(origin + '#start=temporary-login');
    await button('打开示例项目').click();
    await button('去测试').click({ timeout: 25000 });
    const note = page.getByLabel('进展说明');
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        writeText: async (text: string) => { sessionStorage.setItem('test-clipboard', text); },
      } });
    });
    await button('复制测试任务').click();
    const task = await page.evaluate(() => sessionStorage.getItem('test-clipboard'));
    expect(task).toContain('标准已关联 0/2');
    expect(task).toContain('node --test');
    expect(task).toContain('核对 HEAD');
    await note.fill('离开详情仍保留的记录');
    await page.getByLabel('测试方式').selectOption('manual');
    await page.getByLabel('测试步骤或命令').fill('在示例目录核对');
    await page.getByLabel('实际结果').fill('示例手动结论');
    await button('代码差异').click();
    await button('当前步骤').click();
    await expect(note).toHaveValue('离开详情仍保留的记录');
    await expect(page.getByLabel('实际结果')).toHaveValue('示例手动结论');
    await button('记录').click();
    await page.getByLabel('测试结论').selectOption('pass');
    await page.getByRole('checkbox', { name: '空购物车金额为 0' }).check();
    await page.getByRole('checkbox', { name: '两件 19 元商品和一件 1 元商品共 3900 分' }).check();
    await button('保存测试结果').click();
    await page.getByLabel('评审人 1').selectOption('manual');
    await page.getByLabel('评审人 2').selectOption('manual');
    await button('发起并行评审').click();
    const opinion = page.getByLabel('独立评审意见').first();
    await opinion.fill('核对了订单金额计算');
    await button('代码差异').click();
    await button('当前步骤').click();
    await expect(opinion).toHaveValue('核对了订单金额计算');
    await button('提交意见').first().click();
    await expect(opinion).toHaveValue('');
    await button('复制评审任务').click();
    const independent = await page.evaluate(() => sessionStorage.getItem('test-clipboard'));
    expect(independent).toContain('独立检查');
    expect(independent).not.toContain('核对了订单金额计算');
    await opinion.fill('已验证边界');
    await button('提交意见').click();
    await button('共享意见并开始核对').click();
    await expect(page.getByLabel('最终结论的依据')).toHaveCount(2);
    await page.getByLabel('最终结论的依据').first().fill('第一人的本轮依据');
    await button('同意通过').first().click();
    await expect(button('复制评审任务')).toHaveCount(1);
    await button('复制评审任务').click();
    const packet = await page.evaluate(() => sessionStorage.getItem('test-clipboard'));
    expect(packet).toContain('核对了订单金额计算');
    expect(packet).toContain('已验证边界');
    expect(packet).toContain('已关联 2/2');
    expect(packet).toContain('测试 1 · 手动验证 · 通过');
    expect(packet).not.toContain('在示例目录核对');
    expect(packet).not.toContain('示例手动结论');
    expect(packet).not.toContain('第一人的本轮依据');
    await expect(page.getByText('第一人的本轮依据')).toHaveCount(0);
    await button('需求操作').click();
    await button('变更需求').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('变更原因').fill('增加赠品小计要求');
    await dialog.getByRole('button', { name: '变更需求' }).click();
    await page.getByLabel('验收标准').fill('空购物车金额为 0\n赠品对小计的贡献为 0');
    await button('确认需求，进入开发').click();
    await button('版本记录').click();
    await expect(dialog.getByText('增加赠品小计要求')).toBeVisible();
    await expect(dialog.getByText(/新增.*赠品对小计的贡献为 0/)).toBeVisible();
    await expect(dialog.getByText(/移除.*3900 分/)).toBeVisible();
    await screenshot('versions');
  } finally { await finish(); }
});
