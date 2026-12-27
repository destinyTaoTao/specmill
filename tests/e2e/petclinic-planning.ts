import { expect } from '@playwright/test';
import type { Round, TaskPlan } from '../../src/shared/studio.js';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { accents, criteria, edges, forms, git, hyphen, inspect, lines, lookup, main, mvc, owner, pin, required, source,
  spaces, tests, validator } from './petclinic-fixture.js';

export const history = [...criteria, spaces, accents, ...forms, lookup, ...required, edges, hyphen, ...lines];
export const keys = [1, 1, 1, 2, 3, 4, 4, 4, 2, 3, 3, 2, 3, 4, 4];
export const controller = 'src/main/java/' + owner + 'PetController.java';

const sorted = (files: string[]) => [...files].sort();
// All other editable paths stay forbidden. Read-only domain references can
// include the public sample's Pet and BaseEntity definitions, for example.
const domainSource = /^src\/(main|test)\/java\/org\/springframework\/samples\/petclinic\/(owner|model)\/[A-Za-z]+\.java$/;
export const testFile = (file: string) => file === tests || file === mvc;
export const scope = (tasks: TaskPlan[]) => tasks.map(t => ({ worker: t.worker, files: t.files,
  context: t.context ?? [], inputs: t.inputs ?? [], checks: t.checks ?? [] }));

export function checkScope(tasks: TaskPlan[], files: string[], numbers: number[]) {
  expect(sorted(tasks.flatMap(t => t.files))).toEqual(sorted(files));
  expect(tasks.every(t => (t.worker === 'codex' || t.worker === 'pi') &&
    (t.context ?? []).every(p => domainSource.test(p)) && (t.inputs ?? []).every(p => files.includes(p)))).toBe(true);
  expect([...new Set(tasks.flatMap(t => t.checks ?? []))].sort((a, b) => a - b)).toEqual(numbers);
}

export function checkInputs(dev: Round) {
  for (const task of dev.tasks) {
    expect(task.status).toBe('done');
    const dir = task.directory!;
    if (!task.inputs?.length) expect(task.start).toBe(dev.parent);
    else {
      expect(git(dir, 'rev-parse', task.start + '^')).toBe(dev.parent);
      expect(git(dir, 'diff', '--name-only', dev.parent, task.start!).split('\n')).toEqual(sorted(task.inputs));
      for (const path of task.inputs) {
        const producer = dev.tasks.find(t => t.files.includes(path))!;
        expect(git(dir, 'rev-parse', task.start + ':' + path)).toBe(git(dir, 'rev-parse', producer.commit + ':' + path));
      }
    }
    expect(git(dir, 'diff', '--name-only', task.start!, task.commit!).split('\n')).toEqual(sorted(task.files));
  }
}

// Keep quoted text and individual tokens intact when wrapping long calls.
const tokens = (s: string) => s.match(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[\w$]+|\S/g);

// Only for a manual task in the disposable, inspected Petclinic checkout.
// The normal Maven validation and all tests must run again on the new commit.
export function formatTrial(dir: string, files: string[]) {
  const windows = process.platform === 'win32';
  const args = ['-o', '-B', '-ntp', 'spring-javaformat:apply'];
  execFileSync(windows ? 'cmd.exe' : 'mvn', windows ? ['/d', '/c', 'mvn.cmd', ...args] : args,
    { cwd: dir, windowsHide: true, timeout: 120000, stdio: 'pipe' });
  expect(git(dir, 'diff', '--name-only').split('\n')).toEqual([...files].sort());
  for (const file of files) {
    expect(tokens(readFileSync(join(dir, file), 'utf8'))).toEqual(tokens(source(dir, 'HEAD', file)));
  }
}

