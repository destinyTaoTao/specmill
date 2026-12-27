import { expect, test } from '@playwright/test';
import { accents, criteria, forms, git, inspect, lookup, main, mvc, pin, required, source, spaces, tests, validator } from './petclinic-fixture.js';
import { exercisePetclinic } from './petclinic-workbench.js';

const previous = [...criteria, spaces, accents, ...forms, lookup, ...required];
const edges = '查询名和存储名两端忽略 U+2060。保留内部 U+2060 和原名，仅有这类空白时查不到。';
const hyphen = '仅在比较宠物名时将不换行连字符 U+2011 与普通连字符等同，双向匹配，不删除连字符，不改存储原文。';
const lines = ['新增宠物时，正常名字中间含 LF 换行应报 name.invalid，留在表单。',
  '编辑宠物时，正常名字中间含 U+2028 行分隔符应报 name.invalid，留在表单。'];
const keys = [1, 1, 1, 2, 3, 4, 4, 4, 2, 3, 3];

// These are the reviewed trees, independent of local author and commit dates.
// In particular no changed build script or Maven configuration is accepted.
function audit(repo: string) {
  expect(git(repo, 'rev-parse', 'HEAD~6')).toBe(pin);
  expect(git(repo, 'rev-parse', 'HEAD~2^{tree}')).toBe('5734be04097ffd74119c2299cb70907ef383723f');
  expect(git(repo, 'rev-parse', 'HEAD~1^{tree}')).toBe('52a20960ebb6740e05113d801ed0741b2c40a667');
  expect(git(repo, 'rev-parse', 'HEAD^{tree}')).toBe('f81511b64ca6ea13537c0354dac344c47c2eeebc');
  expect(git(repo, 'diff', '--no-renames', '--name-only', pin, 'HEAD').split('\n')).toEqual([main, validator, tests, mvc].sort());
  expect(git(repo, 'status', '--porcelain')).toBe('');
}
function checkChange(dir: string, base: string, path: string, ids: string[]) {
  expect(git(dir, 'diff', '--no-renames', '--summary', base, 'HEAD')).toBe('');
  const before = source(dir, base, path), after = source(dir, 'HEAD', path);
  if (path === tests || path === mvc) {
    inspect(dir, base, path, ids);
    const fresh = after.slice(before.lastIndexOf('}'));
    if (path === mvc) {
      expect(fresh).toContain('\\n');
      expect(fresh).toContain('\\u2028');
      expect(fresh.match(/attributeHasFieldErrorCode\("pet", "name", "invalid"\)/g)).toHaveLength(2);
    } else {
      expect(fresh).toContain(ids[0].includes('c12') ? '\\u2060' : '\\u2011');
      expect(fresh.match(/assertEquals\(/g)!.length).toBeGreaterThanOrEqual(4);
    }
    return;
  }
  const compact = (text: string) => text.replace(/\s+/g, ' ');
  if (path === main) {
    if (ids[0].includes('c12')) {
      const end = 'c == 0xFEFF;';
      expect(before).toContain(end);
      expect(compact(after)).toBe(compact(before.replace(end, 'c == 0xFEFF || c == 0x2060;')));
    } else {
      const expression = 'name.substring(start, end)';
      expect(before).toContain(expression);
      expect(compact(after)).toBe(compact(before.replace(expression, expression + ".replace('\\u2011', '-')")));
    }
    return;
  }
  expect(path).toBe(validator);
  const transition = '\n\n\t\t// type validation';
  expect(before).toContain(transition);
  const chars = ids.length ? ['\\r', '\\n'] : ['\\r', '\\n', '\\u2028', '\\u2029'];
  const condition = chars.map(c => 'name.contains("' + c + '")').join(' || ');
  const addition = '\n\t\telse if (' + condition + ') {\n\t\t\terrors.rejectValue("name", "invalid", "Name must fit on one line");\n\t\t}';
  expect(compact(after)).toBe(compact(before.replace(transition, addition + transition)));
}

test('Petclinic: reuse local suggestions over three deliveries and retest a focused implementation repair', async ({ page }) => {
  test.skip(process.env.SPECMILL_REAL_ASSISTANCE !== '1', 'Opt in to a public Petclinic checkout, Maven, Codex and Pi.');
  test.setTimeout(3600000);
  const from = process.env.SPECMILL_PETCLINIC_08;
  if (!from) throw new Error('Provide the inspected Spring Petclinic 0.8 checkout with six local deliveries.');
  await exercisePetclinic(page, { from, depth: 7, port: 43509, initialRevision: 1, audit, inspect: checkChange, useSuggestions: true },
    async ({ repo, first, add, button, capture, deliver, follow, merge, run, verify }) => {
      await page.getByLabel('需求标题').fill('核验已有宠物名查询与表单规则');
      await button('创建需求').click();
      await page.getByText('范围与限制', { exact: true }).click();
      await page.getByLabel('范围与限制').fill('核验现有查找、新增和编辑行为。只核对本次指定的四个文件。');
      await page.getByLabel('验收标准').fill(previous.join('\n'));
      await run('确认需求，进入开发', 'confirm');
      await button('核验已有功能').click();
      for (const file of [main, tests, validator, mvc]) await add('核验文件', file);
      await run('准备测试', 'baseline');
      const baseline = (await verify(91)).rounds[0];
      expect(baseline.target).toBe(first);
      expect(baseline.evidence ?? []).toHaveLength(0);
      await button('核对已有测试').click();
      await expect(button('保存依据')).toBeDisabled();
      await button('按编号填入 11 项').click();
      const cases = baseline.tests[0].report!.cases!;
      for (const [index, key] of keys.entries()) {
        const prefix = 's00' + key + 'v1c' + (index + 1) + '_';
        const found = cases.filter(c => c.status === 'passed' && c.name.startsWith(prefix));
        expect(found).toHaveLength(1);
        expect(found[0].suite).toMatch(index < 5 || index === 8 ? /OwnerTests$/ : /PetControllerTests$/);
        await expect(page.getByLabel('标准 ' + (index + 1) + ' 的回归用例', { exact: true })).toHaveValue(String(cases.indexOf(found[0]) + 1));
      }
      await capture('1-pair');
      const linked = await run('保存依据', 'linkEvidence');
      expect(linked.rounds[0].evidence).toHaveLength(11);
      await deliver(1, first, 0, 11, []);

      async function compare(id: number, target: string, retained: number, added: number, file: string) {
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
        expect(git(round.directory!, 'diff', '--name-only', before, attempt.checkout!)).toBe(file);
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
      const style = '不改原方法、导入和注释。用 Java 字符串里的反斜线 u 转义表示特殊字符。' +
        '仅用 Owner、Pet、new、setName、getName、addPet、getPet、assertEquals 和局部变量 owner、pet、other、blank。';
      await follow(2, '宠物名查询忽略两端的不可见连接符', '仅扩展 Owner 的共享空白判断。保留原有字符和 NFC 逻辑。', previous, [edges],
        '从网页复制名字时可能带有 WORD JOINER。请让 Owner.getPet 对这类边缘字符兼容。');
      const id2 = 's002v1c12_';
      await expect(page.getByText(/同名文件 · Codex/)).toBeVisible();
      const next = await merge([
        { worker: 'codex', file: main, context: [tests], text:
          '只在 isSpace(int c) 返回表达式末尾追加一项 c == 0x2060，十六进制大写字母。保留其他行。' },
        { worker: 'pi', file: tests, context: [main], text:
          '类末尾仅追加一个 @Test void 方法，方法名前缀 s002v1c12_，至少六个 assertEquals。' +
          '测试 U+2060：存储名两端有时能用普通名字查到，查询两端有时能查到普通名字，原名未变，内部字符保留且不可省略，全空时查不到。' + style },
      ], [id2]);
      await verify(92);
      await compare(2, next.target!, 11, 1, tests);
      await deliver(2, next.target!, 11, 1, [main, tests]);

      const firstUpdate = [...previous, edges];
      await follow(3, '宠物名查询兼容不换行连字符', '只调整比较用的字符串，不改变存储、长度限制或其他标点。', firstUpdate, [hyphen]);
      const id3 = 's003v1c13_';
      await expect(page.getByText(/上次交付 · Codex/)).toBeVisible();
      const matched = await merge([
        { worker: 'codex', file: main, context: [tests], text:
          "只改 stripName 的返回表达式，在 substring(start, end) 后、NFC 之前使用 .replace('\\u2011', '-')，使用字符重载和反斜线 u 转义。" },
        { worker: 'pi', file: tests, context: [main], text:
          '类末尾仅追加一个 @Test void 方法，方法名前缀 s003v1c13_。至少四个 assertEquals。' +
          '一个宠物名字内部是 U+2011，另一个名字内部是普通短横线。用不同名字以免互相遮蔽。双向查到，不带短横线查不到，两个名字各自未改。' + style },
      ], [id3]);
      await verify(93);
      await compare(3, matched.target!, 12, 1, tests);
      await deliver(3, matched.target!, 12, 1, [main, tests]);

      // Land CR/LF support first while the independent tests also cover the
      // Unicode requirement. The second run must pass the same unchanged case.
      await follow(4, '宠物名表单不允许名字中间换行',
        '只处理 CR、LF、U+2028 和 U+2029。必填和长度校验优先。新增和编辑共用同一校验，其他规则不变。',
        [...firstUpdate, hyphen], lines, '涉及 PetValidator.java 和 PetControllerTests.java。非空名字必须为单行。');
      await expect(page.getByText(/需求中提到的文件 · Codex/)).toBeVisible();
      const ids = ['s004v1c14_', 's004v1c15_'];
      const message = '拒绝时使用 errors.rejectValue("name", "invalid", "Name must fit on one line")。';
      const partial = await merge([
        { worker: 'codex', file: validator, context: [mvc], text:
          '分步实施。第一轮只在长度检查之后新增 else if 分支，按顺序用 name.contains("\\r") 和 name.contains("\\n") 做或判断。' +
          '本轮仅负责 CR 和 LF。Unicode 分隔符另在下一轮处理，其他代码不改。' + message },
        { worker: 'pi', file: mvc, context: [validator], text:
          '在类末尾只追加两个独立的 @Test void 方法，throws Exception。前缀为 s004v1c14_、s004v1c15_。' +
          '照已有 s003v1c10 和 s003v1c11 的新增、编辑请求与断言，名字改成 "Neo\\nKit" 和 "Neo\\u2028Kit"（使用 Java 转义）。' +
          '错误码均为 invalid。保留 status 和 view 断言，其他方法和 import 不动。' },
      ], ids);
      const red = await verify(94, 1);
      const failures = red.rounds[0].tests[0].report!.cases!.filter(c => c.status === 'failed');
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatchObject({ failureKind: 'assertion', name: expect.stringMatching(/^s004v1c15_/) });
      await capture('4-failed');
      await button('返修失败用例').click();
      await expect(page.getByLabel('需要修正什么')).toHaveValue(/s004v1c15_/);
      await run('退回开发', 'return');
      const fixed = await merge([{ worker: 'codex', file: validator, context: [mvc], text:
        '完成第二步。保留已有 CR 和 LF 检查，仅在其后按顺序追加两个或条件，使用 name.contains("\\u2028") 和 name.contains("\\u2029")。' +
        '使用反斜线 u 转义，复用已有错误处理。' }], []);
      expect(fixed.parent).toBe(partial.target);
      expect(source(fixed.directory!, 'HEAD', mvc)).toBe(source(partial.directory!, 'HEAD', mvc));
      await verify(95);
      await button('核对补测').click();
      const resolved = await run('确认补测已解决', 'resolveFailure');
      expect(resolved.rounds.at(-1)?.resolutions).toMatchObject([{ decision: 'retest', target: fixed.target }]);
      await compare(4, fixed.target!, 13, 2, mvc);
      await deliver(4, fixed.target!, 13, 2, [validator, mvc]);
      expect(git(repo, 'rev-parse', 'HEAD~3')).toBe(first);
      expect(git(repo, 'diff', '--no-renames', '--name-only', first, 'HEAD').split('\n')).toEqual([main, validator, mvc, tests].sort());
      git(repo, 'diff', '--check', first, 'HEAD');
    });
});
