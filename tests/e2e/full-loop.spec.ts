import { test, expect, type Page } from '@playwright/test';
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { rm } from './cleanup.js';

const run = promisify(execFile);
const modules = createRequire(import.meta.url);
const bundle = resolve(process.env.SPECMILL_TEST_PACKAGE_DIR ?? '.');
const live = process.env.SPECMILL_REAL_HANDOFF === '1';

// Only the synthetic exercise is sent to the two CLIs. Never send local paths, grants,
// handoff identifiers, tool output or an arbitrary repository to a model.
async function comparator(repo: string, executor: 'codex' | 'pi', task: string) {
  const bin = executor === 'codex' ? process.env.SPECMILL_REAL_CODEX : process.env.SPECMILL_REAL_PI;
  const model = executor === 'pi' ? process.env.SPECMILL_REAL_PI_MODEL : undefined;
  if (!bin || (executor === 'pi' && !model)) throw new Error('缺少真实执行器入口或 Pi 模型。');
  const entry = pathToFileURL(join(bundle, 'dist-server/server/workflow/executor.js')).href;
  const { askAgent } = await import(entry) as typeof import('../../src/server/workflow/executor.js');
  const prompt = task + '\nImplement the numeric JavaScript sort comparator (a,b) => EXPRESSION. ' +
    'Return only the subtraction expression using a and b once each, without Markdown.';
  const answer = await askAgent({ repo, executor, bin, model, prompt }, new AbortController().signal);
  if ('error' in answer) throw new Error(executor + ': ' + answer.error);
  expect(answer.evidence.executor).toBe(executor);
  expect(answer.evidence.usage?.outputTokens).toBeGreaterThan(0);
  if (model) expect(answer.evidence.model).toBe(model);
  // Write only a fixed fixture. Model-provided text must never run as JavaScript.
  const expression = answer.output.replace(/\s/g, '');
  if (expression !== 'a-b' && expression !== 'b-a') throw new Error('执行器没有返回允许的比较表达式。');
  console.log(JSON.stringify({ ...answer.evidence, expression }));
  return expression;
}