export function audit(repo: string) {
  expect(git(repo, 'rev-parse', 'HEAD~9')).toBe(pin);
  expect(git(repo, 'rev-parse', 'HEAD~3^{tree}')).toBe('f81511b64ca6ea13537c0354dac344c47c2eeebc');
  expect(git(repo, 'rev-parse', 'HEAD~2^{tree}')).toBe('cf1fb0b61fd02296405bff5192c3a0d7b10058fe');
  expect(git(repo, 'rev-parse', 'HEAD~1^{tree}')).toBe('513cd6646097d25c5b3f2ed3d1b40a1ba18d5ee6');
  expect(git(repo, 'rev-parse', 'HEAD^{tree}')).toBe('d641e3acd3dc3631ac4b2071b7ddf9a7fe738140');
  expect(git(repo, 'diff', '--no-renames', '--name-only', pin, 'HEAD').split('\n')).toEqual([main, validator, tests, mvc].sort());
  expect(git(repo, 'status', '--porcelain')).toBe('');
}

// Keep these inputs on the requirement, shared by planner, implementer and
// reviewer. The owner does not have to author separate task descriptions.
export const style = '遵守项目的 Spring Java Format。只改相关行，保留已有方法、注释和导入，制表符缩进，空行无空格。' +
  '新测试仅在对应测试类末尾追加，每条新增标准一个独立的 @Test void 方法，前缀取对应 javaMarkers，方法之间及类结束前留空行。' +
  '所有特殊字符用 Java 反斜线转义，包括全角字母、数字和短横线，例如全角小写 t 写成 \\uFF54。保留原断言。';
export const unit = '查询测试只用 Owner、Pet、new、setName、getName、addPet、getPet、assertEquals 和变量 owner、pet、other。';
const form = '表单测试沿用已有 s004v1c14_ 新增和 s004v1c15_ 编辑的 MockMvc 请求、status 和 view 断言及换行缩进。' +
  '只按要求更换 id、name 和 attributeHasFieldErrorCode 的错误码。';

export const width = {
  title: '宠物名查询与表单防重兼容全角英数',
  scope: '仅涉及 Owner.java、OwnerTests.java、PetControllerTests.java。比较时先在 stripName 里做宽度折叠，再做原有 NFC。' +
    '只转换全角数字、大小写英文字母，分别限 U+FF10–FF19、FF21–FF3A、FF41–FF5A，码值减 0xFEE0。' +
    '不要用 NFKC。保留原 substring 与 replace 表达式，存入 String value。再用 StringBuilder 和 char 循环遍历 value，' +
    '分别以三个 boolean 局部变量表示这三段，避免长行。' +
    '不改变存储内容。' + style + unit + form,
  checks: [
    'Owner.getPet 双向查到全角英数混写的名字。存储全角字母加数字可用小写半角查到，另一条反向也查到，两个原名保持原样。四个以上断言。',
    'PetController 新增名字 ＰＥＴＴＹ，命中已存在的 petty，报 name.duplicate 并留在表单。',
    'PetController 编辑第二只宠物（TEST_PET_ID + 1）为全角小写 ｐｅｔｔｙ，命中第一只，报 name.duplicate 并留在表单。',
  ],
};
export const edit = {
  title: '宠物名编辑防重不能受列表顺序影响',
  scope: '先解决名字已绑定到当前实体时的自匹配。只涉及 Owner、PetController 和 PetControllerTests，各自需要独立核对。' +
    'Owner 增加包可见重载 Pet getPet(String name, boolean ignoreNew, Integer excludedId)。现有双参数方法委托并传 null。' +
    '沿用原查找逻辑，在循环最前面按非空 excludedId.equals(pet.getId()) 跳过自身。' +
    'PetController 的 processUpdateForm 使用本轮重载并传 pet.getId()，只改这一处调用。' +
    '表单测试根据本轮新接口及控制器行为编写。保留同名自编辑的正常流程和已有用例。' + style + form,
  checks: [
    '编辑列表第一只宠物（TEST_PET_ID）为 doggy，排除当前 id 后能发现第二只同名宠物，报 name.duplicate 并留在表单。',
    '编辑第一只宠物（TEST_PET_ID）为全角大写 ＤＯＧＧＹ，也命中后面的 doggy，报 name.duplicate 并留在表单。',
  ],
};
export const tab = {
  title: '宠物名表单阻止粘贴的制表符',
  scope: 'PetValidator 中必填、长度、原换行校验之后追加独立的 else if 检查 name.contains("\\t")，' +
    '用 errors.rejectValue("name", "invalid", "Name must not contain a tab")。' +
    '由 PetControllerTests 对照本轮校验结果，覆盖新增和编辑，其他行为保持原样。' + style + form,
  checks: [
    '新增宠物时名字 Neo 与 Kit 之间含一个横向制表符，报 name.invalid，留在表单。',
    '编辑宠物时名字 Sam 与 Cat 之间含一个横向制表符，同样报 name.invalid，留在表单。',
  ],
};
export const paste = {
  title: '宠物名粘贴兼容全角连字符并拒绝隐藏换行',
  scope: '仅涉及 Owner.java、PetValidator.java、OwnerTests.java 和 PetControllerTests.java。' +
    '查询仅在不换行连字符替换后再调用一次字符重载 replace 将 U+FF0D 归一为短横线，保留其他标点。' +
    '表单在原换行条件中按序补充 U+0085 和 U+000B，仍用 name.contains 和原有错误，保持现有校验顺序。' +
    '长条件在第一个超长的 || 前换行，双制表符续行。' + style + unit + form,
  checks: [
    'Owner.getPet 双向匹配名字内部全角减号 U+FF0D 与普通短横线。两个宠物分别存不同名字，核对两次查询及两份原文。',
    'PetController 新增 Neo 与 Kit 之间含 U+0085 的名字，PetValidator 报 name.invalid，留在表单。',
    'PetController 编辑 Neo 与 Kit 之间含 U+000B 的名字，PetValidator 报 name.invalid，留在表单。',
  ],
};

