import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildApp } from '../../src/server/app.js';
import { rm } from './cleanup.js';

async function prepareBoard(app: Awaited<ReturnType<typeof buildApp>>, root: string, host: string,
  page: Page, capture: (name: string) => Promise<void>) {
  const origin = 'http://' + host;
  const login = await app.inject({ method: 'POST', url: '/api/v1/session', headers: { host, origin }, payload: { token: 'test-owner' } });
  const headers = { host, origin, cookie: login.headers['set-cookie'] as string, 'x-specmill-request': '1' };
  const create = async (url: string, payload: object) => {
    const response = await app.inject({ method: 'POST', url, headers, payload });
    expect(response.statusCode, response.body).toBe(201);
    return response.json().resourceId as string;
  };
  const projects = '/api/v1/projects';
  const sample = await create(projects, { name: 'Field Journal', requestId: 'field' });
  await create(projects, { name: '栖木日历', requestId: 'calendar' });
  const atlas = await create(projects, { name: 'Atlas Notes', requestId: 'atlas' });
  const project = projects + '/' + atlas;
  const examples = [
    ['引文定位与字段校验', 'Reviewing', 13, 4, 3, 2, 1],
    ['工作区切换时保留输入', 'Working', 8, 3, 1, 1, 0],
    ['恢复包完整性提示', 'Working', 6, 2, 0, 0, 1],
    ['增加历史快照对比', 'Draft', 1, 2, 0, 0, 0],
    ['验收明细支持筛选', 'Accepted', 12, 4, 3, 4, 2],
    ['导出 Markdown 交接记录', 'Accepted', 9, 3, 2, 3, 1],
  ] as const;
  const changes = await Promise.all(examples.map(async ([title, phase, version, criterionCount, executionCount, evidenceCount, handoffCount], i) => {
    const criteria = ['核对正常流程', '保留未保存内容', '覆盖失败路径', '核对历史记录'].slice(0, criterionCount);
    const payload = { title, goal: '', scope: '', nonGoals: '', criteria };
    const id = await create(project + '/changes', { requestId: 'change-' + i, expectedVersion: null, payload });
    const flow = { draftAhead: i === 1, acceptedWaivers: i === 4 ? 2 : 0, writerActive: i === 1, hasCheckpoint: phase !== 'Draft', executionCount, evidenceCount, handoffCount, criterionCount };
    return { ...payload, id, phase, version, flow, cycle: i ? 1 : 2, baselineId: null as string | null };
  }));
  await page.goto(origin + '/?classic');
  await expect(page.getByLabel('本次登录口令')).toBeVisible();
  await capture('login');
  await page.getByLabel('本次登录口令').fill('test-owner');
  await page.getByRole('button', { name: '登录' }).click();
  const open = page.getByRole('button', { name: '打开 Atlas Notes' });
  await expect(open).toBeVisible();
  await capture('directory');

  // Use real fixture IDs for observation and change detail requests. Only the two list views are synthetic.
  const workspaces = await Promise.all([atlas, sample].map(async (id, i) => {
    const path = join(root, 'repo-' + i);
    execFileSync('git', ['init', '-q', path], { windowsHide: true });
    const workspace = await create(projects + '/' + id + '/workspaces', { requestId: 'ws-' + i, expectedVersion: null, payload: { workspaceId: null, path } });
    return { id: workspace, path: i ? 'D:\\dev\\atlas-web' : 'D:\\dev\\atlas', version: 2 - i };
  }));
  const selection = '# Atlas Notes';
  await writeFile(join(root, 'repo-0', 'spec.md'), selection);
  const expectedSha256 = createHash('sha256').update(selection).digest('hex');
  for (const change of changes) {
    if (change.phase === 'Draft') continue;
    change.baselineId = await create('/api/v1/changes/' + change.id + '/baselines', {
      requestId: 'freeze-' + change.id, expectedVersion: 1, payload: { workspaceId: workspaces[0].id, expectedBindingVersion: 1,
        path: 'spec.md', expectedSha256, selection, criterionLinks: change.criteria.map(() => null), previousSourceItemId: null },
    });
  }
  const title = '已停止的试验 ' + 'longIdentifier'.repeat(12);
  const id = await create(project + '/changes', { requestId: 'retired', expectedVersion: null,
    payload: { title, goal: '', scope: '', nonGoals: '', criteria: changes[3].criteria } });
  const extra = { ...changes[3], id, title, phase: 'Canceled' };
  return { project, open, changes, workspaces, extra };
}