async function startWorkbench(page: Page, processes: ChildProcess[], dataDir: string, repo: string) {
  page.setDefaultTimeout(15000);
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const address = probe.address();
  if (!address || typeof address === 'string') throw new Error('缺少临时端口');
  const origin = 'http://127.0.0.1:' + address.port;
  await new Promise<void>(resolveClose => probe.close(() => resolveClose()));
  const child = spawn(process.execPath, [join(bundle, 'dist-server/server/main.js'), '--data-dir', dataDir, '--port', String(address.port)],
    { cwd: repo, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  processes.push(child);
  const token = await new Promise<string>((resolveReady, reject) => {
    const timer = setTimeout(() => reject(new Error('临时服务启动超时')), 30000);
    let output = '';
    child.once('error', reject);
    child.once('exit', () => { clearTimeout(timer); reject(new Error('临时服务提前退出')); });
    child.stdout.setEncoding('utf8').on('data', chunk => {
      output += chunk;
      const match = /本次登录口令：([a-f0-9]{64})/.exec(output);
      if (match) { clearTimeout(timer); resolveReady(match[1]); }
    });
  });
  await page.goto(origin + '/?classic');
  await page.getByLabel('本次登录口令').fill(token);
  await page.getByRole('button', { name: '登录' }).click();
  await expect(page.getByLabel('项目名称')).toBeVisible();

  return async (...args: string[]) => {
    const command = [join(bundle, 'dist-cli/cli/main.js'), ...args.slice(0, 2), '--server', origin, '--data-dir', dataDir, '--json', ...args.slice(2)];
    const { stdout } = await run(process.execPath, command, { cwd: repo, windowsHide: true, timeout: 60000 })
      .catch(error => {
        if (args[0] === 'test' && error.code === 1 && error.stdout) return { stdout: String(error.stdout) };
        throw error;
      });
    return JSON.parse(stdout);
  };
}

test((live ? 'real Codex to Pi: ' : '') + 'compiled workbench keeps a dirty handoff, a retest and two decisions through independent restore', async ({ page, browser }) => {
  test.setTimeout(live ? 420000 : 210000);
  if (live && (!process.env.SPECMILL_REAL_CODEX || !process.env.SPECMILL_REAL_PI || !process.env.SPECMILL_REAL_PI_MODEL)) {
    throw new Error('双工具实测需要 Codex、Pi 和 Pi 模型，不能回退到固定样本。');
  }
  const root = await mkdtemp(join(tmpdir(), 'specmill-full-loop-'));
  const repo = join(root, 'sample repository');
  const processes: ChildProcess[] = [];
  const other = await browser.newPage();
  try {
    const git = (...args: string[]) => execFileSync('git', args, {
      cwd: root, windowsHide: true, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' },
    }).trim();
    git('init', '-q', repo);
    const criteria = '[test:order] 返回降序结果\n[test:empty] 空输入返回空列表';
    await writeFile(join(repo, 'spec.md'), '# 排序\n' + criteria);
    await writeFile(join(repo, '.gitignore'), 'node_modules/\n');
    await writeFile(join(repo, 'order.js'), 'export const order = rows => rows;\n');
    const commit = (message: string) => {
      git('-C', repo, 'add', '.');
      git('-C', repo, 'commit', '-qm', message);
      return git('-C', repo, 'rev-parse', 'HEAD');
    };
    commit('specification');
    const cli = await startWorkbench(page, processes, join(root, 'source'), repo);
    const button = (label: string) => page.getByRole('button', { name: label, exact: true });
    await page.getByLabel('项目名称').fill('恢复闭环');
    await button('创建项目').click();
    await button('打开 恢复闭环').click();
    await page.getByLabel('工作目录', { exact: true }).fill(repo);
    await button('登记工作区').click();
    await expect(page.getByText(/绑定版本 1/)).toBeVisible();
    const form = page.getByRole('form', { name: '新建变更' });
    await form.getByLabel('变更标题').fill('降序排列');
    await form.getByLabel('验收条件（每行一项）').fill(criteria);
    await form.getByRole('button', { name: '创建变更' }).click();
    await button('规格 降序排列').click();
    await page.getByLabel('规格工作区').selectOption({ index: 1 });
    await page.getByLabel('Markdown 相对路径').fill('spec.md');
    await button('预览规格').click();
    await button('确认规格基线').click();
    await expect(page.getByText(/开发中 · 周期 1/)).toBeVisible();

    const project = (await cli('project', 'list')).projects[0].id;
    const workspace = (await cli('workspace', 'list', '--project', project)).workspaces[0].id;
    const change = (await cli('change', 'list', '--project', project)).changes[0].id;
    const ref = ['--change', change];
    const work = ['--workspace', workspace, '--binding-version', '1'];
    const start = async (name: string) => {
      const grant = ['--grant-file', join(root, name + '.grant')];
      const { version } = await cli('change', 'show', ...ref);
      const session = await cli('session', 'start', ...ref, ...work, ...grant, '--tool', name, '--version', String(version), '--request-id', name);
      return { grant, session };
    };
    const first = await start(live ? 'codex' : 'first');
    const initial = live ? await comparator(repo, 'codex', 'Implement the previous requirement: ascending order.') : 'a-b';
    expect(initial).toBe('a-b');
    const implement = (order: 'a-b' | 'b-a') => writeFile(join(repo, 'order.js'),
      'export const order = rows => [...rows].sort((a,b) => ' + order + ');\n');
    await implement(initial);
    const saving = performance.now();
    const observed = await cli('workspace', 'observe', ...work, ...first.grant, '--request-id', 'dirty');
    const file = join(root, 'checkpoint.json');
    await writeFile(file, JSON.stringify({ done: '已经实现升序', failures: '顺序相反', unverified: '空列表', blockers: '无', nextSteps: '改为降序并复测' }));
    const saved = await cli('checkpoint', 'save', ...ref, ...first.grant, '--version', String(first.session.recordVersion),
      '--observation', observed.resourceId, '--file', file, '--request-id', 'checkpoint');
    const snapshot = await cli('handoff', 'create', ...ref, ...first.grant, '--request-id', 'handoff');
    await cli('session', 'release', ...first.grant, '--version', String(saved.recordVersion), '--request-id', 'release');
    const resuming = performance.now();
    const { grant, session } = await start(live ? 'pi' : 'second');
    const handoff = await cli('handoff', 'show', '--snapshot', snapshot.resourceId);
    expect(handoff.markdown).toContain('改为降序并复测');
    expect(handoff.markdown).toMatch(/未提交|dirty/i);
    expect(git('-C', repo, 'status', '--porcelain')).toContain('order.js');
    const excerpt = (handoff.markdown as string).split('\n').filter(line => /^(已完成|已知失败|下一步)：/.test(line));
    expect(excerpt).toEqual(['已完成：已经实现升序', '已知失败：顺序相反', '下一步：改为降序并复测']);
    await writeFile(join(repo, 'order.test.js'), [
      "import { order } from './order';",
      "test('[order] sorts rows', () => expect(order([1,3])).toEqual([3,1]));",
      "test('[empty] supports empty input', () => expect(order([])).toEqual([]));", '',
    ].join('\n'));
    const vitest = join(dirname(modules.resolve('vitest/package.json')), 'vitest.mjs');
    const check = (id: string) => cli('test', 'run', ...ref, ...grant, '--request-id', id, '--', process.execPath, vitest,
      'run', '--globals', '--reporter=json', '--outputFile={report}');
    const flawed = commit('ascending');
    const red = await check('failing');
    expect(red.summary).toMatchObject({ claimedCommit: flawed, blockingFailures: 1, result: 'failed' });
    const fix = live ? await comparator(repo, 'pi', excerpt.join('\n') + '\nCurrent expression: ' + initial) : 'b-a';
    expect(fix).toBe('b-a');
    await implement(fix);
    const head = commit('descending');
    const green = await check('passing');
    expect(green.summary).toMatchObject({ claimedCommit: head, blockingFailures: 1, result: 'passed', counts: { passed: 2 } });
    const attachment = await cli('attachment', 'add', '--project', project, ...grant, '--file', file, '--request-id', 'record');
    const target = await cli('target', 'add', ...ref, ...grant, '--workspace', workspace, '--commit', head, '--request-id', 'target');
    await cli('proposal', 'submit', ...ref, ...grant, '--version', String(session.recordVersion), '--target', target.resourceId,
      '--reason', '核对降序和空输入', '--request-id', 'review');
    if (live) console.log(JSON.stringify({ saveMs: Math.round(resuming - saving),
      resumeToProposalMs: Math.round(performance.now() - resuming), flawed, head }));
    await button('返回项目列表').click();
    await button('打开 恢复闭环').click();
    await expect(button('处置失败')).toBeDisabled();
    await button('查看目标候选').click();
    await button('确认此实现目标').click();
    await button('处置失败').click();
    await expect(button('按当前目标重新选择失败')).toHaveCount(0);
    await page.getByRole('combobox', { name: '补测证据', exact: true }).selectOption({ index: 1 });
    await page.getByLabel('理由或依据').fill('已核对修复后的排序');
    await button('预览处置').click();
    await button('确认处置').click();
    const choices = page.getByLabel('选择证据');
    await expect(choices).toHaveCount(2);
    const exportProject = async (name: string) => {
      const receipt = page.waitForResponse(response => response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/v1/projects/' + project + '/exports');
      await button('导出恢复包').click();
      const { resourceId } = await (await receipt).json();
      const download = page.waitForEvent('download');
      await page.locator('a[href="/api/v1/exports/' + resourceId + '/download"]').click();
      const archive = join(root, name + '.zip');
      await (await download).saveAs(archive);
      return archive;
    };
    const verifier = resolve('scripts/verify-review-restore.mjs');
    const verifyArchive = (archive: string, commit: string, ...flags: string[]) =>
      run(process.execPath, [verifier, archive, change, commit, repo, ...flags],
        { windowsHide: true, timeout: 45000, env: { ...process.env, SPECMILL_TEST_PACKAGE_DIR: bundle } });
    const pending = await exportProject('reviewing');
    await expect(verifyArchive(pending, head)).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('尚未完成最终验收') });
    expect(JSON.parse((await verifyArchive(pending, head, '--preflight')).stdout)).toMatchObject({
      phase: 'Reviewing', commit: head, decisions: 0, dispositions: 1, gaps: 2,
    });
    await choices.first().selectOption({ index: 1 });
    await choices.last().selectOption({ index: 1 });
    await button('生成确认预览').click();
    await button('完成最终验收（冻结提交 ' + head + '）').click();
    await expect(page.getByText(/已验收 · 周期 1/)).toBeVisible();
    const accepted = await cli('review', 'show', ...ref);
    expect(accepted).toMatchObject({ accepted: true, snapshot: { decisionCount: 2, evidenceCount: 3, dispositionCount: 1 } });
    const snapshots = (await cli('handoff', 'show', ...ref)).snapshots;
    const final = snapshots.find((item: { phase: string }) => item.phase === 'Accepted');
    expect(final).toBeDefined();
    const completion = await cli('handoff', 'show', '--snapshot', final.id);
    expect(completion.markdown).toContain(head);
    const archive = await exportProject('accepted');
    await expect(verifyArchive(archive, flawed)).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('目标提交不一致') });
    const proof = JSON.parse((await verifyArchive(archive, head)).stdout);
    expect(proof).toMatchObject({ phase: 'Accepted', commit: head, decisions: 2, dispositions: 1, attachments: 1,
      evidence: 3, handoffs: snapshots.length, bindingVersion: 2, gaps: 0 });
    const restoredCli = await startWorkbench(other, processes, join(root, 'restore'), repo);
    await other.getByLabel(/从恢复包恢复/).setInputFiles(archive);
    await expect(other.getByRole('status').filter({ hasText: '项目记录与附件已恢复' })).toBeVisible();
    await other.getByRole('button', { name: '打开 恢复闭环' }).click();
    await other.getByRole('button', { name: '更换绑定' }).click();
    await expect(other.getByText(/绑定版本 2/).first()).toBeVisible();
    const restored = await restoredCli('review', 'show', ...ref);
    expect(restored).toMatchObject({ accepted: true, context: { target: { commitSha: head } }, snapshot: { decisionCount: 2, evidenceCount: 3, dispositionCount: 1 } });
    expect(restored.criteria).toEqual(accepted.criteria);
    expect((await restoredCli('handoff', 'show', '--snapshot', snapshot.resourceId)).sha256).toBe(handoff.sha256);
    expect((await restoredCli('handoff', 'show', ...ref)).snapshots).toEqual(snapshots);
    expect(await restoredCli('handoff', 'show', '--snapshot', final.id)).toEqual(completion);
    const evidenceFile = await other.request.get(new URL('/api/v1/attachments/' + attachment.resourceId, other.url()).href);
    expect(evidenceFile.status()).toBe(200);
    expect(await evidenceFile.body()).toEqual(await readFile(file));
    const runs = (await restoredCli('run', 'list', ...ref)).executions;
    expect(runs.find((item: { id: string }) => item.id === green.resourceId).uploadContext.capture.reportSha256).toBe(green.collection.sha256);
    expect(git('-C', repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(git('-C', repo, 'status', '--porcelain')).toBe('');
  } finally {
    await other.close();
    for (const child of processes) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const stopped = once(child, 'exit');
      child.kill();
      await stopped;
    }
    await rm(root, { recursive: true, force: true });
  }
});
