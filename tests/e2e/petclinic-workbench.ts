import { expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { TicketView, Worker } from '../../src/shared/studio.js';
import { clonePetclinic, git, main, mvc, pin, source, tests, validator, type TrialDepth } from './petclinic-fixture.js';
import type { StudioOptions } from '../../src/server/studio/agents.js';

const format = '保留未涉及的每一行和已有注释。制表符缩进，空行无空格，方法之间及类结束前空一行。不增加注释、依赖或构建配置。';
type Task = { worker: Worker; file: string; context: string[]; text: string };

type Trial = {
  from: string; depth: Exclude<TrialDepth, 1>; port: number; initialRevision: 1 | 2; useSuggestions?: true;
  beforeMaven?: StudioOptions['beforeMaven'];
  audit: (repo: string, first: string) => void;
  inspect: (dir: string, base: string, file: string, ids: string[]) => void;
};

function controls(page: Page, repo: string, origin: string, captures: string | undefined, trial: Trial) {
  const capture = async (name: string) => {
    if (captures) await page.screenshot({ path: join(captures, 'iteration-' + name + '.png'), fullPage: true, animations: 'disabled' });
  };
  const button = (name: string) => page.getByRole('button', { name, exact: true }).last();
  const run = async (name: string, kind: string) => {
    const endpoint = origin + '/api/v1/studio/issues/' + new URL(page.url()).hash.split('/')[2];
    const pending = page.waitForResponse(r => r.url() === endpoint && r.request().method() === 'POST' &&
      r.request().postDataJSON().kind === kind, { timeout: 35000 });
    await button(name).click();
    const response = await pending;
    expect(response.status()).toBe(200);
    let item: TicketView = await response.json();
    if (item.job) await expect.poll(async () => {
      item = await (await page.request.get(endpoint)).json();
      return !!item.job;
    }, { timeout: 670000, intervals: [500, 1000, 2000] }).toBe(false);
    const round = item.rounds.at(-1)!, last = round.tests.at(-1);
    console.log(JSON.stringify({ ticket: item.number, kind, stage: item.stage, round: round.number, target: round.target,
      passed: last?.report?.passed, failed: last?.report?.failed, skipped: last?.report?.skipped,
      linked: round.evidence?.length, retained: round.evidence?.filter(e => e.regression).length,
      comparison: round.comparisons?.at(-1)?.cases.map(c => [c.criterion, c.status]),
      review: round.review?.state, calls: item.events.flatMap(e => e.run ? [e.run.executor] : []), error: item.errorCode }));
    if (item.error) console.log(item.errorCode, item.error.slice(0, 180));
    expect(item.error).toBeUndefined();
    return item;
  };
  const add = async (label: string, path: string) => {
    const field = page.getByLabel(label, { exact: true });
    await field.fill(path); await field.press('Enter');
    await expect(page.locator('.file-input').filter({ has: field })
      .getByRole('button', { name: '移除 ' + path, exact: true })).toBeVisible();
  };
  const merge = async (tasks: Task[], ids: string[], rename?: [string, string]) => {
    if (trial.useSuggestions) {
      const action = tasks.length > 1 ? '带入分工' : '只修实现';
      await expect(button(action)).toBeEnabled();
      await capture(ids[0] ? ids[0] + 'assignment' : 'repair-assignment');
      await button(action).click();
      await expect(page.locator('.task-editor')).toHaveCount(tasks.length);
    }
    for (const [i, t] of tasks.entries()) {
      if (!trial.useSuggestions && i) await button('添加任务').click();
      const n = i + 1;
      const editor = page.locator('.task-editor').nth(i);
      if (trial.useSuggestions) {
        await expect(page.getByLabel('执行者 ' + n)).toHaveValue(t.worker);
        await expect(page.getByLabel('任务名称 ' + n)).not.toHaveValue('');
        await editor.getByText(/^任务说明与参考文件/).click();
        await expect(editor.locator('.file-tag')).toHaveCount(1 + t.context.length);
        for (const path of [t.file, ...t.context]) {
          await expect(editor.getByRole('button', { name: '移除 ' + path, exact: true })).toBeVisible();
        }
      } else {
        await page.getByLabel('执行者 ' + n).selectOption(t.worker);
        await page.getByLabel('任务名称 ' + n).fill('核对并更新 ' + t.file.split('/').at(-1));
        await add('要修改的文件 ' + n, t.file);
        await editor.getByText('任务说明与参考文件', { exact: true }).click();
        for (const path of t.context) await add('参考文件 ' + n, path);
      }
      await page.getByLabel('任务说明 ' + n).fill(t.text + format);
    }
    const item = await run(rename ? '创建工作目录' : tasks.length > 1 ? '开始并行开发' : '开始开发', 'develop');
    const dev = item.rounds.at(-1)!;
    if (trial.useSuggestions) expect(dev.tasks).toMatchObject(tasks.map(t => ({ files: [t.file], worker: t.worker, context: t.context })));
    if (rename) {
      const path = join(dev.tasks[0].directory!, tests);
      const original = await readFile(path, 'utf8');
      expect(original.split(rename[0])).toHaveLength(2);
      await writeFile(path, original.replace(...rename));
      await run('收集改动', 'collect');
    } else expect(dev.tasks.map(t => t.status)).toEqual(tasks.map(() => 'done'));
    const merged = (await run('合并改动', 'integrate')).rounds.at(-1)!;
    const dir = merged.directory!;
    expect(git(dir, 'diff', '--no-renames', '--name-only', merged.parent, 'HEAD').split('\n')).toEqual(tasks.map(t => t.file).sort());
    if (rename) expect(source(dir, 'HEAD', tests)).toBe(source(dir, merged.parent, tests).replace(...rename));
    else for (const { file } of tasks) trial.inspect(dir, git(repo, 'rev-parse', 'HEAD'), file, ids);
    return merged;
  };
  let firstTest = true;
  const testRun = async () => {
    await expect(page.getByLabel('测试方式')).toHaveValue('maven');
    if (firstTest) {
      await expect(button('运行测试')).toBeDisabled();
      await page.getByLabel(/我信任/).check();
    } else {
      await expect(page.getByLabel(/我信任/)).toHaveCount(0);
      await expect(button('信任并运行 mvn test')).toBeEnabled();
    }
    const item = await run(firstTest ? '运行测试' : '信任并运行 mvn test', 'test');
    firstTest = false;
    return item;
  };
  const verify = async (passed: number, failed = 0) => {
    const item = await testRun();
    const round = item.rounds.at(-1)!;
    const result = round.tests.at(-1)!;
    if (!result.report) console.log(result.output.slice(-1200));
    expect(result).toMatchObject({ target: round.target, command: 'mvn test', source: 'runner', passed: !failed,
      report: { passed, failed, skipped: 4 } });
    return item;
  };
  let calls = 0;
  const deliver = async (id: number, target: string, retained: number, added: number, files: string[], reviewed?: TicketView) => {
    const before = git(repo, 'rev-parse', 'HEAD');
    const report = async (item: TicketView) => {
      const r = item.rounds.find(r => r.target === target)!;
      if (r.review?.state === 'changes' || r.review?.state === 'disputed')
        console.log(JSON.stringify(r.review.opinions.map(o => o?.findings)));
      expect(r.target).toBe(target);
      expect(r.evidence).toHaveLength(retained + added);
      expect(r.evidence!.filter(e => e.regression)).toHaveLength(retained);
      expect(r.evidence!.every(e => e.run === r.tests.length)).toBe(true);
      await capture(id + '-review');
    };
    if (!reviewed) {
      await expect(page.getByLabel('评审人 1')).toHaveValue('codex');
      await expect(page.getByLabel('评审人 2')).toHaveValue('pi');
    }
    let item = reviewed ?? await run('发起并行评审', 'review');
    expect(item.rounds.at(-1)!.review?.panel.map(r => r.worker)).toEqual(['codex', 'pi']);
    await report(item);
    if (item.rounds.at(-1)!.review?.state === 'disputed') {
      await page.getByLabel('补充讨论依据').fill('请按冻结标准和实际代码独立复查所有意见。已有标准已在当前提交重跑，需修改的问题仍请列出编号。');
      item = await run('再次核对意见', 'discuss');
      await report(item);
    }
    expect(item.rounds.at(-1)!.review).toMatchObject({ target, state: 'approved' });
    if (retained) {
      await expect(page.getByText('本轮回归 ' + retained + '/' + retained, { exact: true })).toBeVisible();
      await expect(button('确认交付')).toBeDisabled();
      await page.getByLabel(/我已核对.*替代/).check();
    }
    await expect(button('确认交付')).toBeEnabled();
    await capture(id + '-accept');
    const accepted = await run('确认交付', 'accept');
    const r = accepted.rounds.at(-1)!;
    expect(accepted.stage).toBe('done');
    expect(r.publication).toMatchObject({ mode: retained ? 'replace' : 'add', root: 'S-001-R' + trial.initialRevision, order: id });
    expect(accepted.documents['07-交付.md']).toContain('已关联 ' + (retained + added) + '/' + (retained + added));
    const agents = accepted.events.flatMap(e => e.run ? [e.run.executor] : []);
    expect(agents.filter(a => a === 'pi').length).toBeGreaterThanOrEqual(id === 1 ? 2 : 3);
    expect(agents.filter(a => a === 'codex').length).toBeGreaterThanOrEqual(id === 1 ? 2 : 3);
    calls += agents.length;
    expect(git(repo, 'status', '--porcelain')).toBe('');
    if (!retained) {
      expect(r.baseline).toBe(true);
      await expect(button('应用到项目')).toHaveCount(0);
    } else {
      await button('应用到项目').click();
      const applied = await run('确认写入', 'apply');
      expect(applied.applied).toBe(true);
      expect(git(repo, 'rev-parse', 'HEAD')).toBe(before);
      expect(git(repo, 'diff', '--cached', '--name-only')).toBe('');
      expect(git(repo, 'diff', '--name-only').split('\n')).toEqual(files);
      for (const file of files) expect(await readFile(join(repo, file))).toEqual(await readFile(join(r.directory!, file)));
      git(repo, 'add', '--', ...files);
      git(repo, 'diff', '--check', '--cached');
      git(repo, 'commit', '-qm', 'Verify delivery ' + id + ' in disposable checkout');
      expect(git(repo, 'rev-parse', 'HEAD^{tree}')).toBe(git(r.directory!, 'rev-parse', 'HEAD^{tree}'));
    }
    await button('查看项目规格').click();
    await expect(page.getByText('交付文件一致', { exact: true })).toBeVisible();
    const record = await (await page.request.get(origin + '/api/v1/studio/projects/' + item.projectId + '/specs')).json();
    expect(record.history).toHaveLength(id);
    expect(record.history.at(-1)).toMatchObject({ target, checks: item.criteria.map(text => ({ text })) });
    await capture(id + '-matched');
    if (captures && retained) await writeFile(join(captures, 'iteration-' + id + '.patch'),
      git(repo, 'diff', '--full-index', '--no-ext-diff', before, 'HEAD') + '\n');
    console.log(JSON.stringify({ delivered: id, tree: git(repo, 'rev-parse', 'HEAD^{tree}'), calls }));
    await button('查看来源 S-00' + id).click();
    await expect(button('发起后续变更')).toBeVisible();
  };
  async function connect(first: string, previous: string[], keys: number[], units: number[], passed: number,
    files = [main, tests, validator, mvc]) {
    expect(keys).toHaveLength(previous.length);
    await page.getByLabel('需求标题').fill('核验已有宠物名查询与表单规则');
    await button('创建需求').click();
    await page.getByText('范围与限制', { exact: true }).click();
    await page.getByLabel('范围与限制').fill('核验现有查找、新增和编辑行为。只核对本次指定的文件。');
    await page.getByLabel('验收标准').fill(previous.join('\n'));
    await run('确认需求，进入开发', 'confirm');
    await button('核验已有功能').click();
    for (const file of files) await add('核验文件', file);
    await run('准备测试', 'baseline');
    const baseline = (await verify(passed)).rounds[0];
    expect(baseline.target).toBe(first);
    expect(baseline.evidence ?? []).toHaveLength(0);
    await button('核对已有测试').click();
    await expect(button('保存依据')).toBeDisabled();
    await button('按编号填入 ' + previous.length + ' 项').click();
    const cases = baseline.tests[0].report!.cases!;
    for (const [index, key] of keys.entries()) {
      const prefix = 's00' + key + 'v1c' + (index + 1) + '_';
      const found = cases.filter(c => c.status === 'passed' && c.name.startsWith(prefix));
      expect(found).toHaveLength(1);
      expect(found[0].suite).toMatch(units.includes(index + 1) ? /OwnerTests$/ : /PetControllerTests$/);
      await expect(page.getByLabel('标准 ' + (index + 1) + ' 的回归用例', { exact: true })).toHaveValue(String(cases.indexOf(found[0]) + 1));
    }
    await capture('1-pair');
    const linked = await run('保存依据', 'linkEvidence');
    expect(linked.rounds[0].evidence).toHaveLength(previous.length);
    await deliver(1, first, 0, previous.length, []);
  }
  async function compare(id: number, target: string, retained: number, added: number, files: string[]) {
    const before = git(repo, 'rev-parse', 'HEAD');
    await button('用旧版验证').click();
    await expect(page.getByRole('dialog')).toContainText(before.slice(0, 9));
    const item = await run('确认运行旧版', 'compare');
    const round = item.rounds.at(-1)!;
    const attempt = round.comparisons!.at(-1)!;
    expect(attempt).toMatchObject({ base: before, target, run: 1, otherFailures: 0 });
    expect(attempt.cases.map(c => [c.criterion, c.status])).toEqual(
      Array.from({ length: added }, (_, index) => [retained + index + 1, 'assertion']));
    expect(attempt.decision).toBeUndefined();
    expect(round.tests).toHaveLength(1);
    expect(git(round.directory!, 'rev-parse', attempt.checkout! + '^')).toBe(before);
    expect(git(round.directory!, 'diff', '--name-only', before, attempt.checkout!).split('\n')).toEqual([...files].sort());
    expect(git(repo, 'status', '--porcelain')).toBe('');
    await expect(page.getByRole('status').filter({ hasText: '旧版断言失败' })).toBeVisible({ timeout: 20000 });
    await expect(button('本轮回归 ' + retained + '/' + retained)).toHaveAttribute('aria-expanded', 'false');
    await capture(id + '-compare');
    await page.setViewportSize({ width: 375, height: 812 });
    await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 375);
    await capture(id + '-compare-mobile');
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.reload();
    await expect(button('发起并行评审')).toBeEnabled();
  }
  const follow = async (id: number, title: string, scope: string, prior: string[], added: string[], brief?: string) => {
    if (trial.useSuggestions) {
      await button('返回需求看板').click();
      await button('新建需求').click();
      const pick = 'S-' + String(id - 1).padStart(3, '0');
      await page.getByLabel('需求标题').fill(title);
      if (brief) await page.getByLabel('需求描述').fill(brief);
      await expect(button('沿用 ' + pick)).toBeVisible();
      await expect(page.getByLabel('沿用已交付需求')).toHaveValue('');
      await capture(id + '-suggestion');
      await button('沿用 ' + pick).click();
    } else if (id === 2) {
      await button('返回需求看板').click();
      await button('新建需求').click();
      await page.getByLabel('沿用已交付需求').selectOption({ index: 1 });
      await capture('2-reuse');
    } else await button('发起后续变更').click();
    if (!trial.useSuggestions) await page.getByLabel('需求标题').fill(title);
    await button('创建需求').click();
    await expect(page.getByLabel('新增验收标准')).toHaveValue('');
    await page.getByLabel('范围与限制').fill(scope);
    await page.getByLabel('新增验收标准').fill(added.join('\n'));
    await expect(page.getByText('沿用 ' + prior.length + ' 条 · 新增 ' + added.length + ' 条', { exact: true })).toBeVisible();
    await capture(id + '-criteria');
    const item = await run('确认需求，进入开发', 'confirm');
    expect(item.criteria).toEqual([...prior, ...added]);
    expect(item.number).toBe(id);
    expect(item.previous?.number).toBe(id - 1);
    expect(item.previous?.checks?.map(c => c.regression?.cases.length)).toEqual(prior.map(() => 1));
    expect(item.rounds[0]).toMatchObject({ tests: [], tasks: [] });
    expect(item.rounds[0].review).toBeUndefined();
    expect(item.rounds[0].evidence).toBeUndefined();
    await page.reload();
    await expect(page.getByLabel('执行者 1').or(button('按计划开始'))).toBeEnabled();
  };
  return { add, button, capture, compare, connect, deliver, follow, merge, run, testRun, verify };
}