test('workflow swimlanes filter changes and preserve drafts through keyboard and mobile navigation', async ({ page }, testInfo) => {
  const root = await mkdtemp(join(tmpdir(), 'specmill-board-'));
  const port = 43277;
  const host = '127.0.0.1:' + port;
  const origin = 'http://' + host;
  const app = await buildApp({ dataDir: join(root, 'data'), port, ownerToken: 'test-owner', agentToken: 'test-agent', webDir: resolve('dist') });
  const desktop = { width: 1440, height: 900 };
  const mobile = { width: 390, height: 844 };
  const fits = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  const capture = async (name: string) => {
    for (const [size, viewport] of Object.entries({ desktop, mobile })) {
      await page.setViewportSize(viewport);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.mouse.move(0, 0);
      await fits();
      await page.screenshot({ path: testInfo.outputPath(name + '-' + size + '.png'), animations: 'disabled' });
    }
    await page.setViewportSize(desktop);
  };
  try {
    await app.listen({ host: '127.0.0.1', port });
    const { project, open, changes, workspaces, extra } = await prepareBoard(app, root, host, page, capture);
    let extended = false;
    await page.route(origin + project + '/changes', route => route.request().method() === 'GET'
      ? route.fulfill({ json: { changes: extended ? [...changes, extra] : changes } }) : route.continue());
    await page.route(origin + project + '/workspaces', route => route.request().method() === 'GET'
      ? route.fulfill({ json: { workspaces: workspaces.map(item => ({ ...item, needsBinding: extended })) } }) : route.continue());
    const details = new Set<string>();
    const projectReads: string[] = [];
    page.on('request', request => {
      if (request.url().startsWith(origin + project + '/')) projectReads.push(request.url().slice((origin + project).length));
      const match = /\/api\/v1\/changes\/([^/]+)/.exec(request.url());
      if (match) details.add(match[1]);
    });
    await open.press('Enter');
    const board = page.getByRole('region', { name: '全部变更' });
    const table = board.getByRole('table', { name: '开发流程泳道' });
    const row = (i: number) => table.getByRole('row', { name: changes[i].title, exact: true });
    const card = (i: number) => row(i).getByRole('button', { name: changes[i].title, exact: true });
    const step = (i: number, name: string) => row(i).getByRole('button', { name, exact: true });
    const filters = board.getByRole('group', { name: '按状态筛选' });
    const detail = (i: number) => page.locator('#change-' + changes[i].id);
    for (const pattern of [/全部\s*6/, /草案\s*1/, /开发中\s*2/, /审阅中\s*1/, /已验收\s*2/]) {
      await expect(filters.getByRole('button', { name: pattern })).toBeVisible();
    }
    for (const i of changes.keys()) await expect(card(i)).toBeVisible();
    for (const name of ['规格基线', '开发续做', '测试证据', '审阅验收', '交接快照']) await expect(step(0, name)).toBeVisible();
    await expect(page.getByRole('region', { name: '工作区概览' })).toContainText('D:\\dev\\atlas-web');
    await expect(step(1, '规格基线')).toContainText('草案已更新');
    await expect(row(4)).toContainText('已验收，含 2 项豁免');
    await capture('board');
    expect.soft(projectReads.filter(url => url === '/workspaces')).toHaveLength(1);
    expect.soft(projectReads.filter(url => url === '/capacity')).toHaveLength(1);
    await filters.getByRole('button', { name: /开发中/ }).press('Enter');
    await expect(card(1)).toBeVisible();
    await expect(card(2)).toBeVisible();
    await expect(card(3)).toBeHidden();
    await filters.getByRole('button', { name: /全部/ }).click();
    for (const i of changes.keys()) await expect(card(i)).toBeVisible();
    expect(details.size).toBe(0);
    await page.getByRole('link', { name: '管理工作区' }).press('Enter');
    await expect(page.getByLabel('工作目录', { exact: true })).toBeInViewport();
    await card(3).press('Enter');
    await expect(detail(3)).toBeFocused();
    await expect(detail(3)).toBeInViewport();
    await detail(3).getByRole('button', { name: '编辑 ' + changes[3].title }).click();
    const goal = detail(3).getByRole('textbox', { name: '目标', exact: true });
    await goal.fill('保留尚未保存的历史对比草案');
    await detail(3).getByRole('button', { name: '返回看板' }).click();
    await expect(card(3)).toBeFocused();
    await card(1).press('Space');
    await expect(detail(1)).toBeFocused();
    await expect(detail(1)).toContainText('保存点和验收仍采用已冻结的规格');
    await expect(detail(3)).toBeHidden();
    await card(3).click();
    await expect(goal).toHaveValue('保留尚未保存的历史对比草案');
    await page.setViewportSize(mobile);
    await step(2, '测试证据').click();
    await expect(detail(2).getByRole('heading', { name: '证据与验收' })).toBeInViewport();
    await expect(detail(2).getByRole('heading', { name: changes[2].title })).toBeInViewport({ ratio: 1 });
    await expect(detail(2).getByRole('button', { name: '返回看板' })).toBeInViewport({ ratio: 1 });
    const bottom = await detail(2).getByRole('navigation', { name: '变更流程' }).evaluate(el => el.getBoundingClientRect().bottom);
    expect(await detail(2).getByRole('heading', { name: '证据与验收' }).evaluate(el => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(bottom);
    await fits();
    // Previously opened cards keep their forms, but a refresh reads only the visible detail.
    await page.waitForLoadState('networkidle');
    details.clear();
    const workspace = page.locator('#workspace-' + workspaces[0].id);
    const rebind = workspace.getByRole('button', { name: '更换绑定' });
    const folder = workspace.getByLabel('更换工作目录');
    await folder.fill('D:\\dev\\next');
    workspaces[0].version++;
    const refill = (i: number) => page.waitForResponse(origin + '/api/v1/changes/' + changes[i].id + '/acceptance-proposals');
    await Promise.all([refill(2), board.getByRole('button', { name: '刷新进度' }).click()]);
    await page.waitForLoadState('networkidle');
    expect([...details]).toEqual([changes[2].id]);
    await expect(folder).toHaveValue('D:\\dev\\next');
    await expect(rebind).toBeDisabled();
    await workspace.getByRole('button', { name: '保留输入并重新核对' }).click();
    await expect(rebind).toBeEnabled();
    details.clear();
    await Promise.all([refill(3), card(3).click()]);
    await expect(goal).toHaveValue('保留尚未保存的历史对比草案');
    expect([...details]).toEqual([changes[3].id]);
    extended = true;
    await page.getByRole('button', { name: '返回项目列表' }).click();
    await open.click();
    await expect(filters.getByRole('button', { name: /已取消\s*1/ })).toBeVisible();
    await expect(page.getByRole('region', { name: '工作区概览' })).toContainText('需要重新绑定');
    await expect(page.getByRole('button', { name: '观察工作区' })).toHaveCount(0);
    const retired = board.getByRole('button', { name: extra.title, exact: true });
    await expect(retired).toBeHidden();
    await board.locator('summary').filter({ hasText: '已取消（1）' }).click();
    await expect(retired).toBeVisible();
    await fits();
    await retired.press('Enter');
    const retiredDetail = page.locator('#change-' + extra.id);
    await expect(retiredDetail).toBeFocused();
    await fits();
    // 已取消的变更在别处重开再取消后，旧的继续采用确认必须失效。
    const refresh = board.getByRole('button', { name: '刷新进度' });
    const approval = retiredDetail.getByLabel('确认继续采用已有规格基线');
    extra.baselineId = changes[0].baselineId;
    extra.version++;
    await refresh.click();
    await approval.check();
    const reopen = retiredDetail.getByRole('button', { name: '重新打开 ' + extra.title, exact: true });
    await expect(reopen).toBeEnabled();
    extra.version += 2;
    await refresh.click();
    await expect(approval).not.toBeChecked();
    await expect(reopen).toBeDisabled();
  } finally {
    await page.close();
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
