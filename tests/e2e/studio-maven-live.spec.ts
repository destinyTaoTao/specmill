import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { TicketView } from '../../src/shared/studio.js';

const pin = '3be767b4d6ebde5e331302c546d31a3e6884737c';
const owner = 'org/springframework/samples/petclinic/owner/';
const main = 'src/main/java/' + owner + 'Owner.java';
const tests = 'src/test/java/' + owner + 'OwnerTests.java';
const criteria = [
  '查询名和已保存的名字都忽略两端空白（含全角空格），忽略大小写。不改写原名，不忽略内部空格。',
  '同名时默认返回首个匹配。ignoreNew 为 true 时跳过未保存的宠物，返回匹配的已保存宠物。',
  '查询名为 null 或全空白时返回 null。跳过名字为 null 的宠物，找不到时返回 null。',
];

function git(dir: string, ...args: string[]) {
  return execFileSync('git', ['-C', dir, '-c', 'core.hooksPath=disabled', '-c', 'core.autocrlf=false',
    '-c', 'init.defaultBranch=main', '-c', 'user.name=Trial', '-c', 'user.email=trial@example.invalid', '-c', 'commit.gpgSign=false', ...args],
  { windowsHide: true, encoding: 'utf8', env: { ...process.env, GIT_ALLOW_PROTOCOL: 'file',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' } }).trim();
}

// Keep this opt-in trial narrowly scoped. Check the original source surrounding
// the edit and the allowed vocabulary before trusting any model-written code.
function checkEdit(dir: string, file: string, fragment: string) {
  const source = (revision: string) => git(dir, 'show', revision + ':' + file).replaceAll('\r\n', '\n');
  const original = source(pin), current = source('HEAD');
  const end = file === tests ? original.lastIndexOf('}') : original.indexOf('\n\t}', original.indexOf(fragment));
  const head = file === tests ? original.slice(0, end).trimEnd() : original.slice(0, original.indexOf(fragment) + fragment.length);
  const tail = original.slice(end);
  expect(current.startsWith(head) && current.endsWith(tail)).toBe(true);
  const added = current.slice(head.length, -tail.length);
  expect(added.length).toBeLessThan(5500);
  // Do not allow escapes that can introduce Java tokens before lexical analysis.
  const code = added.replaceAll('\\u3000', '　');
  expect(code).not.toMatch(/\\u|\/\*|\/\//);
  const plain = code.replace(/"(?:[^"\\\r\n]|\\[tnr"])*"/g, '""');
  expect(plain).not.toMatch(/[^\sA-Za-z0-9_.@{}(),;:"!=&|?]/);
  const permitted = file === tests ?
    'Test void Owner Pet String true false null new owner pet saved fresh other unnamed blank setId setName getName addPet getPet assertEquals assertTrue' :
    'String name ignoreNew for Pet pet getPets getName isNew strip isBlank equalsIgnoreCase if null continue return true false';
  const words = new Set(permitted.split(' '));
  const unknown = (plain.match(/[A-Za-z_]\w*/g) ?? []).filter(word => !words.has(word) &&
    !(file === tests && /^s001v1c[123]_\w+$/.test(word)) &&
    !(file === main && /^(?:\w*[Nn]ame|candidate|query|requested|normalized|trimmed)$/.test(word)));
  expect(unknown).toEqual([]);
  if (file === tests) {
    expect(plain.match(/@Test\b/g)).toHaveLength(3);
    expect((plain.match(/assert(?:True|Equals)\(/g) ?? []).length).toBeGreaterThanOrEqual(10);
    for (const n of [1, 2, 3]) expect(plain).toContain('void s001v1c' + n + '_');
  }
}

test('Petclinic: Pi reproduces failed lookups, Codex repairs, both review the Maven result', async ({ page }) => {
  test.skip(process.env.SPECMILL_REAL_PETCLINIC !== '1', 'Opt in to a pinned local Petclinic clone, Maven and two paid agents.');
  test.setTimeout(2100000);
  page.setDefaultTimeout(25000);
  const pkg = resolve(process.env.SPECMILL_TEST_PACKAGE_DIR ?? '.');
  const { buildApp } = await import(pathToFileURL(join(pkg, 'dist-server/server/app.js')).href) as typeof import('../../src/server/app.js');
  const source = process.env.SPECMILL_PETCLINIC;
  if (!source) throw new Error('Set SPECMILL_PETCLINIC to the pinned local checkout.');
  const upstream = await realpath(source);
  expect(git(upstream, 'rev-parse', 'HEAD')).toBe(pin);
  const root = await mkdtemp(join(await realpath(tmpdir()), 'specmill-pet-'));
  const repo = join(root, 'clinic');
  const port = 43464, origin = 'http://127.0.0.1:' + port;
  const overrides = ['SPECMILL_CODEX_BIN', 'SPECMILL_PI_BIN', 'SPECMILL_PI_MODEL'];
  const previous = overrides.map(key => process.env[key]);
  const button = (name: string) => page.getByRole('button', { name, exact: true }).last();
  const capture = async (step: string) => {
    if (process.env.SPECMILL_STUDIO_CAPTURES) await page.screenshot({ animations: 'disabled', fullPage: true,
      path: join(process.env.SPECMILL_STUDIO_CAPTURES, 'petclinic-' + step + '.png') });
  };
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const run = async (name: string, kind: string) => {
    const endpoint = origin + '/api/v1/studio/issues/' + new URL(page.url()).hash.split('/')[2];
    const answer = page.waitForResponse(r => r.url() === endpoint && r.request().method() === 'POST' &&
      r.request().postDataJSON().kind === kind, { timeout: 35000 });
    await button(name).click();
    const response = await answer;
    expect(response.status()).toBe(200);
    let issue: TicketView = await response.json();
    if (issue.job) await expect.poll(async () => {
      issue = await (await page.request.get(endpoint)).json();
      return !!issue.job;
    }, { timeout: 660000, intervals: [500, 1000, 2000] }).toBe(false);
    const round = issue.rounds.at(-1)!;
    const result = round.tests.at(-1);
    console.log(JSON.stringify({ kind, stage: issue.stage, round: round.number, target: round.target,
      report: result?.report && { ...result.report, cases: undefined }, linked: round.evidence?.length,
      review: round.review?.state, workers: issue.events.flatMap(e => e.run ? [e.run.executor] : []) }));
    expect(issue.error).toBeUndefined();
    return issue;
  };
  const develop = async (worker: 'pi' | 'codex', file: string, context: string, instructions: string) => {
    await page.getByLabel('执行者 1').selectOption(worker);
    await page.getByLabel('任务名称 1').fill(worker === 'pi' ? '为宠物名查询补充回归测试' : '按失败用例修正查询逻辑');
    const fill = async (label: string, path: string) => {
      const entry = page.getByLabel(label);
      await entry.fill(path);
      await entry.press('Enter');
      await expect(button('移除 ' + path)).toBeVisible();
    };
    await fill('要修改的文件 1', file);
    await page.getByText('任务说明与参考文件', { exact: true }).click();
    await fill('参考文件 1', context);
    await page.getByLabel('任务说明 1').fill(instructions);
    await capture(worker);
    const task = (await run('开始开发', 'develop')).rounds.at(-1)!.tasks[0];
    expect(task).toMatchObject({ worker, status: 'done', files: [file], context: [context] });
    const merged = (await run('合并改动', 'integrate')).rounds.at(-1)!;
    expect(merged.suggestedRunner).toBe('maven');
    expect(git(merged.directory!, 'diff', '--name-only', merged.parent, merged.target!)).toBe(file);
    if (process.env.SPECMILL_STUDIO_CAPTURES) {
      await writeFile(join(process.env.SPECMILL_STUDIO_CAPTURES, 'petclinic-' + worker + '.diff'),
        git(merged.directory!, 'diff', '--no-ext-diff', pin, merged.target!, '--', main, tests) + '\n');
    }
    checkEdit(merged.directory!, file, 'public Pet getPet(String name, boolean ignoreNew) {');
    // Retained, ignored build output must not accompany a new verification.
    const marker = join(merged.directory!, 'target', 'old-build.txt');
    if (worker === 'pi') {
      await mkdir(dirname(marker), { recursive: true });
      await writeFile(marker, 'preserve the old directory');
      expect(git(merged.directory!, 'status', '--porcelain')).toBe('');
    }
    await expect(page.getByLabel('测试方式')).toHaveValue('maven');
    await expect(button('运行测试')).toBeDisabled();
    if (worker === 'codex') {
      await expect(page.getByText('请用 Maven 复测下列用例。')).toBeVisible();
      await expect(button('返修失败用例')).toHaveCount(0);
      await capture('ready');
    }
    await page.getByLabel(/我信任/).check();
    const tested = await run('运行测试', 'test');
    const current = tested.rounds.at(-1)!;
    expect(current.target).toBe(merged.target);
    if (worker === 'pi') {
      expect(current.directory).not.toBe(merged.directory);
      expect(await readFile(marker, 'utf8')).toBe('preserve the old directory');
      await expect(readFile(join(current.directory!, 'target', 'old-build.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    } else expect(current.directory).toBe(merged.directory);
    return tested;
  };

  let app: Awaited<ReturnType<typeof buildApp>> | undefined;
  try {
    ['SPECMILL_REAL_CODEX', 'SPECMILL_REAL_PI', 'SPECMILL_REAL_PI_MODEL'].forEach((key, i) => {
      if (process.env[key]) process.env[overrides[i]] = process.env[key];
    });
    git(root, 'clone', '-q', '--no-local', '--no-tags', '--template=', '--depth=1', '--', upstream, repo);
    git(repo, 'remote', 'remove', 'origin');
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(pin);
    const launchToken = randomUUID();
    app = await buildApp({ port, webDir: join(pkg, 'dist'), dataDir: join(root, 'data'),
      ownerToken: randomUUID(), agentToken: randomUUID(), launchToken });
    await app.listen({ host: '127.0.0.1', port });
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto(origin + '/#start=' + launchToken);
    await page.getByLabel('项目名称').fill('Spring Petclinic');
    await page.getByLabel('项目目录').fill(repo);
    await button('创建项目').click();
    await page.getByLabel('需求标题').fill('宠物名查重忽略两端空白');
    await page.getByLabel('需求描述').fill('登记宠物时输入的空白会漏掉同名宠物。修正 Owner 的名称查询，保留原有查找顺序。');
    await button('创建需求').click();
    await page.getByLabel('要实现什么').fill('改进 Owner.getPet 的两个字符串重载，在查找时按 Java String.strip 语义比较。为每条标准新增 JUnit 测试。');
    await page.getByText('范围与限制', { exact: true }).click();
    await page.getByLabel('范围与限制').fill('只修改 Owner.java 的字符串查找逻辑及 OwnerTests.java。保留原方法签名、实体字段、现有测试和构建设置。String.strip 不涵盖的不换行空格不在范围内。');
    await page.getByLabel('验收标准').fill(criteria.join('\n'));
    await run('确认需求，进入开发', 'confirm');
    const red = await develop('pi', tests, main, [
      '这是测试先行的第一轮。只追加三个 @Test void 方法，每条标准一个，方法名前缀依次为 s001v1c1_、s001v1c2_、s001v1c3_。不要修改导入或原有代码。不要为了通过而迎合当前错误实现。',
      '只使用已有的 assertEquals、assertTrue（总共至少十个断言），new Owner()、new Pet()、setName、setId、addPet、getPet、getName。只用 owner、pet、saved、fresh、other、unnamed、blank 作变量名。不要注释、辅助方法、注解参数或消息。',
      '第一条同时测试查询和保存名两端有不同空白（含全角）、大小写、内部双空格不会被折叠及原名保留。第二条先添加新宠物再添加 setId(1) 的同名宠物，查询和两个名字各使用不同的两端空白。分别断言默认、false、true 三种查询的返回实例。',
      '第三条按顺序添加名字为 null、全空白、有正常名字的三只宠物。断言查询 null（显式转 String）、与第二只名字完全相同的全空白、以及不存在的名字，均返回 null。最后断言按第三只的名字查得到该实例，证明跳过空名字后继续查找。每组应能复现旧行为缺陷。',
      '用制表符缩进，空行不含缩进，保留原代码风格，每个方法之间空一行，类结束大括号前空一行，每行不超过 100 个字符。'
    ].join('\n'));
    const first = red.rounds[0], original = first.tests[0];
    await expect(button('返修失败用例')).toBeVisible();
    await expect(page.getByText('3 个用例失败', { exact: true })).toBeVisible();
    await expect(button('运行测试')).toHaveCount(0);
    await expect(button('重新测试')).toBeVisible();
    await capture('failed');
    await page.setViewportSize({ width: 375, height: 812 });
    await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 375);
    await capture('failed-mobile');
    await page.setViewportSize({ width: 1440, height: 960 });
    await button('重新测试').click();
    await expect(button('运行测试')).toBeDisabled();
    await expect(page.getByLabel(/我信任/)).not.toBeChecked();
    expect(red.stage).toBe('test');
    expect(original).toMatchObject({ source: 'runner', command: 'mvn test', passed: false, target: first.target });
    const failed = original.report!.cases!.filter(c => c.status === 'failed');
    expect(original.report).toMatchObject({ passed: 80, failed: 3, skipped: 4 });
    expect(failed).toHaveLength(3);
    expect(failed.every(c => c.suite?.endsWith('.OwnerTests') && /^s001v1c[123]_/.test(c.name))).toBe(true);
    expect(original.report!.cases!).toHaveLength(87);
    expect(first.evidence ?? []).toEqual([]);
    expect(git(repo, 'status', '--porcelain')).toBe('');
    await button('返修失败用例').click();
    const reason = await page.getByLabel('需要修正什么').inputValue();
    for (const item of failed) expect(reason).toContain(item.name);
    expect(reason.match(/OwnerTests/g)).toHaveLength(1);
    expect(reason).not.toMatch(/Tests run:|\\target\\|\[ERROR\]/);
    await capture('handoff');
    await run('退回开发', 'return');
    await page.reload();
    const green = await develop('codex', main, tests, [
      '仅修改 public Pet getPet(String name, boolean ignoreNew) 的方法体。单参数委托已存在，无需改动。保持其他行逐字不变。修复全部三条标准，绝不修改测试。',
      '仅用 String.strip、isBlank、equalsIgnoreCase，现有 for 循环和 Pet 的 getName、isNew、getPets 访问。允许的新增变量名为 searchName 和 compName。保留制表符缩进及原有格式，不加注释，不更改 import。'
    ].join('\n'));
    const repaired = green.rounds[1], verified = repaired.tests[0];
    expect(repaired.parent).toBe(first.target);
    expect(repaired.reason).toBe(reason);
    expect(verified).toMatchObject({ target: repaired.target, source: 'runner', command: 'mvn test', passed: true,
      report: { passed: 83, failed: 0, skipped: 4 } });
    expect(green.stage).toBe('test');
    expect(repaired.evidence?.map(e => [e.criterion, e.via])).toEqual([[1, 'case'], [2, 'case'], [3, 'case']]);
    expect(git(repaired.directory!, 'rev-parse', 'HEAD:' + tests)).toBe(git(first.directory!, 'rev-parse', 'HEAD:' + tests));
    for (const c of failed) expect(verified.report!.cases).toContainEqual({ ...c, status: 'passed' });
    await expect(button('核对补测')).toBeVisible();
    await capture('verified');
    await button('核对补测').click();
    await expect(page.getByRole('dialog').getByText('原先失败的 3 个用例已通过')).toBeVisible();
    await capture('retest');
    const decided = await run('确认补测已解决', 'resolveFailure');
    expect(decided.stage).toBe('review');
    expect(decided.rounds[1].resolutions).toMatchObject([{ target: repaired.target, failure: '1/1', retest: 1, decision: 'retest' }]);
    await expect(page.getByLabel('评审人 1')).toHaveValue('codex');
    await expect(page.getByLabel('评审人 2')).toHaveValue('pi');
    let reviewed = await run('发起并行评审', 'review');
    if (reviewed.rounds[1].review?.state === 'disputed') {
      await page.getByLabel('补充讨论依据').fill('请核对完整差异和三条验收标准，独立列出所有仍需修改的问题编号。');
      reviewed = await run('再次核对意见', 'discuss');
    }
    expect(reviewed.rounds[1].review).toMatchObject({ state: 'approved', target: repaired.target });
    await expect(button('确认交付')).toBeEnabled();
    await expect(page.getByText('已处理 1 次测试失败', { exact: true })).toBeVisible();
    await capture('accept');
    const accepted = await run('确认交付', 'accept');
    expect(accepted.stage).toBe('done');
    expect(accepted.rounds[1].publication?.mode).toBe('add');
    expect(accepted.events.flatMap(e => e.run ? [e.run.executor] : []).slice(0, 2)).toEqual(['pi', 'codex']);
    expect(accepted.events.filter(e => e.run).length).toBeGreaterThanOrEqual(6);
    expect(git(repo, 'status', '--porcelain')).toBe('');
    await button('应用到项目').click();
    const applied = await run('确认写入', 'apply');
    expect(applied.applied).toBe(true);
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(pin);
    expect(git(repo, 'diff', '--name-only').split('\n')).toEqual([main, tests]);
    expect(git(repo, 'diff', '--cached', '--name-only')).toBe('');
    for (const file of [main, tests]) {
      expect(await readFile(join(repo, file))).toEqual(await readFile(join(repaired.directory!, file)));
    }
    expect(applied.documents['07-交付.md']).toContain('已关联 3/3');
    expect(applied.documents['04-测试.md']).toContain('补测已解决');
    await capture('delivery');
    git(repo, 'add', '--', main, tests);
    git(repo, 'commit', '-qm', 'Verify Petclinic delivery in disposable checkout');
    await button('查看项目规格').click();
    await expect(page.getByText('交付文件一致', { exact: true })).toBeVisible();
    await capture('matched');
    if (process.env.SPECMILL_STUDIO_CAPTURES) {
      await writeFile(join(process.env.SPECMILL_STUDIO_CAPTURES, 'petclinic.patch'),
        git(repo, 'diff', '--no-ext-diff', '--full-index', pin, 'HEAD', '--', main, tests) + '\n');
    }
    expect(errors).toEqual([]);
  } catch (error) {
    await capture('diagnostic').catch(() => {});
    throw error;
  } finally {
    await app?.close();
    overrides.forEach((key, i) => { if (previous[i]) process.env[key] = previous[i]; else delete process.env[key]; });
    if (dirname(root) === await realpath(tmpdir()) && root === await realpath(root) && root.startsWith(join(await realpath(tmpdir()), 'specmill-pet-'))) {
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  }
});
