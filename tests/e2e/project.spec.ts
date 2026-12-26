import { test, expect } from '@playwright/test';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { execFile, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { encodeSecret } from '../../src/shared/credentials.js';
import { buildApp } from '../../src/server/app.js';

test('two local workbenches keep separate logins in the same browser profile', async ({ page, context }) => {
  const root = await mkdtemp(join(tmpdir(), 'specmill-two-ports-'));
  const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
  const other = await context.newPage();
  try {
    for (const [tab, port, name] of [[page, 43581, '原项目'], [other, 43582, '恢复项目']] as const) {
      const app = await buildApp({ dataDir: join(root, String(port)), port, ownerToken: 'owner-' + port, agentToken: 'agent-' + port, webDir: resolve('dist') });
      apps.push(app);
      await app.listen({ host: '127.0.0.1', port });
      await tab.goto('http://127.0.0.1:' + port + '/?classic');
      await tab.getByLabel('本次登录口令').fill('owner-' + port);
      await tab.getByRole('button', { name: '登录' }).click();
      await tab.getByLabel('项目名称').fill(name);
      await tab.getByRole('button', { name: '创建项目' }).click();
      await expect(tab.getByRole('button', { name: '打开 ' + name })).toBeVisible();
    }
    for (const [tab, name, unrelated] of [[page, '原项目', '恢复项目'], [other, '恢复项目', '原项目']] as const) {
      await tab.getByLabel('项目名称').fill(name + '二');
      const saved = tab.waitForResponse(response => response.url().endsWith('/projects') && response.request().method() === 'POST');
      await tab.getByRole('button', { name: '创建项目' }).click();
      expect((await saved).status()).toBe(201);
      await expect(tab.getByRole('button', { name: '打开 ' + name + '二' })).toBeVisible();
      await expect(tab.getByRole('button', { name: '打开 ' + unrelated })).toHaveCount(0);
      await tab.getByRole('button', { name: '打开 ' + name, exact: true }).click();
      await expect(tab.getByLabel('工作目录', { exact: true })).toBeVisible();
    }
  } finally {
    await other.close();
    await Promise.all(apps.map(app => app.close()));
    await rm(root, { recursive: true, force: true });
  }
});

test('user logs in and sees a saved project after restart', async ({ page }, testInfo) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'specmill-e2e-'));
  const options = { dataDir, port: 43219, ownerToken: 'test-owner', agentToken: 'test-agent', webDir: resolve('dist') };
  let app = await buildApp(options);
  try {
    await app.listen({ host: '127.0.0.1', port: options.port });
    await page.goto('http://127.0.0.1:43219' + '/?classic');
    await page.getByLabel('本次登录口令').fill('test-owner');
    await page.getByRole('button', { name: '登录' }).click();
    await page.getByLabel('项目名称').fill('浏览器测试项目');
    await page.getByRole('button', { name: '创建项目' }).click();
    await expect(page.getByText('浏览器测试项目', { exact: true })).toBeVisible();
    await app.close();
    app = await buildApp(options);
    await app.listen({ host: '127.0.0.1', port: options.port });
    await page.reload();
    await page.getByLabel('本次登录口令').fill('test-owner');
    await page.getByRole('button', { name: '登录' }).click();
    await expect(page.getByText('浏览器测试项目', { exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('projects-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: testInfo.outputPath('projects-mobile.png'), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const longName = '很长的项目名称'.repeat(20);
    await page.getByLabel('项目名称').fill(longName);
    await page.getByRole('button', { name: '创建项目' }).click();
    const openLong = page.getByRole('button', { name: `打开 ${longName}` });
    await expect(openLong).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    let releaseWorkspaces = () => {};
    let reportWorkspaces = () => {};
    const workspacesGate = new Promise<void>(resolveGate => { releaseWorkspaces = resolveGate; });
    const workspacesCaptured = new Promise<void>(resolveCaptured => { reportWorkspaces = resolveCaptured; });
    let capacityRequested = false;
    await page.route('**/api/v1/projects/*/workspaces', async route => { reportWorkspaces(); await workspacesGate; await route.continue(); });
    await page.route('**/api/v1/projects/*/capacity', async route => { capacityRequested = true; await route.continue(); });
    try {
      await openLong.focus();
      await page.keyboard.press('Enter');
      await workspacesCaptured;
      await expect.poll(() => capacityRequested, { timeout: 3000 }).toBe(true);
    } finally {
      releaseWorkspaces();
      await page.unroute('**/api/v1/projects/*/workspaces');
      await page.unroute('**/api/v1/projects/*/capacity');
    }
    await expect(page.getByRole('heading', { name: longName })).toBeVisible();
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('user sees the reason for a rejected project and keeps the input', async ({ page }) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'specmill-e2e-'));
  const app = await buildApp({ dataDir, port: 43220, ownerToken: 'test-owner', agentToken: 'test-agent', webDir: resolve('dist') });
  try {
    await app.listen({ host: '127.0.0.1', port: 43220 });
    await page.goto('http://127.0.0.1:43220' + '/?classic');
    await page.getByLabel('本次登录口令').fill('test-owner');
    await page.getByRole('button', { name: '登录' }).click();
    await page.getByLabel('项目名称').fill('   ');
    await page.getByRole('button', { name: '创建项目' }).click();
    await expect(page.getByRole('alert')).toContainText('项目名称不能为空');
    await expect(page.getByLabel('项目名称')).toHaveValue('   ');
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('a saved project is not presented as unsaved when the list refresh fails', async ({ page }) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'specmill-e2e-'));
  const app = await buildApp({ dataDir, port: 43221, ownerToken: 'test-owner', agentToken: 'test-agent', webDir: resolve('dist') });
  try {
    await app.listen({ host: '127.0.0.1', port: 43221 });
    await page.goto('http://127.0.0.1:43221' + '/?classic');
    await page.getByLabel('本次登录口令').fill('test-owner');
    await page.getByRole('button', { name: '登录' }).click();
    await expect(page.getByLabel('项目名称')).toBeVisible();
    let failNextRead = false;
    await page.route('**/api/v1/projects', async route => {
      if (route.request().method() === 'POST') { failNextRead = true; await route.continue(); return; }
      if (failNextRead) { failNextRead = false; await route.fulfill({ status: 503, body: 'unavailable' }); return; }
      await route.continue();
    });
    await page.getByLabel('项目名称').fill('已保存项目');
    await page.getByRole('button', { name: '创建项目' }).click();
    await expect(page.getByRole('alert')).toContainText('项目已保存，但列表刷新失败');
    await expect(page.getByLabel('项目名称')).toHaveValue('');
    const projects = await page.evaluate(async () => (await (await fetch('/api/v1/projects')).json()).projects);
    expect(projects.filter((project: { name: string }) => project.name === '已保存项目')).toHaveLength(1);
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('project input cannot change while a create request is in flight', async ({ page }) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'specmill-e2e-'));
  const app = await buildApp({ dataDir, port: 43224, ownerToken: 'test-owner', agentToken: 'test-agent', webDir: resolve('dist') });
  let releaseRequest = () => {};
  const pending = new Promise<void>(resolveRequest => { releaseRequest = resolveRequest; });
  try {
    await app.listen({ host: '127.0.0.1', port: 43224 });
    await page.goto('http://127.0.0.1:43224' + '/?classic');
    await page.getByLabel('本次登录口令').fill('test-owner');
    await page.getByRole('button', { name: '登录' }).click();
    await expect(page.getByLabel('项目名称')).toBeVisible();
    await page.route('**/api/v1/projects', async route => {
      if (route.request().method() === 'POST') await pending;
      await route.continue();
    });
    await page.getByLabel('项目名称').fill('正在保存');
    await page.getByRole('button', { name: '创建项目' }).click();
    await expect(page.getByLabel('项目名称')).toBeDisabled({ timeout: 1000 });
    releaseRequest();
    await expect(page.getByText('正在保存', { exact: true })).toBeVisible();
  } finally {
    releaseRequest();
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('retry after a lost create response does not create a duplicate', async ({ page }) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'specmill-e2e-'));
  const app = await buildApp({ dataDir, port: 43222, ownerToken: 'test-owner', agentToken: 'test-agent', webDir: resolve('dist') });
  try {
    await app.listen({ host: '127.0.0.1', port: 43222 });
    await page.goto('http://127.0.0.1:43222' + '/?classic');
    await page.getByLabel('本次登录口令').fill('test-owner');
    await page.getByRole('button', { name: '登录' }).click();
    await expect(page.getByLabel('项目名称')).toBeVisible();
    let loseResponse = true;
    await page.route('**/api/v1/projects', async route => {
      if (route.request().method() === 'POST' && loseResponse) {
        loseResponse = false;
        await route.fetch();
        await route.abort('failed');
        return;
      }
      await route.continue();
    });
    await page.getByLabel('项目名称').fill('丢失响应项目');
    await page.getByRole('button', { name: '创建项目' }).click();
    await expect(page.getByRole('alert')).toContainText('结果未知');
    await expect(page.getByLabel('项目名称')).toHaveValue('丢失响应项目');
    await page.getByRole('button', { name: '创建项目' }).click();
    await expect(page.getByText('丢失响应项目', { exact: true })).toHaveCount(1);
    const projects = await page.evaluate(async () => (await (await fetch('/api/v1/projects')).json()).projects);
    expect(projects.filter((project: { name: string }) => project.name === '丢失响应项目')).toHaveLength(1);
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('a delayed workspace list cannot hide a newly bound workspace', async ({ page }) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'specmill-e2e-workspace-race-'));
  const repoDir = await mkdtemp(join(tmpdir(), 'specmill-e2e-repo-race-'));
  const init = spawnSync('git', ['-C', repoDir, 'init', '-q'], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL' } });
  if (init.status !== 0) throw new Error(init.stderr);
  const app = await buildApp({ dataDir, port: 43241, ownerToken: 'test-owner', agentToken: 'test-agent', webDir: resolve('dist') });
  let release = () => {};
  let captured = () => {};
  const gate = new Promise<void>(resolveGate => { release = resolveGate; });
  const ready = new Promise<void>(resolveReady => { captured = resolveReady; });
  try {
    await app.listen({ host: '127.0.0.1', port: 43241 });
    await page.goto('http://127.0.0.1:43241' + '/?classic');
    await page.getByLabel('本次登录口令').fill('test-owner');
    await page.getByRole('button', { name: '登录' }).click();
    await page.getByLabel('项目名称').fill('工作区并发');
    await page.getByRole('button', { name: '创建项目' }).click();
    let first = true;
    await page.route('**/api/v1/projects/*/workspaces', async route => {
      if (route.request().method() === 'GET' && first) {
        first = false;
        const old = await route.fetch(); captured(); await gate;
        await route.fulfill({ response: old, headers: { ...old.headers(), 'x-test-old-list': 'yes' } });
      } else await route.continue();
    });
    await page.getByRole('button', { name: '打开 工作区并发' }).click();
    await ready;
    await page.getByLabel('工作目录').fill(repoDir);
    await page.getByRole('button', { name: '登记工作区' }).click();
    await expect(page.getByRole('heading', { name: '已登记工作区' })).toBeVisible();
    const oldResponse = page.waitForResponse(response => response.headers()['x-test-old-list'] === 'yes');
    release(); await oldResponse;
    await page.evaluate(() => new Promise(requestAnimationFrame));
    await expect(page.getByRole('heading', { name: '已登记工作区' })).toBeVisible();
  } finally {
    release(); await page.close(); await app.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(repoDir, { recursive: true, force: true });
  }
});

test('user binds a Git workspace and observes uncommitted files', async ({ page }, testInfo) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'specmill-e2e-'));
  const repoDir = await mkdtemp(join(tmpdir(), 'specmill-中文 仓库-'));
  const init = spawnSync('git', ['-C', repoDir, 'init', '-q'], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL' } });
  if (init.status !== 0) throw new Error(init.stderr);
  await writeFile(join(repoDir, 'unfinished.txt'), 'unfinished');
  const app = await buildApp({ dataDir, port: 43223, ownerToken: 'test-owner', agentToken: 'test-agent', webDir: resolve('dist') });
  try {
    await app.listen({ host: '127.0.0.1', port: 43223 });
    expect((await fetch('http://127.0.0.1:43223/api/v1/project-overviews')).status).toBe(401);
    await page.goto('http://127.0.0.1:43223' + '/?classic');
    await page.getByLabel('本次登录口令').fill('test-owner');
    await page.getByRole('button', { name: '登录' }).click();
    await page.getByLabel('项目名称').fill('工作区浏览测试');
    await page.getByRole('button', { name: '创建项目' }).click();
    await page.getByRole('button', { name: '打开 工作区浏览测试' }).click();
    await page.getByLabel('工作目录').fill(repoDir);
    await page.getByRole('button', { name: '登记工作区' }).click();
    await page.getByLabel('未跟踪文件（每行一个相对路径）').fill('unfinished.txt');
    await page.getByRole('button', { name: '观察工作区' }).click();
    await expect(page.getByText('尚无提交', { exact: true })).toBeVisible();
    await expect(page.getByRole('listitem').filter({ hasText: 'unfinished.txt' })).toBeVisible();
    await expect(page.getByText(/9b569cd062350ef2/)).toBeVisible();
    await expect(page.getByText(/忽略文件未覆盖/)).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('workspace-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: testInfo.outputPath('workspace-mobile.png'), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const nav = page.getByRole('navigation', { name: '项目内容' });
    const exportLink = nav.getByRole('link', { name: '导出恢复包' });
    await exportLink.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#project-export$/);
    await expect(page.getByRole('heading', { name: '导出恢复包' })).toBeInViewport();
    await nav.getByRole('link', { name: '工作区' }).click();
    await expect(page).toHaveURL(/#project-workspaces$/);
    await page.setViewportSize({ width: 1280, height: 720 });
    await writeFile(join(repoDir, 'unfinished.txt'), 'changed');
    await page.getByRole('button', { name: '观察工作区' }).click();
    const history = page.getByLabel('查看历史观察');
    await expect(history.locator('option')).toHaveCount(2);
    await history.selectOption({ index: 1 });
    await expect(page.getByText(/9b569cd062350ef2/)).toBeVisible();
    await expect(page.getByText(/观察路径：/)).toBeVisible();
    await page.getByRole('button', { name: '返回项目列表' }).click();
    await page.getByRole('button', { name: '打开 工作区浏览测试' }).click();
    await expect(page.getByRole('listitem').filter({ hasText: 'unfinished.txt' })).toBeVisible();
    await expect(page.getByLabel('查看历史观察').locator('option')).toHaveCount(2);
    await page.getByLabel('查看历史观察').selectOption({ index: 1 });
    await expect(page.getByText(/9b569cd062350ef2/)).toBeVisible();
    await rm(repoDir, { recursive: true, force: true });
    await page.getByRole('button', { name: '返回项目列表' }).click();
    await expect(page.getByText(/目录不存在或不是目录/)).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: testInfo.outputPath('project-overview-mobile.png'), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(repoDir, { recursive: true, force: true });
  }
});

test('project list remains usable if its overview is unavailable', async ({ page }) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'specmill-e2e-overview-failure-'));
  const app = await buildApp({ dataDir, port: 43243, ownerToken: 'test-owner', agentToken: 'test-agent', webDir: resolve('dist') });
  try {
    await app.listen({ host: '127.0.0.1', port: 43243 });
    await page.route('**/api/v1/project-overviews', route => route.fulfill({ status: 503, body: 'unavailable' }));
    await page.goto('http://127.0.0.1:43243' + '/?classic');
    await page.getByLabel('本次登录口令').fill('test-owner');
    await page.getByRole('button', { name: '登录' }).click();
    await page.getByLabel('项目名称').fill('摘要不可用');
    await page.getByRole('button', { name: '创建项目' }).click();
    await expect(page.getByText('项目摘要暂不可用。')).toBeVisible();
    await page.getByRole('button', { name: '打开 摘要不可用' }).click();
    await expect(page.getByRole('heading', { name: '摘要不可用' })).toBeVisible();
  } finally {
    await page.close(); await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('user confirms a moved repository when no commit can establish its identity', async ({ page }) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'specmill-e2e-'));
  const repoParent = await mkdtemp(join(tmpdir(), 'specmill-move-'));
  const repoDir = join(repoParent, 'original');
  const movedDir = join(repoParent, 'moved');
  await mkdir(repoDir);
  const init = spawnSync('git', ['-C', repoDir, 'init', '-q'], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL' } });
  if (init.status !== 0) throw new Error(init.stderr);
  const app = await buildApp({ dataDir, port: 43225, ownerToken: 'test-owner', agentToken: 'test-agent', webDir: resolve('dist') });
  try {
    await app.listen({ host: '127.0.0.1', port: 43225 });
    await page.goto('http://127.0.0.1:43225' + '/?classic');
    await page.getByLabel('本次登录口令').fill('test-owner');
    await page.getByRole('button', { name: '登录' }).click();
    await page.getByLabel('项目名称').fill('移动仓库测试');
    await page.getByRole('button', { name: '创建项目' }).click();
    await page.getByRole('button', { name: '打开 移动仓库测试' }).click();
    await page.getByLabel('工作目录').fill(repoDir);
    await page.getByRole('button', { name: '登记工作区' }).click();
    await expect(page.getByLabel('更换工作目录')).toBeVisible();
    if (dirname(resolve(repoDir)) !== resolve(repoParent) || dirname(resolve(movedDir)) !== resolve(repoParent)) throw new Error('Invalid test move target');
    await rename(repoDir, movedDir);
    await page.getByLabel('更换工作目录').fill(movedDir);
    await page.getByRole('button', { name: '更换绑定' }).click();
    await expect(page.getByRole('alert')).toContainText('没有可核对的历史提交');
    let loseConfirmation = true;
    await page.route('**/api/v1/projects/*/workspaces', async route => {
      if (route.request().method() === 'POST' && loseConfirmation) {
        loseConfirmation = false;
        await route.fetch();
        await route.abort('failed');
        return;
      }
      await route.continue();
    });
    await page.getByRole('button', { name: '确认仍要绑定' }).click();
    await expect(page.getByRole('alert')).toContainText('结果未知');
    await expect(page.getByRole('button', { name: '确认仍要绑定' })).toBeVisible({ timeout: 1000 });
    await page.getByRole('button', { name: '确认仍要绑定' }).click();
    await expect(page.getByText(/绑定版本 2/)).toBeVisible();
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(repoParent, { recursive: true, force: true });
  }
});

test('user creates, edits, cancels and reopens a change draft', async ({ page }, testInfo) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'specmill-e2e-'));
  const app = await buildApp({ dataDir, port: 43226, ownerToken: 'test-owner', agentToken: 'test-agent', webDir: resolve('dist') });
  try {
    await app.listen({ host: '127.0.0.1', port: 43226 });
    await page.goto('http://127.0.0.1:43226' + '/?classic');
    await page.getByLabel('本次登录口令').fill('test-owner');
    await page.getByRole('button', { name: '登录' }).click();
    await page.getByLabel('项目名称').fill('草案页面测试');
    await page.getByRole('button', { name: '创建项目' }).click();
    await page.getByRole('button', { name: '打开 草案页面测试' }).click();
    const create = page.getByRole('form', { name: '新建变更' });
    await create.getByLabel('变更标题').fill('续做草案');
    await create.getByLabel('目标', { exact: true }).fill('保留目标');
    await create.getByLabel('范围', { exact: true }).fill('个人项目');
    await create.getByLabel('非目标').fill('多人审批');
    await create.getByLabel('验收条件（每行一项）').fill('可以读取保存点');
    await create.getByRole('button', { name: '创建变更' }).click();
    const existingHeading = page.getByRole('heading', { name: '续做草案' });
    await expect(existingHeading).toBeVisible();
    expect(await existingHeading.evaluate((heading, form) => Boolean(heading.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING), await create.elementHandle())).toBe(true);
    const newLink = page.getByRole('link', { name: '新建变更' });
    await newLink.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#new-change$/);
    await expect(create).toBeInViewport();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: testInfo.outputPath('change-mobile.png'), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.getByRole('button', { name: '编辑 续做草案' }).click();
    const edit = page.getByRole('form', { name: '编辑变更' });
    await edit.getByRole('textbox', { name: '目标', exact: true }).fill('更新的目标');
    await edit.getByRole('button', { name: '保存草案' }).click();
    await expect(page.getByRole('button', { name: '编辑 续做草案' })).toBeVisible();
    await expect(page.getByText('更新的目标', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '取消变更 续做草案' }).click();
    await page.getByLabel('取消原因').fill('暂缓');
    await page.getByRole('button', { name: '确认取消' }).click();
    await expect(page.getByText(/已取消 · 版本 3/)).toBeVisible();
    await page.getByText('状态历史').click();
    await expect(page.getByText(/原因：暂缓/)).toBeVisible();
    await page.getByRole('button', { name: '重新打开 续做草案' }).click();
    await expect(page.getByText(/草案 · 周期 2/)).toBeVisible();
    await page.getByRole('button', { name: '返回项目列表' }).click();
    await expect(page.getByText('进行中变更：1')).toBeVisible();
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('change list distinguishes loading from an empty result', async ({ page }) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'specmill-e2e-loading-'));
  const app = await buildApp({ dataDir, port: 43239, ownerToken: 'test-owner', agentToken: 'test-agent', webDir: resolve('dist') });
  let release = () => {};
  const gate = new Promise<void>(resolveGate => { release = resolveGate; });
  try {
    await app.listen({ host: '127.0.0.1', port: 43239 });
    await page.goto('http://127.0.0.1:43239' + '/?classic');
    await page.getByLabel('本次登录口令').fill('test-owner');
    await page.getByRole('button', { name: '登录' }).click();
    await page.getByLabel('项目名称').fill('加载状态');
    await page.getByRole('button', { name: '创建项目' }).click();
    await page.route('**/api/v1/projects/*/changes', async route => { if (route.request().method() === 'GET') await gate; await route.continue(); });
    await page.getByRole('button', { name: '打开 加载状态' }).click();
    await expect(page.getByText('正在读取变更。')).toBeVisible();
    await expect(page.getByText('尚无变更。')).toHaveCount(0);
    release();
    await expect(page.getByText('尚无变更。')).toBeVisible();
  } finally {
    release();
    await page.close();
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('a delayed initial change list cannot hide a newly created change', async ({ page }) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'specmill-e2e-stale-list-'));
  const app = await buildApp({ dataDir, port: 43240, ownerToken: 'test-owner', agentToken: 'test-agent', webDir: resolve('dist') });
  let release = () => {};
  let reportCaptured = () => {};
  const gate = new Promise<void>(resolveGate => { release = resolveGate; });
  const captured = new Promise<void>(resolveCaptured => { reportCaptured = resolveCaptured; });
  let first = true;
  try {
    await app.listen({ host: '127.0.0.1', port: 43240 });
    await page.goto('http://127.0.0.1:43240' + '/?classic');
    await page.getByLabel('本次登录口令').fill('test-owner');
    await page.getByRole('button', { name: '登录' }).click();
    await page.getByLabel('项目名称').fill('并发读取');
    await page.getByRole('button', { name: '创建项目' }).click();
    await page.route('**/api/v1/projects/*/changes', async route => {
      if (route.request().method() === 'GET' && first) {
        first = false;
        const old = await route.fetch();
        reportCaptured();
        await gate;
        await route.fulfill({ response: old, headers: { ...old.headers(), 'x-test-old-list': 'yes' } });
      } else await route.continue();
    });
    await page.getByRole('button', { name: '打开 并发读取' }).click();
    await captured;
    const form = page.getByRole('form', { name: '新建变更' });
    await form.getByLabel('变更标题').fill('新建后仍可见');
    await form.getByRole('button', { name: '创建变更' }).click();
    await expect(page.getByRole('heading', { name: '新建后仍可见' })).toBeVisible();
    const oldResponse = page.waitForResponse(response => response.request().method() === 'GET' && response.headers()['x-test-old-list'] === 'yes');
    release();
    await oldResponse;
    await page.evaluate(() => new Promise(requestAnimationFrame));
    await expect(page.getByRole('heading', { name: '新建后仍可见' })).toBeVisible();
    await expect(page.getByText('尚无变更。')).toHaveCount(0);
  } finally {
    release();
    await page.close();
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('[spec.draft] user previews Markdown and freezes a baseline with advisory hints', async ({ page }) => {
  test.setTimeout(60000);
  const dataDir = await mkdtemp(join(tmpdir(), 'specmill-e2e-'));
  const repoDir = await mkdtemp(join(tmpdir(), 'specmill-spec-e2e-'));
  const init = spawnSync('git', ['-C', repoDir, 'init', '-q'], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL' } });
  if (init.status !== 0) throw new Error(init.stderr);
  await writeFile(join(repoDir, 'spec.md'), '# 目标\r\n允许续做。\r\n<script>window.specmillInjected = true</script>');
  const app = await buildApp({ dataDir, port: 43227, ownerToken: 'test-owner', agentToken: 'test-agent', webDir: resolve('dist') });
  try {
    await app.listen({ host: '127.0.0.1', port: 43227 });
    await page.goto('http://127.0.0.1:43227' + '/?classic');
    await page.getByLabel('本次登录口令').fill('test-owner');
    await page.getByRole('button', { name: '登录' }).click();
    await page.getByLabel('项目名称').fill('冻结基线测试');
    await page.getByRole('button', { name: '创建项目' }).click();
    await page.getByRole('button', { name: '打开 冻结基线测试' }).click();
    await page.getByLabel('工作目录').fill(repoDir);
    await page.getByRole('button', { name: '登记工作区' }).click();
    const create = page.getByRole('form', { name: '新建变更' });
    await create.getByLabel('变更标题').fill('规格变更');
    const input = create.getByLabel('验收条件（每行一项）');
    const checks = create.getByRole('group', { name: '规格自查' });
    await input.fill('[test:save,save] 可保存进度');
    await checks.locator('summary').click();
    await expect(checks).toContainText('测试标识无效');
    await expect(checks).toContainText('异常路径');
    await input.fill('[test:save] [assert:id]\n[test:open] 打开后显示修改\n[test:export] 导出项目包\n[test:retry] 保存失败后可以重试');
    await expect(checks).toContainText('条件 1 · 只有测试或断言标识');
    await expect(checks).toContainText('条件 3 · 导出的异常路径');
    await expect(checks).toContainText('模拟导出中断');
    await input.fill('[test:save] 可保存进度\n[test:retry] 保存失败后可以重试');
    await expect(checks).toHaveCount(0);
    await input.fill('可保存进度');
    await create.getByRole('button', { name: '创建变更' }).click();
    await expect(page.getByRole('button', { name: '规格 规格变更' })).toBeVisible({ timeout: 1000 });
    await page.getByRole('button', { name: '规格 规格变更' }).click();
    await page.getByLabel('规格工作区').selectOption({ index: 1 });
    await page.getByLabel('Markdown 相对路径').fill('spec.md');
    await page.getByRole('button', { name: '预览规格' }).click();
    await expect(page.locator('pre').filter({ hasText: 'window.specmillInjected' })).toBeVisible();
    expect(await page.evaluate(() => Object.prototype.hasOwnProperty.call(window, 'specmillInjected'))).toBe(false);
    const previewChecks = page.getByRole('group', { name: '规格自查' });
    await previewChecks.locator('summary').click();
    await expect(previewChecks.getByText(/条件 1.*可手工登记证据/)).toBeVisible();
    await expect(page.getByRole('button', { name: '确认规格基线' })).toBeEnabled();
    await page.getByLabel('选定的规格摘录').fill('# 目标\n允许续做。');
    await page.getByRole('button', { name: '确认规格基线' }).click();
    await expect(page.getByText(/开发中 · 周期 1/)).toBeVisible();
    await expect(page.locator('pre').filter({ hasText: '允许续做。' })).toBeVisible();
    await expect(page.getByText(/来源尚未提交/)).toBeVisible();
    await writeFile(join(repoDir, 'spec.md'), '# 新来源');
    await page.getByRole('button', { name: '规格 规格变更' }).click();
    await page.getByRole('button', { name: '规格 规格变更' }).click();
    await expect(page.getByText(/来源已变化/)).toBeVisible();
    await expect(page.locator('pre').filter({ hasText: '允许续做。' })).toBeVisible();
    await page.getByLabel('规格工作区').selectOption({ index: 1 });
    await page.getByLabel('Markdown 相对路径').fill('spec.md');
    await page.getByRole('button', { name: '预览规格' }).click();
    await page.getByLabel('规格条目关联').selectOption({ index: 1 });
    await expect(page.getByText('与当前基线比较')).toBeVisible();
    await page.getByRole('button', { name: '确认规格基线' }).click();
    await expect(page.getByText(/版本 3/)).toBeVisible();
    await page.getByLabel('查看历史基线').selectOption({ index: 1 });
    await expect(page.locator('pre').filter({ hasText: '允许续做。' })).toBeVisible();
    await page.getByRole('button', { name: '取消变更 规格变更' }).click();
    await page.getByLabel('取消原因').fill('暂缓');
    await page.getByRole('button', { name: '确认取消' }).click();
    const reopen = page.getByRole('button', { name: '重新打开 规格变更' });
    await expect(reopen).toBeDisabled();
    await page.getByLabel('确认继续采用已有规格基线').check();
    await reopen.click();
    await expect(page.getByText(/开发中 · 周期 2/)).toBeVisible();
  } finally {
    await page.close();
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('[fields.suggest] field suggestions stay local until the user chooses, saves and separately freezes', async ({ page }) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'specmill-fields-data-'));
  const repoDir = await mkdtemp(join(tmpdir(), 'specmill-fields-repo-'));
  const excerpt = '脱敏后的引文保留原文的起止位置。';
  const original = '[test:quote] 引文脱敏\n[test:user] 保留说话人角色和发生时间';
  const app = await buildApp({ dataDir, port: 43227, ownerToken: 'test-owner', agentToken: 'test-agent', webDir: resolve('dist') });
  try {
    expect(spawnSync('git', ['-C', repoDir, 'init', '-q'], { windowsHide: true }).status).toBe(0);
    await writeFile(join(repoDir, 'spec.md'), '# 引文\n' + excerpt);
    await app.listen({ host: '127.0.0.1', port: 43227 });
    await page.goto('http://127.0.0.1:43227' + '/?classic');
    await page.getByLabel('本次登录口令').fill('test-owner');
    await page.getByRole('button', { name: '登录' }).click();
    await page.getByLabel('项目名称').fill('字段核对');
    await page.getByRole('button', { name: '创建项目' }).click();
    await page.getByRole('button', { name: '打开 字段核对' }).click();
    await page.getByLabel('工作目录').fill(repoDir);
    await page.getByRole('button', { name: '登记工作区' }).click();
    const writes: string[] = [];
    page.on('request', request => {
      if (/\/changes(?:\/[^/]+(?:\/baselines)?)?$/.test(request.url()) && ['POST', 'PATCH'].includes(request.method())) writes.push(request.method());
    });
    const create = page.getByRole('form', { name: '新建变更' });
    const input = create.getByLabel('验收条件（每行一项）');
    await create.getByLabel('变更标题').fill('引文字段');
    await input.fill(original);
    const box = page.getByRole('region', { name: '关键字段建议' });
    const role = box.getByRole('checkbox', { name: '条件 2 · role' });
    const apply = box.getByRole('button', { name: '确认加入草案' });
    await expect(role).not.toBeChecked();
    await expect(apply).toBeDisabled();
    await role.check();
    await expect(input).toHaveValue(original);
    await expect(box).toContainText('[assert:role]');
    await input.fill(original + '。');
    await expect(role).not.toBeChecked();
    await role.check();
    await apply.click();
    const edited = original.replace('[test:user]', '[test:user] [assert:role]') + '。';
    await expect(input).toHaveValue(edited);
    await expect(role).toHaveCount(0);
    expect(writes).toEqual([]);
    await create.getByRole('button', { name: '创建变更' }).click();
    await page.getByRole('button', { name: '规格 引文字段' }).click();
    await page.getByLabel('规格工作区').selectOption({ index: 1 });
    await page.getByLabel('Markdown 相对路径').fill('spec.md');
    const preview = page.getByRole('button', { name: '预览规格' });
    await preview.click();
    const selection = page.getByLabel('选定的规格摘录');
    await selection.fill(excerpt);
    const start = box.getByRole('checkbox', { name: '条件 1 · start' });
    await expect(start).toHaveCount(0);
    const target = page.getByLabel('摘录对应的验收条件');
    await target.selectOption({ label: '条件 1 · quote' });
    await start.check();
    await selection.fill('不存在于预览中的起止位置');
    await expect(start).toHaveCount(0);
    await selection.fill(excerpt);
    await target.selectOption({ label: '条件 1 · quote' });
    await expect(start).not.toBeChecked();
    await start.check();
    await box.getByRole('checkbox', { name: '条件 1 · end' }).check();
    await expect(box.getByRole('checkbox', { name: '条件 2 · start' })).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await apply.click();
    const edit = page.getByRole('form', { name: '编辑变更' });
    const text = edit.getByLabel('验收条件（每行一项）');
    await expect(text).toHaveValue(edited.replace('[test:quote]', '[test:quote] [assert:start,end]'));
    const freeze = page.getByRole('button', { name: '确认规格基线' });
    await expect(freeze).toBeDisabled();
    expect(writes).toEqual(['POST']);
    await edit.getByRole('checkbox', { name: '条件 2 · occurred_at' }).check();
    await edit.getByRole('button', { name: '确认加入草案' }).click();
    await expect(text).toHaveValue(/.*\[assert:role,occurred_at\]/s);
    await edit.getByRole('button', { name: '保存草案' }).click();
    await expect(page.getByText(/变更已更新，请重新预览/)).toBeVisible();
    await expect(selection).toHaveValue(excerpt);
    await expect(freeze).toBeDisabled();
    expect(writes).toEqual(['POST', 'PATCH']);
    await preview.click();
    await freeze.click();
    await expect(page.getByText(/开发中 · 周期 1/)).toBeVisible();
    await expect(page.getByText('[test:quote] [assert:start,end] 引文脱敏', { exact: true })).toBeVisible();
    expect(writes).toEqual(['POST', 'PATCH', 'POST']);
  } finally {
    await page.close();
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(repoDir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('[fields.compare] compares a draft against tested sources without adopting fields or recording evidence', async ({ page }) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'specmill-compare-data-'));
  const repo = await mkdtemp(join(tmpdir(), 'specmill-compare-repo-'));
  const port = 43227;
  const token = 'd'.repeat(64);
  const app = await buildApp({ dataDir, port, ownerToken: 'test-owner', agentToken: token, webDir: resolve('dist') });
  const run = promisify(execFile);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  const git = async (...args: string[]) => (await run('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
    { cwd: repo, env: { ...env, GIT_CONFIG_GLOBAL: join(dataDir, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' } })).stdout.trim();
  const origin = 'http://127.0.0.1:' + port;
  try {
    await git('init', '-q');
    const file = '引文 fields.test.ts';
    await writeFile(join(repo, file), "it('[quote] quote', () => {\n  expect(value.start).toBe('never-upload-this');\n  expect(value.role).toBe(value.role);\n  expect(value.occurred_at).toBeDefined();\n});\nit('[other] other', () => expect(value.end).toBe(9));");
    await writeFile(join(repo, 'spec.md'), '引文保留起止位置');
    await git('add', '.');
    await git('commit', '-qm', 'first');
    const head = await git('rev-parse', 'HEAD');
    await writeFile(join(dataDir, 'cli-token'), await encodeSecret(token));
    await app.listen({ host: '127.0.0.1', port });
    await page.goto(origin + '/?classic');
    await page.getByLabel('本次登录口令').fill('test-owner');
    await page.getByRole('button', { name: '登录' }).click();
    await page.getByLabel('项目名称').fill('比对样本');
    await page.getByRole('button', { name: '创建项目' }).click();
    const open = page.getByRole('button', { name: '打开 比对样本' });
    await open.click();
    await page.getByLabel('工作目录').fill(repo);
    const bound = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/workspaces'));
    await page.getByRole('button', { name: '登记工作区' }).click();
    expect((await bound).ok()).toBe(true);
    const draft = page.getByRole('form', { name: '新建变更' });
    const criterion = '[test:quote] 引文起止位置、角色和发生时间';
    await draft.getByLabel('变更标题').fill('引文核对');
    await draft.getByLabel('验收条件（每行一项）').fill(criterion);
    await draft.getByRole('button', { name: '创建变更' }).click();
    await page.getByRole('button', { name: '规格 引文核对' }).waitFor();
    const get = async (path: string) => (await app.inject({ url: '/api/v1/' + path, headers: {
      host: '127.0.0.1:' + port, authorization: 'Bearer ' + token,
    } })).json();
    const project = 'projects/' + (await get('projects')).projects[0].id;
    const change = (await get(project + '/changes')).changes[0].id;
    const workspace = (await get(project + '/workspaces')).workspaces[0].id;
    const ref = 'changes/' + change;
    const cli = (...args: string[]) => run(process.execPath, [resolve('dist-cli/cli/main.js'), ...args, '--change', change, '--workspace', workspace,
      '--grant-file', join(dataDir, 'grant'), '--data-dir', dataDir, '--server', origin, '--json'], { cwd: repo, timeout: 15000 });
    await cli('session', 'start', '--binding-version', '1', '--version', '1', '--tool', 'test', '--request-id', 'start-compare');
    const original = await get(ref);
    const report = join(dataDir, 'vitest.json');
    const writeReport = (status: string) => writeFile(report, JSON.stringify({ success: true, numTotalTests: 1, numFailedTestSuites: 0, numFailedTests: 0,
      testResults: [{ name: join(repo, file), status: 'passed', assertionResults: [
        { title: '[quote] quote', status, failureMessages: [], ancestorTitles: [] }] }] }));
    const compare = (clean = 'true', exit = '0') => cli('evidence', 'compare', '--claimed-commit', head, '--claimed-clean', clean, '--exit-status', exit,
      '--report', report, '--test-source', file, '--typescript', createRequire(import.meta.url).resolve('typescript'));
    await writeReport('passed');
    await expect(compare('false')).rejects.toMatchObject({ stderr: expect.stringContaining('INVALID_TEST_SOURCE') });
    expect((await get(ref + '/field-coverage')).status).toBe('absent');
    const result = JSON.parse((await compare()).stdout);
    expect(result.fields.map((item: { status: string }) => item.status)).toEqual(['covered', 'missing', 'missing', 'unknown']);
    expect(result.fields[1].suggestion.example).toBe('expect(actual.end).toEqual(expected_end)');
    expect(result.fields[2].issue).toBe('self_comparison');
    expect(result.fields[3].issue).toBe('presence_only');
    const snapshot = await get(ref + '/field-coverage');
    expect(snapshot).toMatchObject({ status: 'ready', coverage: { commit: head, changeId: change, version: original.version } });
    expect(JSON.stringify(snapshot)).not.toContain('never-upload-this');
    expect(JSON.stringify(snapshot)).not.toContain(repo.replaceAll('\\', '\\\\'));
    await page.getByRole('button', { name: '返回项目列表' }).click();
    await open.click();
    await page.getByRole('button', { name: '规格 引文核对' }).click();
    await page.getByLabel('规格工作区').selectOption({ index: 1 });
    await page.getByLabel('Markdown 相对路径').fill('spec.md');
    await page.getByRole('button', { name: '预览规格' }).click();
    const region = page.getByRole('region', { name: '关键字段建议' });
    await expect(region.locator('[data-field="start"][data-coverage="covered"]')).toContainText('已覆盖');
    await expect(region.locator('[data-field="end"][data-coverage="missing"]')).toContainText('需补测');
    await expect(region).toContainText('引文 fields.test.ts:2');
    await expect(region.locator('[data-field="role"][data-coverage="missing"]')).toContainText('自身比较');
    await expect(region.locator('[data-field="occurred_at"][data-coverage="unknown"]')).toContainText('仅检查存在性');
    await expect(region.locator('summary')).toHaveCount(3);
    await region.getByText('补测建议 · end', { exact: true }).click();
    await expect(region.getByText('expect(actual.end).toEqual(expected_end)', { exact: true })).toBeVisible();
    await expect(region).toContainText('按规格的开闭边界');
    await expect(region.getByRole('button', { name: '确认加入草案' })).toBeDisabled();
    await expect(region.locator('input:checked')).toHaveCount(0);
    await page.getByRole('button', { name: '编辑 引文核对' }).click();
    await expect(region.locator('[data-field="end"][data-coverage="missing"]')).toBeVisible();
    await region.getByRole('checkbox', { name: '条件 1 · end' }).check();
    await writeReport('skipped');
    await compare();
    const refresh = region.getByRole('button', { name: '刷新覆盖' });
    await refresh.click();
    await expect(region).toContainText('跳过');
    await expect(region.locator('summary')).toHaveCount(0);
    await expect(region.locator('input:checked')).toHaveCount(0);
    await expect(region.locator('[data-coverage="covered"]')).toHaveCount(0);
    await writeReport('passed');
    const failed = JSON.parse((await compare('true', '1')).stdout);
    expect(failed.passed).toBe(false);
    expect(failed.fields.map((item: { status: string }) => item.status)).toEqual(Array(4).fill('unchecked'));
    await refresh.click();
    await expect(region).toContainText('整次测试未通过');
    await expect(region.locator('[data-coverage="covered"]')).toHaveCount(0);
    await compare();
    await refresh.click();
    await expect(region.locator('[data-field="start"][data-coverage="covered"]')).toBeVisible();
    await git('commit', '--allow-empty', '-qm', 'new HEAD');
    await refresh.click();
    await expect(region.locator('[data-coverage="unchecked"]')).toHaveCount(4);
    await expect(region.locator('summary')).toHaveCount(0);
    expect((await get(ref + '/field-coverage')).status).toBe('stale');
    await expect(compare()).rejects.toMatchObject({ stderr: expect.stringContaining('COVERAGE_STALE') });
    expect(await get(ref)).toEqual(original);
    expect((await get(ref + '/executions')).executions).toHaveLength(0);
    expect((await get(ref + '/baselines')).baselines).toHaveLength(0);
  } finally {
    await page.close();
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(repo, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('an older draft form cannot overwrite a refreshed version', async ({ page }) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'specmill-e2e-'));
  const app = await buildApp({ dataDir, port: 43228, ownerToken: 'test-owner', agentToken: 'test-agent', webDir: resolve('dist') });
  try {
    await app.listen({ host: '127.0.0.1', port: 43228 });
    await page.goto('http://127.0.0.1:43228' + '/?classic');
    await page.getByLabel('本次登录口令').fill('test-owner');
    await page.getByRole('button', { name: '登录' }).click();
    await page.getByLabel('项目名称').fill('并发草案');
    await page.getByRole('button', { name: '创建项目' }).click();
    await page.getByRole('button', { name: '打开 并发草案' }).click();
    const create = page.getByRole('form', { name: '新建变更' });
    await create.getByLabel('变更标题').fill('待编辑');
    await create.getByLabel('范围', { exact: true }).fill('旧范围');
    await create.getByRole('button', { name: '创建变更' }).click();
    await page.getByRole('button', { name: '编辑 待编辑' }).click();
    const edit = page.getByRole('form', { name: '编辑变更' });
    await edit.getByLabel('目标', { exact: true }).fill('本页未保存的目标');
    const response = await page.evaluate(async () => {
      const projects = await (await fetch('/api/v1/projects')).json();
      const changes = await (await fetch(`/api/v1/projects/${projects.projects[0].id}/changes`)).json();
      return (await fetch(`/api/v1/changes/${changes.changes[0].id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-SpecMill-Request': '1' }, body: JSON.stringify({ requestId: 'another-view-update', expectedVersion: 1, payload: { title: '待编辑', goal: '', scope: '新范围', nonGoals: '', criteria: [] } }) })).status;
    });
    expect(response).toBe(200);
    await create.getByLabel('变更标题').fill('触发刷新');
    await create.getByRole('button', { name: '创建变更' }).click();
    await expect(page.getByRole('heading', { name: '触发刷新' })).toBeVisible();
    await page.getByRole('region', { name: '全部变更' }).getByRole('button', { name: /待编辑/ }).click();
    await expect(page.getByText(/草案 · 周期 1 · 版本 2/)).toBeVisible();
    await edit.getByRole('button', { name: '保存草案' }).click();
    await expect(page.getByRole('alert')).toContainText('变更已更新');
    await expect(page.locator('form[aria-label="编辑变更"] textarea').first()).toHaveValue('本页未保存的目标');
    const saved = await page.evaluate(async () => {
      const projects = await (await fetch('/api/v1/projects')).json();
      const changes = await (await fetch(`/api/v1/projects/${projects.projects[0].id}/changes`)).json();
      return changes.changes.find((change: { title: string }) => change.title === '待编辑').scope;
    });
    expect(saved).toBe('新范围');
  } finally {
    await page.close();
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