export async function exercisePetclinic(page: Page, trial: Trial,
  exercise: (fixture: ReturnType<typeof controls> & { first: string; repo: string; restart: () => Promise<void> }) => Promise<void>) {
  page.setDefaultTimeout(30000);
  const upstream = await realpath(trial.from);
  const pkg = resolve(process.env.SPECMILL_TEST_PACKAGE_DIR ?? '.');
  const { buildApp } = await import(pathToFileURL(join(pkg, 'dist-server/server/app.js')).href) as typeof import('../../src/server/app.js');
  const saveUnder = process.env.SPECMILL_ITERATIONS_HOME;
  const parent = await realpath(saveUnder || tmpdir());
  const root = await mkdtemp(join(parent, 'specmill-iterations-'));
  let complete = false;
  const repo = join(root, 'Spring Petclinic');
  const port = trial.port, origin = 'http://127.0.0.1:' + port;
  const agents = ['SPECMILL_CODEX_BIN', 'SPECMILL_PI_BIN', 'SPECMILL_PI_MODEL'];
  const saved = agents.map(k => process.env[k]);
  const captures = process.env.SPECMILL_STUDIO_CAPTURES;
  const ui = controls(page, repo, origin, captures, trial);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;
  async function open() {
    const launchToken = randomUUID();
    app = await buildApp({ port, webDir: join(pkg, 'dist'), dataDir: join(root, 'data'),
      studio: { beforeMaven: trial.beforeMaven }, ownerToken: randomUUID(), agentToken: randomUUID(), launchToken });
    await app.listen({ host: '127.0.0.1', port });
    await page.goto(origin + '/#start=' + launchToken);
  }
  async function restart() {
    const url = page.url();
    await page.goto('about:blank');
    await app!.close();
    app = undefined;
    await open();
    await expect(page.locator('.local .version')).toBeVisible();
    await page.goto(url);
  }
  try {
    ['SPECMILL_REAL_CODEX', 'SPECMILL_REAL_PI', 'SPECMILL_REAL_PI_MODEL'].forEach((key, i) => {
      if (process.env[key]) process.env[agents[i]] = process.env[key];
    });
    clonePetclinic(root, upstream, repo, trial.depth);
    const first = git(repo, 'rev-parse', 'HEAD');
    trial.audit(repo, first);
    await page.setViewportSize({ width: 1440, height: 960 });
    await open();
    await page.getByLabel('项目目录').fill(repo);
    await expect(page.getByLabel('项目名称')).toHaveValue('Spring Petclinic');
    await ui.button('创建项目').click();
    const { version } = JSON.parse(await readFile(join(pkg, 'package.json'), 'utf8'));
    await expect(page.locator('.local .version')).toHaveText('v' + version);
    await exercise({ ...ui, first, repo, restart });
    expect(git(repo, 'remote')).toBe('');
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(git(upstream, 'rev-parse', 'HEAD')).toBe(first);
    expect(errors).toEqual([]);
    if (captures) {
      const since = ({ 2: 'since-061', 5: 'since-070', 7: 'since-080', 10: 'since-090', 14: 'since-0100',
        17: 'since-0110' } as const)[trial.depth];
      for (const [name, start] of [[since, first], ['complete', pin]]) await writeFile(join(captures, 'petclinic-' + name + '.patch'),
        git(repo, 'diff', '--no-ext-diff', '--full-index', start, 'HEAD') + '\n');
    }
    complete = true;
  } catch (error) {
    await ui.capture('diagnostic').catch(() => {});
    throw error;
  } finally {
    await app?.close();
    agents.forEach((key, i) => { if (saved[i]) process.env[key] = saved[i]; else delete process.env[key]; });
    if (saveUnder && (complete || process.env.SPECMILL_TRIAL_DIAGNOSTICS === '1'))
      console.log((complete ? 'Saved Petclinic trial in ' : 'Incomplete trial for local diagnosis in ') + root);
    else if (dirname(root) === parent && root === await realpath(root) && root.startsWith(join(parent, 'specmill-iterations-')))
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
