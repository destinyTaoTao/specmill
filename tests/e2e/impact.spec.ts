import { expect, test } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildApp } from '../../src/server/app.js';
import { rm } from './cleanup.js';

test('[impact.preview] impact is read on demand and never keeps stale or failed results on screen', async ({ page }, testInfo) => {
  const root = await mkdtemp(join(tmpdir(), 'specmill-web-impact-'));
  const port = 43276;
  const host = '127.0.0.1:' + port;
  const origin = 'http://' + host;
  const app = await buildApp({ dataDir: join(root, 'data'), port, ownerToken: 'test-owner', agentToken: 'test-agent', webDir: resolve('dist') });
  try {
    const repo = join(root, 'repo');
    expect(spawnSync('git', ['init', '-q', repo], { windowsHide: true }).status).toBe(0);
    await app.listen({ host: '127.0.0.1', port });
    const login = await app.inject({ method: 'POST', url: '/api/v1/session', headers: { host, origin }, payload: { token: 'test-owner' } });
    const headers = { host, origin, cookie: login.headers['set-cookie'] as string, 'x-specmill-request': '1' };
    const create = async (url: string, payload: object) => {
      const response = await app.inject({ method: 'POST', url, headers, payload });
      expect(response.statusCode, response.body).toBeLessThan(300);
      return response.json().resourceId as string;
    };
    const project = '/api/v1/projects/' + await create('/api/v1/projects', { requestId: 'project', name: '影响核对' });
    const workspaceId = await create(project + '/workspaces', { requestId: 'workspace', expectedVersion: null, payload: { workspaceId: null, path: repo } });
    const changeId = await create(project + '/changes', { requestId: 'change', expectedVersion: null, payload: {
      title: '引文', goal: '', scope: '', nonGoals: '', criteria: ['[test:quote] 核对引文位置', '手工复核显示'],
    } });
    const impact = {
      changeId, version: 1, workspaceId, bindingVersion: 1, baselineId: null,
      base: 'a'.repeat(40), commit: 'b'.repeat(40),
      files: [
        { status: 'R', path: 'src/quote.py', previousPath: 'src/old.py', keys: ['quote'], spec: false },
        { status: 'M', path: 'spec.md', keys: [], spec: true },
        { status: 'D', path: 'src/other.py', keys: [], spec: false },
      ],
    };
    const summary = {
      affected: [
        { index: 1, text: '[test:quote] 核对引文位置', keys: ['quote'], paths: ['src/quote.py', 'spec.md'] },
        { index: 2, text: '手工复核显示', keys: [], paths: ['spec.md'] },
      ],
      rerunKeys: ['quote'], unmapped: ['src/other.py'],
    };
    const sample = { key: 'quote', test: 'tests.test_quote.Quote.test_result', target: 'quote:Reader.render', hits: 1 };
    const mutations = [
      { ...sample, field: 'start', path: ['start'], status: 'killed', reason: 'assertion_failed' },
      { ...sample, field: 'role', path: [], status: 'inconclusive', reason: 'not_hit', hits: 0 },
      { ...sample, field: 'end', path: ['end'], status: 'survived', reason: 'passed' },
    ];
    const ready = { status: 'ready', impact: { ...impact, mutations }, summary };
    let next: object = ready;
    let calls = 0;
    let status = 200;
    await page.route('**/changes/*/impact', async route => {
      calls++;
      await route.fulfill({ status, json: next });
    });
    await page.goto(origin + '/?classic');
    await page.getByLabel('本次登录口令').fill('test-owner');
    await page.getByRole('button', { name: '登录' }).click();
    await page.getByRole('button', { name: '打开 影响核对' }).click();
    const writes: string[] = [];
    page.on('request', request => { if (request.method() !== 'GET') writes.push(request.method()); });
    const toggle = page.getByText('影响范围', { exact: true });
    await expect(toggle).toBeVisible();
    const refreshBoard = page.getByRole('button', { name: '刷新进度', exact: true });
    await refreshBoard.click();
    await expect(refreshBoard).toBeEnabled();
    expect(calls).toBe(0);
    await toggle.click();
    const panel = page.getByRole('region', { name: '影响分析' });
    const refresh = panel.getByRole('button', { name: '刷新影响范围' });
    await expect(panel).toContainText('核对引文位置');
    await expect(panel).toContainText('手工复核显示');
    await expect(panel).toContainText('建议重跑');
    await expect(panel).toContainText('1 项改值后测试仍通过');
    await expect(panel.getByText(sample.test, { exact: true }).first()).not.toBeVisible();
    await expect(panel).toContainText('src/other.py');
    await expect(panel).toContainText('规格文件有变化');
    await expect(panel).toContainText('src/old.py');
    await expect(panel).toContainText(impact.base.slice(0, 12));
    await expect(panel).toContainText(impact.commit.slice(0, 12));
    const results = panel.getByRole('list', { name: '变异结果' }).getByRole('listitem');
    await expect(results).toHaveCount(3);
    await expect(results.first()).toContainText('存活');
    await expect(results.first()).toContainText('end');
    await expect(results.first()).toContainText('预期值');
    await results.first().locator('summary').click();
    await expect(results.first().getByText(sample.test, { exact: true })).toBeVisible();
    await expect(results.filter({ hasText: '无法判断' })).toContainText('role');
    await expect(results.filter({ hasText: '无法判断' })).toContainText('路径 根');
    await expect(results.filter({ hasText: '已检出' })).toContainText('start');
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await panel.screenshot({ path: testInfo.outputPath('impact-mobile.png') });
    const key = 'quote';
    const suggested = { key, path: 'src/reader.py', testPath: 'tests/test_quote.py', line: 17, symbol: 'Reader.render', reason: 'call' };
    const plan = [{ key, test: sample.test, target: 'reader:Reader.render', path: ['quotes', '*'], fields: ['end'] }];
    const combined = { status: 'ready', impact: { ...ready.impact,
      files: [...impact.files, { status: 'M', path: suggested.path, keys: [], spec: false }],
      suggestions: [{ ...suggested, functionImpact: { status: 'hit', side: 'base', start: 27, end: 38, changed: 31 } }],
      mutationPlan: { plan, skipped: [{ key, field: 'role', reason: '存在多个返回路径' }] },
    }, summary: { ...summary, unmapped: [...summary.unmapped, suggested.path], suggested: [summary.affected[0]],
      fields: [{ index: 1, key, field: 'end', declared: false, status: 'missing', file: 'test_quote.py', line: 17,
        reason: '未找到直接断言', suggestion: { expectedSource: '核对终点', example: 'self.assertEqual(actual["end"], expected_end)' } },
      { index: 1, key, field: 'role', declared: true, status: 'unknown', reason: '只检查真值' }] } };
    next = combined;
    await refresh.click();
    const checkbox = panel.getByRole('checkbox', { name: /src\/reader\.py/ });
    await expect(checkbox).not.toBeChecked();
    const mapping = panel.getByRole('button', { name: /下载所选关联/ });
    await expect(mapping).toBeDisabled();
    await expect(panel).toContainText('tests/test_quote.py:17');
    await expect(panel.getByText(/改动命中该函数.*起始版本第 27–38 行.*第 31 行有改动/)).toBeVisible();
    await expect(panel).toContainText('1 项需补测');
    await expect(panel).toContainText('1 项变异漏检');
    await checkbox.check();
    status = 503;
    await mapping.click();
    await expect(panel.getByRole('alert')).toContainText('复核失败');
    await expect(results).toHaveCount(0);
    status = 200;
    await refreshBoard.click();
    await expect(checkbox).toBeChecked();
    await toggle.click();
    await toggle.click();
    await expect(checkbox).toBeChecked();
    const download = async (button: typeof mapping) => {
      const [file] = await Promise.all([page.waitForEvent('download'), button.click()]);
      return JSON.parse(await readFile(await file.path(), 'utf8'));
    };
    expect(await download(mapping)).toEqual([{ key, paths: [suggested.path] }]);
    await panel.getByText('字段断言 · 2 项').click();
    await panel.getByText('补测建议 · end').click();
    await expect(panel.getByText(/self\.assertEqual/)).toBeVisible();
    await panel.getByText(/建议变异计划 ·/).click();
    await expect(panel.getByText(/存在多个返回路径/)).toBeVisible();
    await expect(panel.getByText('quotes.*', { exact: true })).toBeVisible();
    const planButton = panel.getByRole('button', { name: '下载变异计划' });
    expect(await download(planButton)).toEqual({ format: 'specmill-mutation-plan-v1', commit: impact.commit, plan });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await panel.screenshot({ path: testInfo.outputPath('combined-mobile.png') });
    await page.setViewportSize({ width: 1200, height: 900 });
    await panel.screenshot({ path: testInfo.outputPath('combined.png') });
    next = { ...combined, impact: { ...combined.impact, suggestions: [suggested] } };
    await refresh.click();
    await expect(panel.getByText('无法定位函数改动，按文件核对')).toBeVisible();
    next = { ...combined, impact: { ...combined.impact, suggestions: [{ ...suggested, functionImpact: { status: 'miss', start: 30, end: 37 } }] } };
    await refresh.click();
    await expect(panel.getByText(/改动未命中该函数.*目标版本第 30–37 行/)).toBeVisible();
    await expect(checkbox).not.toBeChecked();
    await checkbox.check();
    await panel.getByText(/建议变异计划 ·/).click();
    await expect(planButton).toBeEnabled();
    // A different publication for this same commit must not export the previous selection.
    const extra: string[] = [];
    page.on('download', file => extra.push(file.suggestedFilename()));
    let reportPending = () => {};
    let releaseResponse = () => {};
    const pending = new Promise<void>(resolve => { reportPending = resolve; });
    const response = new Promise<void>(resolve => { releaseResponse = resolve; });
    await page.route('**/changes/*/impact', async route => {
      const json = next;
      reportPending();
      await response;
      await route.fulfill({ json });
    }, { times: 1 });
    const canceled = page.waitForEvent('requestfailed', request => request.url().endsWith('/impact'));
    await mapping.click();
    await pending;
    try {
      await expect(mapping).toBeDisabled();
      await expect(checkbox).toBeDisabled();
      await expect(planButton).toBeDisabled();
      next = combined;
      await refresh.click();
      await expect(panel.getByText(/改动命中该函数.*起始版本第 27–38 行/)).toBeVisible();
      await expect(checkbox).not.toBeChecked();
    } finally { releaseResponse(); }
    await canceled;
    await checkbox.check();
    next = ready;
    await mapping.click();
    await expect(panel).toContainText('已过期');
    await expect(checkbox).toHaveCount(0);
    expect(extra).toEqual([]);
    next = { status: 'ready', impact, summary };
    await refresh.click();
    await expect(panel).toContainText('未提供变异报告');
    await expect(results).toHaveCount(0);
    for (const change of [{ version: 2 }, { changeId: 'another' }, { bindingVersion: 2 }, { baselineId: 'different' }]) {
      next = { ...ready, impact: { ...ready.impact, ...change } };
      await refresh.click();
      await expect(panel).toContainText('已过期');
      await expect(panel).not.toContainText('src/quote.py');
    }
    next = { status: 'absent' };
    await refresh.click();
    await expect(panel).toContainText('evidence impact --base <完整提交号> --change <变更> --workspace <工作区> --grant-file <授权文件>');
    next = ready;
    await refresh.click();
    await expect(results).toHaveCount(3);
    status = 503;
    await refresh.click();
    await expect(panel.getByRole('alert')).toContainText('读取影响范围失败');
    await expect(results).toHaveCount(0);
    status = 200;
    next = { status: 'stale' };
    await toggle.click();
    await toggle.click();
    await expect(panel).toContainText('已过期');
    expect(writes).toEqual([]);
  } finally {
    await page.close();
    await app.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
