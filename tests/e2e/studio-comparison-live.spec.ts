import { expect, test } from '@playwright/test';
import { accents, checkEdit, criteria, forms, git, inspect, main, mvc, pin, source, spaces, tests, validator } from './petclinic-fixture.js';
import { exercisePetclinic } from './petclinic-workbench.js';

const prior = [...criteria, spaces, accents, ...forms];
const lookup = '查询名和存储名两端也忽略零宽空格 U+200B 和 BOM U+FEFF。内部保留这两个字符，不改原名，去掉后为空则不匹配。';
const required = ['新增宠物时，名字只含原有空白、U+200B 和 U+FEFF 时，报 name.required。',
  '编辑宠物时也拒绝这种空名字，报 name.required。'];

// Verify all four local commits against the original public tree. In
// particular, don't run modified build files from a purported 0.7 checkout.
function audit(repo: string) {
  expect(git(repo, 'rev-parse', 'HEAD~4')).toBe(pin);
  const paths = [[main, tests], [main, tests], [main, tests], [validator, mvc]];
  for (const [index, files] of paths.entries()) {
    const rev = 'HEAD~' + (3 - index), base = rev + '^';
    expect(git(repo, 'diff', '--no-renames', '--name-only', base, rev).split('\n')).toEqual(files);
    expect(git(repo, 'diff', '--no-renames', '--summary', base, rev)).toBe('');
    if (!index) {
      checkEdit(repo, main, 'public Pet getPet(String name, boolean ignoreNew) {', rev);
      checkEdit(repo, tests, '', rev);
    } else {
      const ids = index === 3 ? ['s004v1c6_', 's004v1c7_', 's004v1c8_'] : [index === 1 ? 's002v1c4_' : 's003v1c5_'];
      for (const path of files) inspect(repo, base, path, ids, rev);
    }
  }
}

