import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildApp } from '../../src/server/app.js';
import { rm } from './cleanup.js';

test('a change moves through the swimlane without navigation making acceptance decisions', async ({ page }) => {
  const root = await mkdtemp(join(tmpdir(), 'specmill-swimlane-'));
  const repo = join(root, 'repo');
  const port = 43278;
  const origin = 'http://127.0.0.1:' + port;
  const app = await buildApp({ dataDir: join(root, 'data'), port, ownerToken: 'test-owner', agentToken: 'test-agent', webDir: resolve('dist') });
  try {
    const git = (...args: string[]) => execFileSync('git', args, {
      cwd: repo, windowsHide: true, encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL' },
    }).trim();
    execFileSync('git', ['init', '-q', repo], { windowsHide: true });
    const title = '恢复阅读位置';
    const criterion = '重新打开文档时回到上次阅读位置';
    await writeFile(join(repo, 'spec.md'), '# ' + title + '\n' + criterion + '\n');
    git('add', 'spec.md');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Reading position fixture');
    const commit = git('rev-parse', 'HEAD');
    await app.listen({ host: '127.0.0.1', port });
    await page.goto(origin + '/?classic');
    await page.getByLabel('本次登录口令').fill('test-owner');
    await page.getByRole('button', { name: '登录' }).click();
    await page.getByLabel('项目名称').fill('阅读器');
    await page.getByRole('button', { name: '创建项目' }).click();
    await page.getByRole('button', { name: '打开 阅读器' }).click();
    await page.getByLabel('工作目录', { exact: true }).fill(repo);
    await page.getByRole('button', { name: '登记工作区' }).click();
    await expect(page.getByRole('heading', { name: '已登记工作区' })).toBeVisible();
    const draft = page.getByRole('form', { name: '新建变更' });
    await draft.getByLabel('变更标题').fill(title);
    await draft.getByLabel('验收条件（每行一项）').fill(criterion);
    const created = page.waitForResponse(r => r.url().endsWith('/changes') && r.request().method() === 'POST');
    await draft.getByRole('button', { name: '创建变更' }).click();
    const id = (await (await created).json()).resourceId as string;
    const api = origin + '/api/v1/changes/' + id;
    const row = page.getByRole('row', { name: title, exact: true });
    const writes: string[] = [];
    page.on('request', request => {
      if (request.method() !== 'GET' && request.url().startsWith(origin + '/api/v1/')) writes.push(request.url());
    });
    const stages = { spec: '规格基线', work: '开发续做', tests: '测试证据', review: '审阅验收', handoff: '交接快照' };
    const stageButton = (stage: keyof typeof stages) => row.getByRole('button', { name: stages[stage], exact: true });
    async function open(stage: keyof typeof stages) {
      const before = writes.length;
      await stageButton(stage).press('Enter');
      const panel = page.locator('#flow-' + stage + '-' + id);
      await expect(panel).toBeFocused();
      await expect(panel).toBeInViewport();
      expect(writes.slice(before)).toEqual([]);
      return panel;
    }

    await expect(row).toContainText('草案');
    const spec = await open('spec');
    await spec.getByLabel('规格工作区').selectOption({ index: 1 });
    await spec.getByLabel('Markdown 相对路径').fill('spec.md');
    await spec.getByRole('button', { name: '预览规格' }).click();
    await spec.getByLabel('选定的规格摘录').fill(criterion);
    const frozen = page.waitForResponse(r => r.url() === api + '/baselines' && r.request().method() === 'POST');
    await spec.getByRole('button', { name: '确认规格基线' }).click();
    const baselineId = (await (await frozen).json()).resourceId as string;
    await expect(row).toContainText('开发中');
    const work = await open('work');
    await work.getByLabel('会话工作区').selectOption({ index: 1 });
    await work.getByRole('button', { name: '开始手动会话' }).click();
    const release = work.getByRole('button', { name: '结束手动会话' });
    await expect(release).toBeEnabled();
    await expect(stageButton('work')).toContainText('会话进行中');

    // 用当前登录会话登记外部检查。没有声明提交版本，证据只能作参考。
    const baseline = await (await page.request.get(api + '/baselines/' + baselineId)).json();
    const post = async (path: string, data: object) => {
      const response = await page.request.post(api + '/' + path, { headers: { origin, 'x-specmill-request': '1' }, data });
      expect(response.status(), await response.text()).toBe(201);
      return (await response.json()).resourceId as string;
    };
    const executionId = await post('executions', { requestId: 'swimlane-run', workspaceId: baseline.workspaceId, payload: { method: '阅读位置检查', result: 'passed' } });
    await post('evidence', { requestId: 'swimlane-evidence', payload: { executionId, criterion: { kind: 'baseline', baselineId, criterionId: baseline.criteria[0].id }, criterionIndex: 1, result: 'passed' } });
    const refresh = page.getByRole('button', { name: '刷新进度', exact: true });
    await refresh.click();
    await expect(stageButton('tests')).toContainText('1 次执行');
    await expect(stageButton('tests')).toContainText('1 条证据');
    await release.click();
    await expect(work).toContainText('当前没有活跃写会话');
    await expect(stageButton('work')).not.toContainText('会话进行中');
    const tests = await open('tests');
    await expect(tests.locator('summary').filter({ hasText: '执行记录（1）' })).toBeVisible();
    await tests.locator('summary').filter({ hasText: /^证据（1）$/ }).click();
    await expect(tests.getByText(/仅作参考，不具备正式通过资格/)).toBeVisible();

    const proposal = await open('review');
    await proposal.getByLabel('理由与缺口说明').fill('已登记参考证据，仍需核对目标版本');
    // A failed refresh must retain the draft and must not submit with stale target information.
    await page.route(api + '/acceptance-targets', route => route.abort('internetdisconnected'), { times: 1 });
    await refresh.click();
    await expect(tests.getByRole('alert')).toContainText('读取证据与验收数据失败');
    const submit = proposal.getByRole('button', { name: '提交验收建议' });
    await expect(submit).toBeDisabled();
    await tests.getByRole('button', { name: '重试读取证据与验收' }).click();
    await expect(proposal.getByLabel('理由与缺口说明')).toHaveValue('已登记参考证据，仍需核对目标版本');
    await submit.click();
    await expect(row).toContainText('审阅中');
    const review = await open('review');
    await expect(review.getByRole('region', { name: '验收下一步' })).toContainText('先确认实现目标');
    await expect(review.getByRole('button', { name: '生成确认预览' })).toHaveCount(0);

    // 仅新增候选不会改变版本或证据数。手动刷新仍应更新已打开的候选列表。
    await review.getByRole('button', { name: '查看目标候选' }).click();
    const targets = page.locator('#targets-' + id);
    await expect(targets.getByText(/尚无实现目标候选/)).toBeVisible();
    const before = (await (await page.request.get(api + '/review')).json()).snapshot;
    const targetId = await post('acceptance-targets', { requestId: 'swimlane-target', payload: { workspaceId: baseline.workspaceId, commit } });
    await refresh.click();
    const candidate = targets.getByRole('listitem').filter({ hasText: targetId });
    await expect(candidate).toContainText(commit);
    await expect(candidate.getByRole('button', { name: '确认此实现目标' })).toBeVisible();
    await expect(candidate).toContainText('候选，待用户确认');

    const handoff = await open('handoff');
    await expect(handoff).toContainText('尚无交接快照');
    // 快照已写入，第一次重读列表断网。用户只需重读，不应再次生成。
    await page.route(api + '/handoffs', route => route.request().method() === 'GET'
      ? route.abort('internetdisconnected') : route.continue());
    // A subsequent write can overtake the manual list request. The new read must still
    // refresh same-version candidates without a second click.
    const nextId = await post('acceptance-targets', { requestId: 'swimlane-next', payload: { workspaceId: baseline.workspaceId, commit } });
    let releaseList = () => {};
    const heldList = new Promise<void>(resolve => { releaseList = resolve; });
    let captured = () => {};
    const capturedList = new Promise<void>(resolve => { captured = resolve; });
    await page.route('**/api/v1/projects/*/changes', async route => {
      const first = await route.fetch();
      captured();
      await heldList;
      await route.fulfill({ response: first });
    }, { times: 1 });
    await refresh.click();
    try {
      await capturedList;
      await handoff.getByRole('button', { name: '生成固定交接' }).click();
      await expect(stageButton('handoff')).toContainText('1 份快照');
      await expect(targets.getByRole('listitem').filter({ hasText: nextId })).toContainText(commit);
    } finally { releaseList(); }
    await expect(handoff.getByRole('status')).toContainText('快照已保存');
    await expect(handoff.getByRole('alert')).toContainText('读取交接快照失败');
    await page.unroute(api + '/handoffs');
    await refresh.click();
    await handoff.getByRole('button', { name: '读取固定交接' }).click();
    await expect(handoff.getByLabel('固定交接材料')).toContainText(title);
    await expect(handoff.getByRole('alert')).toHaveCount(0);
    expect(writes.filter(url => url === api + '/handoffs')).toHaveLength(1);
    await page.getByRole('navigation', { name: '项目内容' }).getByRole('link', { name: '导出恢复包' }).click();
    await expect(page.locator('#project-export').getByRole('button', { name: '导出恢复包' })).toBeInViewport();
    const result = await (await page.request.get(api + '/review')).json();
    expect(result).toMatchObject({
      accepted: false, context: { phase: 'Reviewing', target: null }, criteria: [{ decision: null }],
      snapshot: { version: before.version, evidenceCount: before.evidenceCount },
    });
  } finally {
    await page.close();
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
