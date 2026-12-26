import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildApp } from '../../src/server/app.js';
import { rm } from './cleanup.js';

test('[review.retest-ui] only a later check can resolve the selected failure', async ({ page }, testInfo) => {
  const root = await mkdtemp(join(tmpdir(), 'specmill-retest-'));
  const port = 43280;
  const origin = 'http://127.0.0.1:' + port;
  const app = await buildApp({ dataDir: join(root, 'data'), port, ownerToken: 'test-owner', agentToken: 'test-agent', webDir: resolve('dist') });
  try {
    const repo = join(root, 'repo');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, windowsHide: true, encoding: 'utf8', env: {
      ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
    } }).trim();
    git('init', '-q', repo);
    const spec = '# 查询\n按时间降序返回。\n说明分页方式。\n';
    await writeFile(join(repo, 'spec.md'), spec);
    git('-C', repo, 'add', 'spec.md');
    git('-C', repo, 'commit', '-qm', 'spec');
    const commit = git('-C', repo, 'rev-parse', 'HEAD');
    await app.listen({ host: '127.0.0.1', port });
    const session = await page.request.post(origin + '/api/v1/session', { headers: { origin }, data: { token: 'test-owner' } });
    expect(session.ok()).toBe(true);
    const write = async (path: string, input: object, method = 'POST') => {
      const res = await page.request.fetch(origin + '/api/v1' + path, { method, headers: { origin, 'x-specmill-request': '1' },
        data: { requestId: randomUUID(), ...input } });
      expect(res.ok(), await res.text()).toBe(true);
      return await res.json() as { resourceId: string; recordVersion: number };
    };
    const project = '/projects/' + (await write('/projects', { name: '补测样例' })).resourceId;
    const workspaceId = (await write(project + '/workspaces', { expectedVersion: null, payload: { path: repo, workspaceId: null } })).resourceId;
    const draft = { title: '查询结果', goal: '核对排序', scope: '', nonGoals: '', criteria: ['[test:sort] 按时间降序返回', '[test:page] [assert:count] 说明分页方式'] };
    const change = '/changes/' + (await write(project + '/changes', { expectedVersion: null, payload: draft })).resourceId;
    const baseline = await write(change + '/baselines', { expectedVersion: 1, payload: {
      path: 'spec.md', workspaceId, expectedBindingVersion: 1, selection: spec, criterionLinks: [null, null],
      previousSourceItemId: null, expectedSha256: createHash('sha256').update(spec).digest('hex'),
    } });
    const report = async (result: 'passed' | 'failed') => {
      const run = await write(change + '/executions', { workspaceId, payload: { method: 'vitest', result, claimedCommit: commit, claimedClean: true,
        exitStatus: result === 'passed' ? '0' : '1', report: { framework: 'vitest', sha256: createHash('sha256').update(randomUUID()).digest('hex'),
          baselineId: baseline.resourceId, tests: [{ key: 'sort', file: 'sort.test.ts', result }] } } });
      const evidence = (await (await page.request.get(origin + '/api/v1' + change + '/evidence')).json()).evidence;
      return evidence.find((item: { executionId: string }) => item.executionId === run.resourceId).id as string;
    };
    const early = await report('passed');
    const first = await report('failed');
    const retest = await report('passed');
    const second = await report('failed');
    const pagination = async (status: 'direct' | 'missing', line: number) => {
      const run = await write(change + '/executions', { workspaceId, payload: { method: 'vitest', result: 'passed', claimedCommit: commit, claimedClean: true,
        exitStatus: '0', report: { framework: 'vitest', sha256: createHash('sha256').update(randomUUID()).digest('hex'),
          baselineId: baseline.resourceId, tests: [{ key: 'page', file: 'page.test.ts', result: 'passed',
            assertions: { file: 'page.test.ts', sha256: 'c'.repeat(64), checks: [{ field: 'count', status, line }] } }] } } });
      const data = await (await page.request.get(origin + '/api/v1' + change + '/evidence')).json();
      return data.evidence.find((item: { executionId: string }) => item.executionId === run.resourceId).id as string;
    };
    const direct = await pagination('direct', 17);
    const missing = await pagination('missing', 8);
    await write(change + '/acceptance-proposals', { expectedVersion: baseline.recordVersion, payload: { reason: '核对排序' } });
    const target = await write(change + '/acceptance-targets', { payload: { commit, workspaceId } });
    await write(change + '/acceptance-targets/' + target.resourceId + '/confirm', {});
    await page.goto(origin + '/?classic');
    await page.getByLabel('本次登录口令').fill('test-owner');
    await page.getByRole('button', { name: '登录' }).click();
    await page.getByRole('button', { name: '打开 补测样例' }).click();
    const detail = page.getByRole('list', { name: '验收条件明细' }).locator(':scope > li').last();
    await expect(detail).toContainText('count · 未发现直接断言');
    await detail.getByLabel('选择证据').selectOption(direct);
    await expect(detail).toContainText('count · 已发现直接断言');
    await expect(detail).toContainText('page.test.ts:17');
    await page.getByRole('button', { name: '生成确认预览' }).click();
    const preview = page.getByRole('region', { name: '验收确认预览' });
    await expect(preview).toContainText('page.test.ts:17');
    await expect(preview).not.toContainText('page.test.ts:8');
    await detail.getByLabel('选择证据').selectOption(missing);
    await expect(preview).toHaveCount(0);
    await expect(detail).toContainText('page.test.ts:8');
    await detail.getByLabel('选择证据').selectOption(direct);
    await page.getByRole('button', { name: '生成确认预览' }).click();
    await preview.getByRole('button', { name: '仅确认所选条件' }).click();
    await expect(page.getByRole('button', { name: '仅看缺口（1）' })).toBeVisible();
    await page.getByRole('button', { name: '全部条件（2）' }).click();
    await expect(detail).toContainText('决定引用的证据 ' + direct.slice(0, 8));
    await expect(detail).toContainText('page.test.ts:17');
    await expect(detail).not.toContainText('page.test.ts:8');
    await page.getByRole('button', { name: '处置失败' }).click();
    const failure = page.getByLabel('选择失败');
    const support = page.getByRole('combobox', { name: '补测证据', exact: true });
    await failure.selectOption(first);
    await expect(support.locator('option[value="' + early + '"]')).toHaveCount(0);
    await support.selectOption(retest);
    await page.getByLabel('理由或依据').fill('已核对第一次失败后的结果');
    await expect(page.getByRole('button', { name: '预览处置' })).toBeEnabled();
    await failure.selectOption(second);
    await expect(support).toHaveValue('');
    await expect(support.locator('option[value="' + retest + '"]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '预览处置' })).toBeDisabled();
    await expect(page.getByText(/尚无可用于这次失败的补测证据/)).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('retest.png'), fullPage: true });
    await page.getByRole('button', { name: '继续实现（回到开发阶段）' }).click();
    await page.getByRole('button', { name: '编辑 查询结果' }).click();
    const edit = page.getByRole('form', { name: '编辑变更' });
    await edit.getByLabel('验收条件（每行一项）').fill('说明翻页和页码\n[test:sort] 按时间降序返回');
    await edit.getByRole('button', { name: '保存草案' }).click();
    await expect(edit).toHaveCount(0);
    await page.getByRole('button', { name: '规格 查询结果' }).click();
    await page.getByLabel('规格工作区').selectOption({ index: 1 });
    await page.getByLabel('Markdown 相对路径').fill('spec.md');
    await page.getByRole('button', { name: '预览规格' }).click();
    const links = page.getByRole('combobox', { name: /关联历史条件/ });
    await expect(links).toHaveCount(2);
    await expect(links.first()).toHaveValue('');
    await expect(links.last()).not.toHaveValue('');
    const comparison = page.getByRole('region', { name: '基线变更影响' });
    await expect(comparison).toContainText('2 条通过记录');
    await expect(comparison).toContainText('2 条未处置失败');
    await links.first().selectOption({ index: 1 });
    const freeze = page.getByRole('button', { name: '确认规格基线' });
    await expect(freeze).toBeDisabled();
    await links.first().selectOption({ index: 2 });
    await expect(freeze).toBeEnabled();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(comparison).toContainText('修改');
    expect(await comparison.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await comparison.screenshot({ path: testInfo.outputPath('impact-mobile.png') });
    await report('failed');
    await freeze.click();
    await expect(page.getByText(/证据已变化，请重新预览/)).toBeVisible();
    await page.getByRole('button', { name: '预览规格' }).click();
    await expect(comparison).toContainText('3 条未处置失败');
    await links.first().selectOption({ index: 2 });
    await freeze.click();
    await expect(freeze).toHaveCount(0);
    const review = await page.request.get(origin + '/api/v1' + change + '/review');
    expect((await review.json()).criteria[1].blockingFailures).toHaveLength(3);
    const handoff = await write(change + '/handoffs', {});
    const rendered = await page.request.get(origin + '/api/v1/handoffs/' + handoff.resourceId + '/render');
    expect((await rendered.json()).markdown).toContain('条件 2（原条件 1） · ' + first);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