// A worker may finish the frozen requirement despite the staged instruction.
// Recognize exactly those two edits before running anything in the checkout.
export function pasteStep(before: string, after: string) {
  const end = 'name.contains("\\u2029")';
  if (!before.includes(end)) return;
  const partial = end + ' || name.contains("\\u0085")';
  const complete = partial + ' || name.contains("\\u000B")';
  const actual = tokens(after);
  if (isDeepStrictEqual(actual, tokens(before.replace(end, partial)))) return 'partial';
  if (isDeepStrictEqual(actual, tokens(before.replace(end, complete)))) return 'complete';
}

// Inspect literal arguments after the existing Java source allowlist. A wide
// character in a method name or in a getName assertion alone proves nothing.
export function widthExamples(code: string, kind: 'alphanumeric' | 'hyphen') {
  const names: string[] = [], queries: string[] = [];
  for (const [, method, raw] of code.matchAll(/\.(setName|getPet)\s*\(\s*"((?:[^"\\\r\n]|\\u[\da-fA-F]{4})+)"\s*\)/g)) {
    const value = raw.replace(/\\u([fF]{2}[\da-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    (method === 'setName' ? names : queries).push(value.toLowerCase());
  }
  const paired = (wide: string[], plain: string[]) => wide.some(value => {
    if (kind === 'hyphen') return value.includes('－') && plain.includes(value.replaceAll('－', '-'));
    return /[ａ-ｚ]/.test(value) && /[０-９]/.test(value) &&
      plain.includes(value.replace(/[ａ-ｚ０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0)));
  });
  return paired(names, queries) && paired(queries, names);
}

// Compare against inspected code before authorizing the Maven build. Ignore
// formatting at this gate only. Petclinic's own formatter still runs in Maven.
export function checkChange(dir: string, base: string, file: string, ids: string[]) {
  expect(git(dir, 'diff', '--no-renames', '--summary', base, 'HEAD')).toBe('');
  const before = source(dir, base, file), after = source(dir, 'HEAD', file);
  if (file === tests || file === mvc) {
    inspect(dir, base, file, ids);
    const fresh = after.slice(before.lastIndexOf('}'));
    if (file === tests) {
      expect(fresh.match(/assertEquals\(/g)!.length).toBeGreaterThanOrEqual(4);
      expect(widthExamples(fresh, ids[0].startsWith('s002') ? 'alphanumeric' : 'hyphen')).toBe(true);
    } else {
      const code = ids[0].startsWith('s002') || ids[0].startsWith('s003') ? 'duplicate' : 'invalid';
      expect(fresh.match(/attributeHasFieldErrorCode\("pet", "name", "(duplicate|invalid)"\)/g)).toEqual(
        ids.map(() => 'attributeHasFieldErrorCode("pet", "name", "' + code + '")'));
      expect(fresh.match(/status\(\).isOk\(\)/g)).toHaveLength(ids.length);
      expect(fresh.match(/view\(\).name\("pets\/createOrUpdatePetForm"\)/g)).toHaveLength(ids.length);
    }
    return;
  }
  const same = (expected: string) => expect(tokens(after)).toEqual(tokens(expected));
  if (file === controller) {
    return same(before.replace('owner.getPet(petName, false)', 'owner.getPet(petName, false, pet.getId())'));
  }
  if (file === validator) {
    if (ids[0]?.startsWith('s004')) {
      const end = '// type validation';
      return same(before.replace(end, 'else if (name.contains("\\t")) {' +
        'errors.rejectValue("name", "invalid", "Name must not contain a tab"); } ' + end));
    }
    const step = pasteStep(before, after);
    if (ids[0]?.startsWith('s005')) expect(step).toBeDefined();
    else expect(step).toBe('complete');
    return step;
  }
  expect(file).toBe(main);
  if (ids[0].startsWith('s003')) {
    const signature = 'public Pet getPet(String name, boolean ignoreNew) {';
    const loop = 'for (Pet pet : getPets()) {';
    const index = before.indexOf(loop, before.indexOf(signature)) + loop.length;
    return same(before.slice(0, index).replace(signature, signature + 'return getPet(name, ignoreNew, null); }' +
      'Pet getPet(String name, boolean ignoreNew, Integer excludedId) {') +
      'if (excludedId != null && excludedId.equals(pet.getId())) { continue; }' + before.slice(index));
  }
  if (ids[0].startsWith('s005')) {
    const fold = ".replace('\\u2011', '-')";
    expect(before).toContain(fold);
    return same(before.replace(fold, fold + ".replace('\\uFF0D', '-')"));
  }
  expect(ids[0]).toMatch(/^s002/);
  const left = before.slice(0, before.indexOf('private static String stripName('));
  const right = before.slice(before.indexOf('static boolean isSpace('));
  expect(after.startsWith(left) && after.endsWith(right)).toBe(true);
  const body = after.slice(left.length, -right.length);
  expect(body.length).toBeLessThan(2300);
  const plain = body.replace(/'\\u(?:2011|[fF]{2}[1-5][0-9a-fA-F])'|'-'/g, '0')
    .replace(/\b0x(?:FF10|FF19|FF21|FF3A|FF41|FF5A|FEE0)\b/gi, '0');
  expect(plain).not.toMatch(/[^\sA-Za-z0-9_.{}(),;:<>+\-!=&|?]/);
  const allowed = new Set(('private static String stripName name int start end length while isSpace charAt return ' +
    'java text Normalizer normalize Form NFC substring replace StringBuilder new for if char boolean else setCharAt append toString').split(' '));
  for (const decl of plain.matchAll(/\b(?:int|char|boolean|String|StringBuilder)\s+([a-z][a-zA-Z0-9]*)\b/g)) allowed.add(decl[1]);
  expect((plain.match(/[A-Za-z_]\w*/g) ?? []).filter(word => !allowed.has(word))).toEqual([]);
}
