import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { TicketView, Worker } from '../../src/shared/studio.js';
import { checkEdit, criteria, git, main, owner, pin, tests } from './petclinic-fixture.js';

const validator = 'src/main/java/' + owner + 'PetValidator.java';
const mvc = 'src/test/java/' + owner + 'PetControllerTests.java';
const method = 'public Pet getPet(String name, boolean ignoreNew) {';
const spaces = '边缘空白还包含不换行空格、数字空格、窄不换行空格。全空白仍查不到，内部不换行空格与普通空格不同。';
const accents = '比较前对两边做 Unicode NFC 规范化。组合和分解形式的重音字母等价，不删除重音，不改写原名。';
const forms = ['新增时仅有普通与不换行空白的名字报 name.required。', '编辑时同样拒绝这类空名字，报 name.required。',
  '新增时已有名字 petty 前后含不换行空白且大小写不同时，按原查重规则报 name.duplicate。'];
const format = '保留未涉及的每一行和已有注释。制表符缩进，空行无空格，方法之间及类结束前空一行。不增加注释、依赖或构建配置。';
const assertions = '仅在类的最后一个右花括号前追加指定 @Test void 方法，不改导入。只用 new Owner()、new Pet()、setName、addPet、getPet、getName 及已有 assertEquals、assertTrue。变量用 owner、pet、other、blank。每行少于 100 字符。';
const testTask = (text: string) => ({ worker: 'pi' as const, file: tests, context: [main], text: assertions + text });
const implement = (text: string) => ({ worker: 'codex' as const, file: main, context: [tests], text });
type Task = { worker: Worker; file: string; context: string[]; text: string };
const source = (dir: string, rev: string, file: string) => git(dir, 'show', rev + ':' + file).replaceAll('\r\n', '\n');

