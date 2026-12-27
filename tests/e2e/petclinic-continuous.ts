import { expect } from '@playwright/test';
import { sameJavaTokens } from '../../src/server/studio/java-format.js';
import { git, inspect, main, mvc, pin, source, tests, validator } from './petclinic-fixture.js';
import { controller, edit, history, keys, paste, style, tab, testFile, unit, width } from './petclinic-planning.js';

export const original = [...history, ...width.checks, ...edit.checks, ...tab.checks, ...paste.checks];
export const tickets = [...keys, 2, 2, 2, 3, 3, 4, 4, 5, 5, 5];
export const imported = [main, tests, validator, mvc, controller];
const trees = [
  '750d5e01afc40d57bbefb88df6b5670ab934dc70', 'e122bd6def8f46a4ad03d72da5514d35738371c8',
  'bd0e15a760e45cdceaead00bf5af970d81c4640e', '7372d1f5f93d51af28a7a5619fb6bb009de545ce',
  'd641e3acd3dc3631ac4b2071b7ddf9a7fe738140',
];
export function audit(repo: string) {
  expect(git(repo, 'rev-parse', 'HEAD~13')).toBe(pin);
  for (const [i, tree] of trees.entries()) expect(git(repo, 'rev-parse', 'HEAD~' + i + '^{tree}')).toBe(tree);
  expect(git(repo, 'diff', '--no-renames', '--name-only', pin, 'HEAD').split('\n')).toEqual([...imported].sort());
  expect(git(repo, 'status', '--porcelain')).toBe('');
  expect(git(repo, 'remote')).toBe('');
}

const form = '表单用例沿用 s005v1c24_ 新增和 s005v1c25_ 编辑的 MockMvc 请求、status 和 view 断言。' +
  '只替换名字、错误码和方法名。每条标准一个方法，只发一个请求。';
const invisible = '宠物名中的软连字符 U+00AD';
export const changes = [
  {
    title: '宠物名查询与新增防重忽略软连字符',
    files: [main, tests, mvc], checks: [
      'Owner.getPet 双向忽略名字内的 U+00AD。存 Mi\\u00ADLo 用 milo 查询，存 Luna 用 Lu\\u00ADna 查询。查到各自宠物，核对两个原名均保留。共 4 个 assertEquals。',
      'PetController 新增名字 pe\\u00ADtty，命中已有的 petty，报 name.duplicate 并留在表单。',
    ],
    scope: '仅涉及 Owner.java、OwnerTests.java 和 PetControllerTests.java。' + invisible +
      '只在比较时去掉。只在 stripName 方法开头、int start 之前添加 name = name.replace("\\u00AD", ""); ' +
      '原来的首尾处理、宽度和重音规则均保留。' + style + unit + form,
  },
  {
    title: '宠物名新增和编辑拒绝只有软连字符的空名字',
    files: [validator, mvc], checks: [
      '新增宠物时名字只有一个 U+00AD，报 name.required，留在表单。',
      '编辑宠物时名字为 U+200B、U+00AD、U+FEFF 三个字符，报 name.required，留在表单。',
    ],
    scope: '仅涉及 PetValidator 与 PetControllerTests。由 Codex 实现，Pi 依据本轮实现补自动化测试，各自负责两条新增标准。' +
      invisible + '在判空时也要忽略。只把 name.chars() 替换为 name.replace("\\u00AD", "").chars()，' +
      '保留原有空值短路、长度限制和其他校验。' + style + form,
  },
  {
    title: '宠物名粘贴兼容 Unicode 连字符，拦截双向覆盖符',
    files: [main, validator, tests, mvc], checks: [
      'Owner.getPet 双向等价匹配 U+2010 和普通短横线。存 Mi\\u2010Lo 用 Mi-Lo 查，存 Bu-ddy 用 Bu\\u2010ddy 查，核对两份原名。Mi\\u2212Lo 查不到，用 assertEquals(null, ...) 核对。共 5 个 assertEquals。',
      'PetController 新增 Neo 与 Kit 间含 U+202D 的名字，PetValidator 报 name.invalid，留在表单。',
      'PetController 编辑 Neo 与 Kit 间含 U+202E 的名字，PetValidator 报 name.invalid，留在表单。',
    ],
    scope: '只涉及 Owner.java、OwnerTests.java、PetValidator.java 和 PetControllerTests.java。' +
      '查询仅在现有 U+FF0D 替换后再链式调用一次字符重载 replace 把 U+2010 转成普通短横线，保留数学减号 U+2212。' +
      '校验器在制表符校验之后加独立 else if，条件按序为 name.contains("\\u202D") || name.contains("\\u202E")，' +
      '共用 errors.rejectValue("name", "invalid", "Name must not contain a directional override");。' +
      '要保留原来的空值与长度优先级。' + style + unit + form,
  },
];

