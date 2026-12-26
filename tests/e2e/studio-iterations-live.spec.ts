import { expect, test } from '@playwright/test';
import { checkEdit, criteria, git, main, pin, tests, validator, mvc, spaces, accents, forms, inspect, source } from './petclinic-fixture.js';
import { exercisePetclinic } from './petclinic-workbench.js';

const method = 'public Pet getPet(String name, boolean ignoreNew) {';
const assertions = '仅在类的最后一个右花括号前追加指定 @Test void 方法，不改导入。只用 new Owner()、new Pet()、setName、addPet、getPet、getName 及已有 assertEquals、assertTrue。变量用 owner、pet、other、blank。每行少于 100 字符。';
const testTask = (text: string) => ({ worker: 'pi' as const, file: tests, context: [main], text: assertions + text });
const implement = (text: string) => ({ worker: 'codex' as const, file: main, context: [tests], text });

test('Petclinic: adopt the 0.6 delivery, reuse its cases and verify three successive changes', async ({ page }) => {
  test.skip(process.env.SPECMILL_REAL_ITERATIONS !== '1', 'Opt in to a public Petclinic checkout, Maven, Codex and Pi.');
  test.setTimeout(3600000);
  const from = process.env.SPECMILL_PETCLINIC_BASE;
  if (!from) throw new Error('Provide the 0.6 Petclinic checkout with only the two delivered files committed over the pin.');
  await exercisePetclinic(page, { from, depth: 2, port: 43465, initialRevision: 2, inspect, audit(repo, first) {
    expect(git(repo, 'rev-parse', 'HEAD^')).toBe(pin);
    expect(git(repo, 'diff', '--name-only', '--no-renames', pin, first).split('\n')).toEqual([main, tests]);
    expect(git(repo, 'diff', '--summary', pin, first)).toBe('');
    checkEdit(repo, main, method);
    checkEdit(repo, tests, '');
  } }, async ({ first, add, button, capture, deliver, follow, merge, run, verify }) => {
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
  });
});