// Narrow allowlist for this public fixture only. Inspect each integrated
// commit before trusting Maven. No new imports, annotations or build scripts.
function inspect(dir: string, base: string, file: string, ids: string[]) {
  const before = source(dir, base, file), after = source(dir, 'HEAD', file);
  const isTest = file === tests || file === mvc;
  let fresh: string;
  if (isTest) {
    const original = before.slice(0, before.lastIndexOf('}')).trimEnd();
    expect(after.startsWith(original) && after.endsWith('}')).toBe(true);
    fresh = after.slice(original.length, -1);
    expect(fresh.match(/@Test\b/g)).toHaveLength(ids.length);
    for (const id of ids) expect(fresh).toContain('void ' + id);
  } else if (file === main) {
    const prefix = before.slice(0, before.indexOf(method) + method.length);
    const suffix = before.slice(before.indexOf('\n\t@Override\n\tpublic String toString()'));
    expect(prefix.endsWith(method) && suffix.includes('toString()')).toBe(true);
    expect(after.startsWith(prefix) && after.endsWith(suffix)).toBe(true);
    fresh = after.slice(prefix.length, -suffix.length);
  } else {
    expect(file).toBe(validator);
    const prefix = before.slice(0, before.indexOf('// name validation')).replace('import org.springframework.util.StringUtils;\n', '');
    const suffix = before.slice(before.indexOf('errors.rejectValue("name", REQUIRED, REQUIRED);'));
    const code = after.replace('import org.springframework.util.StringUtils;\n', '');
    expect(code.startsWith(prefix) && code.endsWith(suffix)).toBe(true);
    fresh = code.slice(prefix.length, -suffix.length).replace('// name validation', '');
  }
  expect(fresh.length).toBeLessThan(5000);
  const safe = fresh.replace(/\\u(?:00[aA]0|2007|202[fF]|3000|0301|00[eEcC]9)/g, 'x');
  expect(safe).not.toMatch(/\\u|\/\*|\/\//);
  const plain = safe.replace(/"(?:[^"\\\r\n]|\\[tnr"])*"/g, '');
  expect(plain).not.toMatch(/[^\sA-Za-z0-9_.@{}(),;:<>+\-!=&|?]/);
  const allowed = new Set((isTest ?
    'Test void Owner Pet true false null new owner pet other blank setName getName addPet getPet assertEquals assertTrue ' +
    'throws Exception mockMvc perform post param andExpect status isOk view name model attributeHasFieldErrorCode attributeHasFieldErrors ' +
    'attributeHasErrors attributeHasNoErrors TEST_OWNER_ID TEST_PET_ID' :
    'String name boolean int char true false ignoreNew for Pet pet getPets getName isNew strip isEmpty isBlank equalsIgnoreCase if else null ' +
    'continue return private static while Character isWhitespace isSpaceChar length charAt substring java text Normalizer normalize Form NFC ' +
    'codePoints chars allMatch StringUtils hasText c ch cp i j start end left right value startIndex endIndex input result searchName compName ' +
    'stripName normalizeName trimName stripSpaces stripWhitespace trimWhitespace isSpace isNameSpace isWhitespace normalizedName').split(' '));
  const unknown = (plain.match(/[A-Za-z_]\w*/g) ?? []).filter(w => !allowed.has(w) && !(isTest && ids.some(id => w.startsWith(id))));
  expect(unknown).toEqual([]);
}

test('Petclinic: adopt the 0.6 delivery, reuse its cases and verify three successive changes', async ({ page }) => {
  test.skip(process.env.SPECMILL_REAL_ITERATIONS !== '1', 'Opt in to a public Petclinic checkout, Maven, Codex and Pi.');
  test.setTimeout(3600000);
  page.setDefaultTimeout(30000);
  const from = process.env.SPECMILL_PETCLINIC_BASE;
  if (!from) throw new Error('Provide the 0.6 Petclinic checkout with only the two delivered files committed over the pin.');
  const upstream = await realpath(from);
  const pkg = resolve(process.env.SPECMILL_TEST_PACKAGE_DIR ?? '.');
  const { buildApp } = await import(pathToFileURL(join(pkg, 'dist-server/server/app.js')).href) as typeof import('../../src/server/app.js');
  const saveUnder = process.env.SPECMILL_ITERATIONS_HOME;
  const parent = await realpath(saveUnder || tmpdir());
  const root = await mkdtemp(join(parent, 'specmill-iterations-'));
  let complete = false;
  const repo = join(root, 'Spring Petclinic');
  const port = 43465, origin = 'http://127.0.0.1:' + port;
  const agents = ['SPECMILL_CODEX_BIN', 'SPECMILL_PI_BIN', 'SPECMILL_PI_MODEL'];
  const saved = agents.map(k => process.env[k]);
  const captures = process.env.SPECMILL_STUDIO_CAPTURES;
  const capture = async (name: string) => {
    if (captures) await page.screenshot({ path: join(captures, 'iteration-' + name + '.png'), fullPage: true, animations: 'disabled' });
  };
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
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
      review: round.review?.state, calls: item.events.flatMap(e => e.run ? [e.run.executor] : []), error: item.errorCode }));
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
    for (const [i, t] of tasks.entries()) {
      if (i) await button('添加任务').click();
      const n = i + 1;
      await page.getByLabel('执行者 ' + n).selectOption(t.worker);
      await page.getByLabel('任务名称 ' + n).fill('核对并更新 ' + t.file.split('/').at(-1));
      await add('要修改的文件 ' + n, t.file);
      const editor = page.locator('.task-editor').nth(i);
      await editor.getByText('任务说明与参考文件', { exact: true }).click();
      for (const path of t.context) await add('参考文件 ' + n, path);
      await page.getByLabel('任务说明 ' + n).fill(t.text + format);
    }
    const item = await run(rename ? '创建工作目录' : tasks.length > 1 ? '开始并行开发' : '开始开发', 'develop');
    const dev = item.rounds.at(-1)!;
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
    else for (const { file } of tasks) inspect(dir, git(repo, 'rev-parse', 'HEAD'), file, ids);
    return merged;
  };
  const verify = async (passed: number, failed = 0) => {
    await expect(page.getByLabel('测试方式')).toHaveValue('maven');
    await expect(button('运行测试')).toBeDisabled();
    await page.getByLabel(/我信任/).check();
    const item = await run('运行测试', 'test');
    const round = item.rounds.at(-1)!;
    const result = round.tests.at(-1)!;
    if (!result.report) console.log(result.output.slice(-1200));
    expect(result).toMatchObject({ target: round.target, command: 'mvn test', source: 'runner', passed: !failed,
      report: { passed, failed, skipped: 4 } });
    return item;
  };
  let calls = 0;
  const deliver = async (id: number, target: string, retained: number, added: number, files: string[]) => {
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
    await expect(page.getByLabel('评审人 1')).toHaveValue('codex');
    await expect(page.getByLabel('评审人 2')).toHaveValue('pi');
    let item = await run('发起并行评审', 'review');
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
    expect(r.publication).toMatchObject({ mode: retained ? 'replace' : 'add', root: 'S-001-R2', order: id });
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
  const follow = async (id: number, title: string, scope: string, prior: string[], added: string[]) => {
    if (id === 2) {
      await button('返回需求看板').click();
      await button('新建需求').click();
      await page.getByLabel('沿用已交付需求').selectOption({ index: 1 });
      await capture('2-reuse');
    } else await button('发起后续变更').click();
    await page.getByLabel('需求标题').fill(title);
    await button('创建需求').click();
    await expect(page.getByLabel('验收标准')).toHaveValue(prior.join('\n'));
    await page.getByLabel('范围与限制').fill(scope);
    await page.getByLabel('验收标准').fill([...prior, ...added].join('\n'));
    await expect(page.getByText('沿用 ' + prior.length + ' 条 · 新增 ' + added.length + ' 条', { exact: true })).toBeVisible();
    await capture(id + '-criteria');
    const item = await run('确认需求，进入开发', 'confirm');
    expect(item.number).toBe(id);
    expect(item.previous?.checks?.map(c => c.regression?.cases.length)).toEqual(prior.map(() => 1));
    expect(item.rounds[0]).toMatchObject({ tests: [], tasks: [] });
    expect(item.rounds[0].review).toBeUndefined();
    expect(item.rounds[0].evidence).toBeUndefined();
    await page.reload();
    await expect(page.getByLabel('执行者 1')).toBeEnabled();
  };
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;
  try {
    ['SPECMILL_REAL_CODEX', 'SPECMILL_REAL_PI', 'SPECMILL_REAL_PI_MODEL'].forEach((key, i) => {
      if (process.env[key]) process.env[agents[i]] = process.env[key];
    });
    git(root, 'clone', '-q', '--no-local', '--no-tags', '--template=', '--depth=2', '--', upstream, repo);
    git(repo, 'remote', 'remove', 'origin');
    git(repo, 'config', 'core.autocrlf', 'false');
    const first = git(repo, 'rev-parse', 'HEAD');
    expect(git(repo, 'rev-parse', 'HEAD^')).toBe(pin);
    expect(git(repo, 'diff', '--name-only', '--no-renames', pin, first).split('\n')).toEqual([main, tests]);
    expect(git(repo, 'diff', '--summary', pin, first)).toBe('');
    checkEdit(repo, main, method);
    checkEdit(repo, tests, '');
    const launchToken = randomUUID();
    app = await buildApp({ port, webDir: join(pkg, 'dist'), dataDir: join(root, 'data'),
      ownerToken: randomUUID(), agentToken: randomUUID(), launchToken });
    await app.listen({ host: '127.0.0.1', port });
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto(origin + '/#start=' + launchToken);
    await page.getByLabel('项目目录').fill(repo);
    await expect(page.getByLabel('项目名称')).toHaveValue('Spring Petclinic');
    await button('创建项目').click();
    await page.getByLabel('需求标题').fill('宠物名查询与查重');
    await button('创建需求').click();
    await page.getByLabel('要实现什么').fill('核验 Owner.getPet 的两个字符串重载及原有 JUnit 测试。');
    await page.getByText('范围与限制', { exact: true }).click();
    await page.getByLabel('范围与限制').fill('核验当前提交中的既有行为。空白按 Java String.strip 定义，不含不换行空格。');
    await page.getByLabel('验收标准').fill(criteria.slice(0, 2).join('\n'));
    await run('确认需求，进入开发', 'confirm');
    // The local source already uses S-001 V1 markers. Add the missing
    // null-handling rule before importing, then explicitly map the old names.
    await button('需求操作').click();
    await button('变更需求').click();
    await page.getByLabel('变更原因').fill('接入前还要核验空名字和找不到宠物时的行为。');
    await run('变更需求', 'revise');
    await page.getByLabel('验收标准').fill(criteria.join('\n'));
    const revised = await run('确认需求，进入开发', 'confirm');
    expect(revised.revisions.map(r => r.criteria)).toEqual([criteria.slice(0, 2), criteria]);
    await page.reload();
    await button('核验已有功能').click();
    for (const path of [main, tests]) await add('核验文件', path);
    await capture('1-import');
    await page.setViewportSize({ width: 375, height: 812 });
    await capture('1-import-mobile');
    await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 375);
    await page.setViewportSize({ width: 1440, height: 960 });
    const start = await run('准备测试', 'baseline');
    expect(start.rounds[0].target).toBeUndefined();
    expect(start.rounds[1]).toMatchObject({ baseline: true, revision: 2, target: first, files: [main, tests], tasks: [] });
    const baseline = await verify(83);
    const cases = baseline.rounds[1].tests[0].report!.cases!;
    expect(baseline.rounds[1].evidence ?? []).toEqual([]);
    await button('核对已有测试').click();
    await page.getByLabel('筛选回归用例').fill('OwnerTests');
    for (const n of [1, 2, 3]) {
      const index = cases.findIndex(c => c.suite?.endsWith('.OwnerTests') && c.name.startsWith('s001v1c' + n + '_'));
      expect(index).toBeGreaterThanOrEqual(0);
      const picker = page.getByLabel('标准 ' + n + ' 的回归用例');
      await picker.selectOption(String(index + 1));
      await expect(picker.locator('option:checked')).toHaveText(cases[index].name);
    }
    await capture('1-cases');
    await run('保存依据', 'linkEvidence');
    await deliver(1, first, 0, 3, []);

    const limits = '只改 Owner.java 和 OwnerTests.java，保留既有查找规则、方法签名、字段、旧测试与全部断言。';
    await follow(2, '忽略宠物名两端的不换行空格', limits +
      '比较前从两端移除 Character.isWhitespace 或 Character.isSpaceChar 的字符，保留内部和原名。', criteria, [spaces]);
    const red = await merge([testTask(
      '新增一个 s002v1c4_ 开头的方法。用 Java 字符串转义 \\u00A0、\\u2007、\\u202F，' +
      '同时检查存储名和查询两端的混合空白，原名不变，内部 NBSP 不能被替换为普通空格，全空白不匹配。至少四个断言，先复现失败。'
    )], ['s002v1c4_']);
    const broken = await verify(83, 1);
    expect(broken.rounds[0].tests[0].report!.cases!.find(t => t.status === 'failed')?.name).toMatch(/^s002v1c4_/);
    await capture('2-red');
    await button('返修失败用例').click();
    await expect(page.getByLabel('需要修正什么')).toHaveValue(/s002v1c4_/);
    await run('退回开发', 'return');
    const fixed = await merge([implement(
      '只修改 getPet(String name, boolean ignoreNew) 方法体，并在其后紧接着添加一个 private static String stripName(String name) 方法。' +
      '先判断查询 null，再检查去掉两端空白后的 isEmpty()。用 int start、end 及两个 while 循环处理 charAt 和 substring，' +
      '条件用 Character.isWhitespace 和 Character.isSpaceChar。可选 private static boolean isSpace(char c)。' +
      '保留现有 searchName、compName、pet 变量名。行长不超过 120，换行使用 Spring Java Format。'
    )], []);
    expect(fixed.parent).toBe(red.target);
    expect(source(fixed.directory!, 'HEAD', tests)).toBe(source(red.directory!, 'HEAD', tests));
    await verify(84);
    await button('核对补测').click();
    await capture('2-retest');
    await run('确认补测已解决', 'resolveFailure');
    await deliver(2, fixed.target!, 3, 1, [main, tests]);

    await follow(3, '兼容不同键盘输入的重音名字', limits + '用 NFC 比较，不使用 NFKC。', [...criteria, spaces], [accents]);
    // Negative control in a disposable worktree. Keep all assertions intact.
    const old = cases.find(c => c.name.startsWith('s001v1c2_'))!.name;
    const renamed = old + '_renamed';
    await merge([{ worker: 'manual', file: tests, context: [], text: '演练旧用例改名，只改方法名，不改任何断言。' }], [], [old, renamed]);
    const miss = await verify(84);
    expect(miss.stage).toBe('test');
    await page.reload();
    await expect(page.locator('.regression-gap')).toContainText(old);
    await expect(page.locator('.regression-gap')).toContainText('未找到');
    await expect(button('发起并行评审')).toHaveCount(0);
    await capture('3-gap');
    await page.setViewportSize({ width: 375, height: 812 });
    await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 375);
    await capture('3-gap-mobile');
    await page.setViewportSize({ width: 1440, height: 960 });
    await button('退回开发').click();
    expect(await page.getByLabel('需要修正什么').inputValue()).toContain(old);
    await run('退回开发', 'return');
    const accent = await merge([
      implement('只把 stripName 最终的 return 表达式改为对原先得到的字符串调用 java.text.Normalizer.normalize(原表达式, java.text.Normalizer.Form.NFC)。使用全限定名，保持其余每一行不变。'),
      testTask('先将 ' + renamed + ' 恢复为 ' + old + '，只去掉 _renamed，不改旧断言。' +
        '然后追加一个名为 s003v1c5_ 开头的测试。使用 Caf\\u00e9 和 Cafe\\u0301 分别作为存储名和查询，双向证明规范等价，' +
        '用 assertEquals(null, ...) 证明无重音的 Cafe 不会匹配，断言原名保持不变。可用第二个独立的 Owner 作反向检查。'),
    ], ['s003v1c5_']);
    await verify(85);
    await expect(page.getByText('回归通过', { exact: true })).toHaveCount(4);
    await capture('3-verified');
    await deliver(3, accent.target!, 4, 1, [main, tests]);

    await follow(4, '在新增和编辑宠物表单校验不换行空白',
      '保留已通过的名称查询逻辑。本次只改 PetValidator 的名字必填条件和 PetControllerTests。所有空白字符按上一版定义。不改非空名称或原始长度限制。',
      [...criteria, spaces, accents], forms);
    const form = await merge([
      { worker: 'pi', file: validator, context: [main],
        text: '只修改 // name validation 下的第一条 if 条件，name == null 或 name.chars().allMatch(c -> Character.isWhitespace(c) || Character.isSpaceChar(c))，' +
          '保持单行不换行，保留后续 else if 和全部其他规则。移除不再使用的 StringUtils import。不要添加方法。' },
      { worker: 'codex', file: mvc, context: [validator, main],
        text: '只在最外层类最后一个右花括号前追加三个独立的 @Test void 方法，throws Exception，不动 import。前缀依次为 s004v1c6_、s004v1c7_、s004v1c8_。' +
          '使用已有 mockMvc 和 post，参照已有链式调用的 Spring 格式。使用已有 TEST_OWNER_ID、TEST_PET_ID。请求都带有效的 birthDate 和 type=hamster。' +
          '新增和编辑分别提交仅含 \\u00A0、\\u202F、\\u2007 及普通空白的混合名字，第三个新增提交 \\u00A0PeTtY\\u202F。' +
          '都断言 model().attributeHasFieldErrorCode("pet", "name", "required" 或 "duplicate")、status().isOk() 以及原表单 view。不用变量。' },
    ], ['s004v1c6_', 's004v1c7_', 's004v1c8_']);
    await verify(88);
    await expect(page.getByText('回归通过', { exact: true })).toHaveCount(5);
    await capture('4-verified');
    await deliver(4, form.target!, 5, 3, [validator, mvc]);
    expect(git(repo, 'remote')).toBe('');
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(git(upstream, 'rev-parse', 'HEAD')).toBe(first);
    expect(errors).toEqual([]);
    if (captures) {
      for (const [name, start] of [['since-061', first], ['complete', pin]]) await writeFile(join(captures, 'petclinic-' + name + '.patch'),
        git(repo, 'diff', '--no-ext-diff', '--full-index', start, 'HEAD') + '\n');
    }
    complete = true;
  } catch (error) {
    await capture('diagnostic').catch(() => {});
    throw error;
  } finally {
    await app?.close();
    agents.forEach((key, i) => { if (saved[i]) process.env[key] = saved[i]; else delete process.env[key]; });
    if (saveUnder && complete) console.log('Saved Petclinic trial in ' + root);
    else if (dirname(root) === parent && root === await realpath(root) && root.startsWith(join(parent, 'specmill-iterations-')))
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