function checkChange(dir: string, base: string, file: string, ids: string[]) {
  if (file === tests || file === mvc) return inspect(dir, base, file, ids);
  const before = source(dir, base, file), after = source(dir, 'HEAD', file);
  if (file === validator) {
    const old = 'name.chars().allMatch(c -> Character.isWhitespace(c) || Character.isSpaceChar(c))';
    expect(before).toContain(old);
    expect(after).toBe(before.replace(old, 'name.chars().allMatch(Owner::isSpace)'));
    return;
  }
  expect(file).toBe(main);
  const start = before.indexOf('private static boolean isSpace(char c) {');
  const end = before.indexOf('\n\t}', start);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  expect(after.startsWith(before.slice(0, start)) && after.endsWith(before.slice(end))).toBe(true);
  const body = after.slice(start, end - before.length).replace(/\s+/g, ' ');
  expect(body).toMatch(/^static boolean isSpace\(int c\) \{ return [A-Za-z0-9.() =|]+;$/);
  expect(body.split('return ')[1].slice(0, -1).split(' || ').sort()).toEqual(
    ['Character.isWhitespace(c)', 'Character.isSpaceChar(c)', 'c == 0x200B', 'c == 0xFEFF'].sort());
}

test('Petclinic: compare new tests on the 0.7 delivery, repair an ineffective check and fix a real form failure', async ({ page }) => {
  test.skip(process.env.SPECMILL_REAL_COMPARISON !== '1', 'Opt in to a public Petclinic checkout, Maven, Codex and Pi.');
  test.setTimeout(3600000);
  const from = process.env.SPECMILL_PETCLINIC_07;
  if (!from) throw new Error('Provide the local 0.7 Petclinic checkout with four deliveries over the upstream pin.');
  await exercisePetclinic(page, { from, depth: 5, port: 43486, initialRevision: 1, audit, inspect: checkChange },
    async ({ repo, first, add, button, capture, deliver, follow, merge, run, verify }) => {
      await page.getByLabel('需求标题').fill('核验已有的宠物名查询和表单校验');
      await button('创建需求').click();
      await page.getByLabel('要实现什么').fill('核对已交付的查询、查重与必填规则及其 JUnit 测试。');
      await page.getByText('范围与限制', { exact: true }).click();
      await page.getByLabel('范围与限制').fill('沿用项目现有规则。已有空白指 Character.isWhitespace 或 Character.isSpaceChar。');
      await page.getByLabel('验收标准').fill(prior.join('\n'));
      await run('确认需求，进入开发', 'confirm');
      await button('核验已有功能').click();
      for (const file of [main, tests, validator, mvc]) await add('核验文件', file);
      await run('准备测试', 'baseline');
      const baseline = (await verify(88)).rounds[0];
      expect(baseline.target).toBe(first);
      expect(baseline.evidence ?? []).toHaveLength(0);
      await expect(button('用旧版验证')).toHaveCount(0);
      await button('核对已有测试').click();
      const cases = baseline.tests[0].report!.cases!;
      for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) {
        const k = n < 4 ? 1 : Math.min(n - 2, 4);
        const prefix = 's00' + k + 'v1c' + n + '_';
        const found = cases.filter(c => c.name.startsWith(prefix) && c.status === 'passed');
        expect(found).toHaveLength(1);
        await page.getByLabel('标准 ' + n + ' 的回归用例').selectOption(String(cases.indexOf(found[0]) + 1));
      }
      await capture('1-pair');
      await run('保存依据', 'linkEvidence');
      await deliver(1, first, 0, 8, []);

      const compare = async (expected: 'same' | 'assertion', count: number, label: string) => {
        const before = git(repo, 'rev-parse', 'HEAD');
        await button('用旧版验证').click();
        await expect(page.getByRole('dialog')).toContainText(before.slice(0, 9));
        await capture(label + '-confirm');
        const item = await run('确认运行旧版', 'compare');
        const round = item.rounds.at(-1)!;
        const comparison = round.comparisons!.at(-1)!;
        expect(comparison).toMatchObject({ base: before, target: round.target, run: 1, otherFailures: 0,
          totals: { passed: round.tests[0].report!.passed - (expected === 'same' ? 0 : count),
            failed: expected === 'same' ? 0 : count, skipped: 4 } });
        expect(comparison.cases.map(c => c.status)).toEqual(Array(count).fill(expected));
        expect(comparison.cases.map(c => c.criterion)).toEqual(count === 1 ? [9] : [10, 11]);
        expect(comparison.decision).toBeUndefined();
        expect(round.tests).toHaveLength(1);
        expect(git(round.directory!, 'rev-parse', comparison.checkout! + '^')).toBe(before);
        expect(git(round.directory!, 'diff', '--name-only', before, comparison.checkout!)).toBe(count === 1 ? tests : mvc);
        expect(git(repo, 'status', '--porcelain')).toBe('');
        const message = expected === 'same' ? '两版都通过' : '旧版断言失败';
        await expect(page.getByRole('status').filter({ hasText: message })).toBeVisible({ timeout: 18000 });
        await expect(page.getByRole('button', { name: '本轮回归 ' + (count === 1 ? '8/8' : '9/9') })).toHaveAttribute('aria-expanded', 'false');
        await capture(label);
        await page.setViewportSize({ width: 375, height: 812 });
        await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 375);
        await capture(label + '-mobile');
        await page.setViewportSize({ width: 1440, height: 960 });
        await page.reload();
        await expect(page.getByRole('status').filter({ hasText: message })).toBeVisible();
        expect(item.documents['NEXT.md']).toContain(message);
        if (expected === 'same') await expect(button('发起并行评审')).toHaveCount(0);
        else await expect(button('发起并行评审')).toBeEnabled();
      };

      await follow(2, '忽略复制到名字两端的零宽字符',
        '只调整 Owner 中字符串查询规则和 OwnerTests。两端还忽略 U+200B 与 U+FEFF，内部保留。包内共享 isSpace(int) 供后续表单复用。表单必填留给下一条需求。',
        prior, [lookup]);
      const id = 's002v1c9_invisibleNameBoundaries';
      const allowed = '不改其他方法或导入。只用 Owner、Pet、new、setName、addPet、getName、getPet、assertEquals。变量用 owner、pet、other、blank。零宽字符在 Java 字符串里用反斜线 u 转义。';
      // The first task deliberately checks preservation only. The original code
      // also satisfies this subset, so a green run must not imply a useful test.
      const weak = await merge([
        { worker: 'codex', file: main, context: [tests], text:
          '只改 isSpace 方法。改为包内可见 static boolean isSpace(int c)，扩展现有返回表达式，以 || 连接原条件及两个新增条件。用大写十六进制数字与 c 比较，c 在 == 左边。保留其它代码。' },
        { worker: 'pi', file: tests, context: [main], text: allowed +
          '本次先只覆盖内部字符不变的场景。在类末尾追加一个 @Test void ' + id + '()，设置名字 A\\u200BB\\uFEFFC，验证相同内部字符可以匹配，ABC 不能匹配，原名不变。只写这三条断言，本轮不测试名字两端。' },
      ], [id]);
      await verify(89);
      await compare('same', 1, '2-no-difference');
      await button('退回开发').click();
      const reason = page.getByLabel('需要修正什么');
      await expect(reason).toHaveValue(new RegExp(id));
      await reason.fill(await reason.inputValue() + '\n现有测试只验证内部字符。请补查询名和存储名两端、全空名字和原名不变。');
      await run('退回开发', 'return');
      const fixed = await merge([{ worker: 'pi', file: tests, context: [main], text: allowed +
        '只在现有 ' + id + ' 方法最后追加断言，不重写任何已有行，不新增方法。用同一个 owner 和新宠物 other，' +
        '名字两端各有 U+200B、U+FEFF 和不换行空格，中间 Rex。查 rex 能匹配，查询带两端混合字符的 REX 也能匹配，检查原名不变。' +
        '再添加新宠物 blank，名字只含 U+200B 与 U+FEFF，按其名字查找要得到 null。' }], [id]);
      expect(fixed.parent).toBe(weak.target);
      const firstTest = source(weak.directory!, 'HEAD', tests);
      expect(source(fixed.directory!, 'HEAD', tests).startsWith(firstTest.slice(0, firstTest.lastIndexOf('\n\t}')))).toBe(true);
      await verify(89);
      await compare('assertion', 1, '2-distinguishes');
      await deliver(2, fixed.target!, 8, 1, [main, tests]);

      await follow(3, '拒绝只含空白和零宽字符的宠物名',
        '只改 PetValidator 名字必填条件和 PetControllerTests。复用 Owner.isSpace(int)，保留原长度限制，不改非空名字及其他校验。',
        [...prior, lookup], required);
      const ids = ['s003v1c10_', 's003v1c11_'];
      const broken = await merge([{ worker: 'pi', file: mvc, context: [validator], text:
        '只在最外层类末尾追加两个独立的 @Test void 方法，throws Exception。方法名前缀依次为 s003v1c10_、s003v1c11_。' +
        '复制已有 s004v1c6 和 s004v1c7 的新增和编辑请求及所有断言，前者 name 改成 "\\u200B\\uFEFF"，后者 name 改成 " \\uFEFF\\u00A0\\u200B "。不动旧方法与导入。' }], ids);
      const red = await verify(89, 2);
      const failures = red.rounds[0].tests[0].report!.cases!.filter(c => c.status === 'failed');
      for (const prefix of ids) expect(failures.some(c => c.name.startsWith(prefix) && c.failureKind === 'assertion')).toBe(true);
      await capture('3-real-failure');
      await button('返修失败用例').click();
      await run('退回开发', 'return');
      const validated = await merge([{ worker: 'codex', file: validator, context: [main, mvc], text:
        '只把 name.chars().allMatch 的 lambda 换成方法引用，复用已有的 Owner.isSpace(int)。保留 null 检查、所有其他校验和原有格式。' }], []);
      expect(validated.parent).toBe(broken.target);
      await verify(91);
      await button('核对补测').click();
      await run('确认补测已解决', 'resolveFailure');
      await compare('assertion', 2, '3-distinguishes');
      await deliver(3, validated.target!, 9, 2, [validator, mvc]);
    });
});