// The first validator task deliberately delivers a subset. The tests and
// frozen requirement stay complete. There is no synthetic test reply.
export const partial = '当前是分步实现的第一步。只交付标准 31，在制表符之后追加独立的 else if (name.contains("\\u202D"))，' +
  '使用需求指定的错误信息。标准 32 只在下一轮返修时交付。当前条件只允许一个 contains，不要加 || 或注释。';
export const unformatted = '追加标准 31 和 32 两个完整的 MockMvc 用例，即使收到的校验器只实现一项，也要按完整需求断言。' +
  '为了验证项目的格式检查和恢复，每个新增用例的 mockMvc.perform 到最后一个 andExpect 先放在同一长行。只对新增用例这样排版，其他行保持原样。';

function canonical(code: string) {
  return code.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => '\\u' + hex.toUpperCase());
}

export function checkChange(dir: string, base: string, file: string, ids: string[]) {
  const before = source(dir, base, file), after = source(dir, 'HEAD', file);
  if (testFile(file)) {
    inspect(dir, base, file, ids, 'HEAD', true);
    const fresh = canonical(after.slice(before.lastIndexOf('}'))).replace(/[ \t\r\n]/g, '');
    if (file === tests) {
      const soft = ids[0].startsWith('s002');
      for (const value of soft ? ['Mi\\u00ADLo', 'milo', 'Luna', 'Lu\\u00ADna'] :
        ['Mi\\u2010Lo', 'Mi-Lo', 'Bu-ddy', 'Bu\\u2010ddy', 'Mi\\u2212Lo']) expect(fresh).toContain('"' + value + '"');
      expect(fresh.match(/assertEquals\(/g)).toHaveLength(soft ? 4 : 5);
      expect(fresh.match(/\.getName\(\)/g)).toHaveLength(2);
    } else {
      const fields: Record<string, [string, string]> = {
        s002v1c27_: ['pe\\u00ADtty', 'duplicate'], s003v1c28_: ['\\u00AD', 'required'],
        s003v1c29_: ['\\u200B\\u00AD\\uFEFF', 'required'], s004v1c31_: ['Neo\\u202DKit', 'invalid'],
        s004v1c32_: ['Neo\\u202EKit', 'invalid'],
      };
      expect(fresh.match(/mockMvc\.perform\(post\(/g)).toHaveLength(ids.length);
      for (const id of ids) {
        const [name, error] = fields[id];
        const method = fresh.split('void' + id)[1].split('@Test')[0];
        expect(method).toContain('.param("name","' + name + '")');
        expect(method).toContain('attributeHasFieldErrorCode("pet","name","' + error + '")');
        expect(method).toContain(/c(29|32)_/.test(id) ? '/pets/{petId}/edit' : '/pets/new');
        expect(method).toContain('status().isOk()');
        expect(method).toContain('view().name("pets/createOrUpdatePetForm")');
      }
    }
    return;
  }
  // Only a fixed change to the named method is allowed for production files.
  const same = (expected: string) => sameJavaTokens(canonical(expected), canonical(after));
  if (file === main) {
    const next = ids[0].startsWith('s002') ?
      before.replace('int start = 0;', 'name = name.replace("\\u00AD", ""); int start = 0;') :
      before.replace(".replace('\\uFF0D', '-')", ".replace('\\uFF0D', '-').replace('\\u2010', '-')");
    expect(same(next)).toBe(true);
  } else {
    expect(file).toBe(validator);
    if (ids[0].startsWith('s003')) {
      expect(same(before.replace('name.chars()', 'name.replace("\\u00AD", "").chars()'))).toBe(true);
    } else {
      const update = (part: string) => before.replace('// type validation', 'else if (name.contains("\\u202D")' + part +
        ') { errors.rejectValue("name", "invalid", "Name must not contain a directional override"); } // type validation');
      if (same(update(''))) return 'partial';
      expect(same(update(' || name.contains("\\u202E")'))).toBe(true);
    }
  }
}
