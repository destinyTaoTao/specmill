import { test, expect } from '@playwright/test';
import { mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { rm } from './cleanup.js';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildApp } from '../../src/server/app.js';

test('a saved change generates a fixed handoff and compares real files', async ({ page }, testInfo) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'specmill-e2e-handoff-data-'));
  const tempRoot = await realpath(tmpdir());
  const repoDir = await mkdtemp(join(tempRoot, 'specmill-e2e-handoff-repo-'));
  const sibling = await mkdtemp(join(tempRoot, 'specmill-e2e-handoff-sibling-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', repoDir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
    { env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL' } });
  const app = await buildApp({ dataDir, port: 43233, ownerToken: 'test-owner', agentToken: 'test-agent', webDir: resolve('dist') });
  try {
    git('init', '-q');
    const tracked = join(repoDir, 'tracked.txt');
    await writeFile(tracked, '初始内容\n');
    git('add', 'tracked.txt');
    git('commit', '-q', '-m', 'fixture');
    git('worktree', 'add', '-q', '--detach', sibling, 'HEAD');
    await writeFile(tracked, '第一次修改\n');
    await app.listen({ host: '127.0.0.1', port: 43233 });
    await page.goto('http://127.0.0.1:43233' + '/?classic');
    await page.getByLabel('本次登录口令').fill('test-owner');
    await page.getByRole('button', { name: '登录' }).click();
    await page.getByLabel('项目名称').fill('续做项目');
    await page.getByRole('button', { name: '创建项目' }).click();
    await page.getByRole('button', { name: '打开 续做项目' }).click();
    await page.getByLabel('工作目录').fill(repoDir);
    await page.getByRole('button', { name: '登记工作区' }).click();
    await page.getByRole('button', { name: '观察工作区' }).click();
    await expect(page.getByText(/观察时间：/)).toBeVisible();
    await page.getByLabel('工作目录', { exact: true }).fill(sibling);
    await page.getByRole('button', { name: '登记工作区' }).click();
    const create = page.getByRole('form', { name: '新建变更' });
    await create.getByLabel('变更标题').fill('续做变更');
    await create.getByLabel('目标', { exact: true }).fill('完成续做核对');
    await create.getByRole('button', { name: '创建变更' }).click();
    await page.getByLabel('会话工作区').selectOption({ label: repoDir });
    await page.getByRole('button', { name: '开始手动会话' }).click();
    await expect(page.getByText(/活跃：Web 手动 · 代次 1/)).toBeVisible();
    await page.getByRole('button', { name: '填写保存点' }).click();
    const checkpoint = page.getByRole('form', { name: '保存点' });
    await checkpoint.getByLabel('工作区观察').selectOption({ index: 1 });
    await checkpoint.getByLabel('已完成').fill('完成初始化');
    await checkpoint.getByLabel('已知失败').fill('无');
    await checkpoint.getByLabel('未验证').fill('交接渲染未验证');
    await checkpoint.getByLabel('阻塞项').fill('无');
    await checkpoint.getByLabel('下一步').fill('切换工具继续');
    const latest = /\/checkpoints\?latest=1$/;
    const reads: string[] = [];
    page.on('request', request => {
      if (request.method() === 'GET' && latest.test(request.url())) reads.push(request.url());
    });
    await checkpoint.getByRole('button', { name: '保存进度' }).click();
    await expect(page.getByText('已确认保存进度。')).toBeVisible();
    // 生成固定交接并渲染确定性材料
    await page.getByRole('button', { name: '生成固定交接' }).click();
    await expect(page.getByText('交接文件已生成')).toBeVisible();
    await expect(page.getByText(/捕获版本 3/)).toBeVisible();
    await page.getByRole('button', { name: '读取固定交接' }).click();
    const material = page.locator('[aria-label="固定交接材料"]');
    await expect(material).toBeVisible();
    await expect(material).toContainText('完成续做核对');
    await expect(material).toContainText('切换工具继续');
    await expect(material).toContainText('续做须知');
    // 原观察中已有未提交改动，文件没有进一步变化。
    await page.getByLabel('续做核对工作区').selectOption({ label: repoDir });
    await page.getByRole('button', { name: '对比最近保存点与当前文件' }).click();
    await expect(page.getByText('当前文件与原观察未发现差异。')).toBeVisible();
    await expect(page.getByText(`原观察：${repoDir}`, { exact: false })).toBeVisible();
    await expect(page.getByText(`本次核对：${repoDir}`, { exact: false })).toBeVisible();

    // 泳道只在展开时读取摘要，核对当前文件需要单独操作。
    const board = page.getByRole('region', { name: '全部变更' });
    const row = board.getByRole('row', { name: '续做变更', exact: true });
    const entry = row.getByRole('button', { name: '续做变更', exact: true });
    const resume = row.getByRole('button', { name: '上次进度' });
    const summary = board.getByRole('region', { name: '最近保存点' });
    const comparisons: string[] = [];
    const writes: string[] = [];
    page.on('request', request => {
      if (!request.url().includes('/api/v1/')) return;
      if (request.method() !== 'GET') writes.push(request.url());
      else if (request.url().includes('/continuation/')) comparisons.push(request.url());
    });
    await expect(resume).toBeVisible();
    expect(reads).toHaveLength(0);
    await page.route(latest, route => route.abort('internetdisconnected'), { times: 1 });
    await resume.press('Enter');
    await expect(summary.getByRole('alert')).toContainText('读取保存点失败');
    const retry = page.waitForResponse(response => latest.test(response.url()) && response.ok());
    await summary.getByRole('button', { name: '重试读取' }).click();
    const { changeVersion, checkpoints: [point] } = await (await retry).json();
    for (const value of ['下一步', '切换工具继续', '交接渲染未验证', repoDir, '完成初始化']) {
      await expect(summary).toContainText(value);
    }
    expect(reads).toHaveLength(2);
    expect(comparisons).toEqual([]);
    const check = summary.getByRole('button', { name: '核对当前文件' });
    await check.click();
    await expect(summary.getByRole('status')).toContainText('当前文件与原观察未发现差异');
    await expect(summary.locator('time')).toHaveCount(2);
    await expect(summary.locator('time').first()).toHaveAttribute('datetime', point.createdAt);
    await expect(summary.locator('time').last()).toHaveAttribute('datetime', point.observationCreatedAt);
    expect(comparisons).toHaveLength(1);
    const comparison = new URL(comparisons[0]);
    expect(comparison.pathname).toContain('/continuation/' + point.observationWorkspaceId);
    expect(Object.fromEntries(comparison.searchParams)).toMatchObject({
      checkpointId: point.id, changeVersion: String(changeVersion), bindingVersion: String(point.observationBindingVersion),
    });

    // 同一已跟踪文件仍然是 M，仅凭路径和状态无法识别再次修改。
    await writeFile(tracked, '第二次修改\n');
    await check.click();
    await expect(summary.getByText('已跟踪文件的改动与原观察不同。')).toBeVisible();
    await expect(summary.getByRole('status')).toContainText('当前文件和原观察有差异');
    // 保存后新增源码改动：材料过时被识别，文件不被回滚
    await writeFile(join(repoDir, 'notes.txt'), '工具 A 保存之后的新工作\n');
    await check.click();
    await expect(summary.getByRole('status')).toContainText('当前文件和原观察有差异');
    await expect(summary).toContainText('新增');
    await expect(summary).toContainText('notes.txt');
    const originalViewport = page.viewportSize()!;
    for (const [size, width, height] of [['desktop', 1440, 900], ['mobile', 390, 844]] as const) {
      await page.setViewportSize({ width, height });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await board.screenshot({ path: testInfo.outputPath('resume-' + size + '.png'), animations: 'disabled' });
    }
    await page.setViewportSize(originalViewport);
    const reread = page.waitForResponse(response => latest.test(response.url()) && response.ok());
    await board.getByRole('button', { name: '刷新进度' }).click();
    await reread;
    await expect(summary).toContainText('切换工具继续');
    await expect(summary).not.toContainText('notes.txt');
    expect(comparisons).toHaveLength(3);
    await summary.getByRole('button', { name: '进入开发' }).press('Enter');
    const changeId = new URL(reads[0]).pathname.split('/').at(-2);
    await expect(page.locator('#flow-work-' + changeId)).toBeFocused();
    await page.getByRole('button', { name: '返回看板' }).press('Enter');
    await expect(entry).toBeFocused();
    expect(writes).toEqual([]);

    const handoff = page.locator('#flow-handoff-' + changeId);
    const compare = handoff.getByRole('button', { name: '对比最近保存点与当前文件' });
    await compare.click();
    await expect(handoff.getByText(/当前文件和原观察有差异/)).toBeVisible();
    expect(Object.fromEntries(new URL(comparisons[3]).searchParams)).toEqual({
      latest: '1', changeVersion: String(changeVersion), bindingVersion: '1',
    });
    await expect(page.getByText('新增 ?? notes.txt')).toBeVisible();
    const [siblingId] = await page.getByLabel('续做核对工作区').selectOption({ label: sibling });
    await expect(page.getByText('新增 ?? notes.txt')).toHaveCount(0);
    await page.getByRole('button', { name: '对比最近保存点与当前文件' }).click();
    await expect(page.getByText(/跨工作区对比/)).toBeVisible();
    await expect(page.getByText(`原观察：${repoDir}`, { exact: false })).toBeVisible();
    await expect(page.getByText(`本次核对：${sibling}`, { exact: false })).toBeVisible();
    expect(await readFile(join(repoDir, 'notes.txt'), 'utf8')).toContain('工具 A 保存之后的新工作');
    expect(await readFile(tracked, 'utf8')).toBe('第二次修改\n');

    // Another tab can revise the change between reading a checkpoint and comparing files.
    await resume.press('Enter');
    await expect(check).toBeVisible();
    const origin = new URL(page.url()).origin;
    const url = origin + '/api/v1/changes/' + changeId;
    const headers = { origin, 'x-specmill-request': '1' };
    const revision = await page.request.patch(url, { headers, data: {
      requestId: 'revise-during-resume', expectedVersion: changeVersion,
      payload: { title: '续做变更', goal: '修订目标', scope: '', nonGoals: '', criteria: ['保留新的验收条件'] },
    } });
    expect(revision.status()).toBe(200);
    await compare.click();
    await expect(handoff.getByRole('alert')).toContainText('刷新进度');
    await expect(handoff.getByText(/跨工作区对比/)).toHaveCount(0);
    await check.click();
    await expect(summary.getByRole('alert')).toContainText('刷新进度');
    await expect(summary).not.toContainText('notes.txt');
    await board.getByRole('button', { name: '刷新进度' }).click();
    await expect(summary).toContainText('规格依据已变化');
    await expect(handoff.getByRole('alert')).toHaveCount(0);
    await expect(handoff.getByLabel('续做核对工作区')).toHaveValue(siblingId);
    await expect(summary.getByRole('alert')).toHaveCount(0);
    await summary.press('Escape');
    await expect(resume).toBeFocused();
    await expect(summary).toHaveCount(0);

    // A failed list refresh must not hide immutable snapshots or re-create them on retry.
    const snapshots = url + '/handoffs';
    await page.route(snapshots, route => route.abort('internetdisconnected'), { times: 1 });
    await board.getByRole('button', { name: '刷新进度' }).click();
    await expect(handoff.getByRole('alert')).toContainText('读取交接快照失败');
    await expect(handoff.getByRole('button', { name: '读取固定交接' })).toBeVisible();
    await expect(material).toContainText('切换工具继续');
    await handoff.getByRole('button', { name: '重试读取交接快照' }).click();
    await expect(handoff.getByRole('alert')).toHaveCount(0);

    const canceled = await page.request.post(url + '/cancel', { headers, data: {
      requestId: 'pause-during-resume', expectedVersion: changeVersion + 1, payload: { reason: '暂停本轮' },
    } });
    expect(canceled.ok()).toBe(true);
    const reopened = await page.request.post(url + '/reopen', { headers, data: {
      requestId: 'reopen-during-resume', expectedVersion: changeVersion + 2, payload: {},
    } });
    expect(reopened.ok()).toBe(true);
    await board.getByRole('button', { name: '刷新进度' }).click();
    await expect(row).toContainText('周期 2');
    await resume.press('Enter');
    await expect(summary).toContainText('记录来自上一周期');
    await expect(summary).toContainText('切换工具继续');
    await expect(summary).not.toContainText('notes.txt');
    await summary.getByRole('button', { name: '核对规格' }).press('Enter');
    const saved = page.getByRole('region', { name: '已保存草案' });
    await expect(saved).toContainText('修订目标');
    await expect(saved).toContainText('保留新的验收条件');
    await expect(page.locator('#flow-spec-' + changeId)).toBeFocused();
    expect(writes).toEqual([]);
  } finally {
    await page.close();
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(repoDir, { recursive: true, force: true });
    await rm(sibling, { recursive: true, force: true });
  }
});
