import { expect } from '@playwright/test';
import { sameJavaTokens } from '../../src/server/studio/java-format.js';
import { git, inspect, main, mvc, pin, source, tests, validator } from './petclinic-fixture.js';
import { style, testFile, unit } from './petclinic-planning.js';
import { changes as previous, imported, original as earlier, tickets as keys } from './petclinic-continuous.js';

export const original = [...earlier, ...previous.flatMap(c => c.checks)];
export const tickets = [...keys, 2, 2, 3, 3, 4, 4, 4];
export function audit(repo: string) {
  expect(git(repo, 'rev-parse', 'HEAD~16')).toBe(pin);
  const trees = ['625810cac6c4ada4940f10243a5d6eefca97c992', '367f08d10e62c8059f8744129743bd32fa04c542',
    '52ae556a885dd5e83d4c0afe1dcc1ff98cc8d65a', '750d5e01afc40d57bbefb88df6b5670ab934dc70'];
  for (const [i, tree] of trees.entries()) expect(git(repo, 'rev-parse', 'HEAD~' + i + '^{tree}')).toBe(tree);
  expect(git(repo, 'diff', '--no-renames', '--name-only', pin, 'HEAD').split('\n')).toEqual([...imported].sort());
  expect(git(repo, 'status', '--porcelain')).toBe('');
  expect(git(repo, 'remote')).toBe('');
}

const form = '表单用例按 s004v1c31_ 新增和 s004v1c32_ 编辑的 MockMvc 请求、status 和 view 断言。' +
  '保留 type、birthDate 和 URL，只替换名字、错误码和方法名。每条标准一个方法，每个方法只发一个请求。';
const lookupGuide = unit + '查询用例只建一个 owner 和两只宠物 pet、other，按标准顺序存入这两个名字。' +
  '最后直接在同一个 owner 上 assertEquals(null, owner.getPet(给定的查询名))，不要另建对象或反过来存入查询名。';
const marks = '在已有去掉软连字符的 replace 调用后依次追加 .replace("\\u200E", "").replace("\\u200F", "")，保留既有规则。';
export const changes = [
  {
    title: '宠物名查询和表单防重兼容复制的方向标记',
    files: [main, tests, mvc], checks: [
      'Owner.getPet 忽略左右方向标记。存 Mi\\u200ELo 用 milo 查，存 Luna 用 Lu\\u200Fna 查；核对两份原名。Mi\\u2060Lo 查不到，内部 U+2060 保留。共 5 个 assertEquals，最后一个用 null。',
      'PetController 新增名字 pe\\u200Etty，命中已有的 petty，报 name.duplicate 并留在表单。',
      'PetController 编辑另一只宠物（TEST_PET_ID + 1），名字 p\\u00ADe\\u200Ftty 与 petty 重复，报 name.duplicate 并留在表单。',
    ],
    scope: '仅涉及 Owner.java、OwnerTests.java 和 PetControllerTests.java。查询只改 stripName 的一处，' + marks +
      '只比较时去除，存储名原样保留。' + style + lookupGuide + form + '编辑防重改用 s002v1c18_ 的请求及 ID。',
  },
  {
    title: '宠物名新增和编辑判空忽略方向标记及软连字符',
    files: [validator, mvc], checks: [
      '新增宠物名字仅有一个 U+200E，报 name.required，留在表单。',
      '编辑宠物名字为 U+200B、U+200F、U+00AD、U+FEFF 连续四个字符，报 name.required，留在表单。',
    ],
    scope: '只涉及 PetValidator 与 PetControllerTests。由 Codex 实现，Pi 参考本轮实现补测试，两人都负责两条新增标准。' +
      '只改判空，' + marks + '保留原有 null 短路和按原始长度校验的顺序。' + style + form,
  },
  {
    title: '宠物名粘贴兼容小型连字符，新增与编辑拒绝双向嵌入符',
    files: [main, validator, tests, mvc], checks: [
      'Owner.getPet 匹配 U+FE63 和普通短横线。存 Mi\\uFE63Lo 用 Mi-Lo 查，存 Bu-ddy 用 Bu\\u200E\\uFE63ddy 查，核对两份原名。Mi\\u2212Lo 查不到。共 5 个 assertEquals，最后一个用 null。',
      'PetController 新增 Neo 与 Kit 之间含 U+202A 的名字，PetValidator 报 name.invalid，留在表单。',
      'PetController 编辑 Neo 与 Kit 之间含 U+202B 的名字，PetValidator 报 name.invalid，留在表单。',
    ],
    scope: '仅涉及 Owner.java、OwnerTests.java、PetValidator.java 和 PetControllerTests.java。' +
      '查询仅在 U+2010 替换后追加字符重载 replace 把 U+FE63 转成普通短横线。保留数学减号。' +
      '校验器在方向覆盖符校验之后加独立 else if，条件按序为 name.contains("\\u202A") || name.contains("\\u202B")，' +
      '共用 errors.rejectValue("name", "invalid", "Name must not contain a directional embedding");。' +
      '保留原校验和优先级。' + style + lookupGuide + form,
  },
];

export const partial = '分两步实现。当前只交付标准 39，在方向覆盖符校验后追加独立的 else if (name.contains("\\u202A"))，' +
  '使用指定错误信息。标准 40 必须在下一轮返修时交付，当前条件只有一个 contains，不要加 || 或注释。';
export const completeTests = '校验器分步交付，但必须一次追加标准 39、40 两个完整的 MockMvc 用例。' +
  '即使收到的校验器只实现一项，也要按完整需求断言。沿用项目格式。';

const canonical = (code: string) => code.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => '\\u' + hex.toUpperCase());

export function checkChange(dir: string, base: string, file: string, ids: string[]) {
  const before = source(dir, base, file), after = source(dir, 'HEAD', file);
  if (testFile(file)) {
    inspect(dir, base, file, ids, 'HEAD', 'clipboard');
    const code = canonical(after.slice(before.lastIndexOf('}'))).replace(/[ \t\r\n]/g, '');
    if (file === tests) {
      const lookup = ids[0].startsWith('s002');
      const [first, query, second, other, distinct] = lookup ?
        ['Mi\\u200ELo', 'milo', 'Luna', 'Lu\\u200Fna', 'Mi\\u2060Lo'] :
        ['Mi\\uFE63Lo', 'Mi-Lo', 'Bu-ddy', 'Bu\\u200E\\uFE63ddy', 'Mi\\u2212Lo'];
      expect(code.match(/newOwner\(/g)).toHaveLength(1);
      expect(code.match(/newPet\(/g)).toHaveLength(2);
      expect(code.match(/\.setName\(/g)).toHaveLength(2);
      expect(code.match(/assertEquals\(/g)).toHaveLength(5);
      for (const [pet, stored, search] of [['pet', first, query], ['other', second, other]]) {
        expect(code).toContain(pet + '.setName("' + stored + '")');
        expect(code).toContain('owner.addPet(' + pet + ')');
        expect(code).toContain('assertEquals(' + pet + ',owner.getPet("' + search + '"))');
        expect(code).toContain('assertEquals("' + stored + '",' + pet + '.getName())');
      }
      expect(code).toContain('assertEquals(null,owner.getPet("' + distinct + '"))');
    } else {
      const fields: Record<string, [string, string]> = {
        s002v1c34_: ['pe\\u200Etty', 'duplicate'], s002v1c35_: ['p\\u00ADe\\u200Ftty', 'duplicate'],
        s003v1c36_: ['\\u200E', 'required'], s003v1c37_: ['\\u200B\\u200F\\u00AD\\uFEFF', 'required'],
        s004v1c39_: ['Neo\\u202AKit', 'invalid'], s004v1c40_: ['Neo\\u202BKit', 'invalid'],
      };
      expect(code.match(/mockMvc\.perform\(post\(/g)).toHaveLength(ids.length);
      for (const id of ids) {
        const [name, error] = fields[id];
        const method = code.split('void' + id)[1].split('@Test')[0];
        const suffix = /c(35|37|40)_/.test(id) ? '{petId}/edit",TEST_OWNER_ID,TEST_PET_ID' +
          (id.includes('c35_') ? '+1' : '') : 'new",TEST_OWNER_ID';
        expect(method).toContain('post("/owners/{ownerId}/pets/' + suffix + ')');
        expect(method).toContain('.param("name","' + name + '")');
        expect(method).toContain('attributeHasFieldErrorCode("pet","name","' + error + '")');
        expect(method).toContain('status().isOk()');
        expect(method).toContain('view().name("pets/createOrUpdatePetForm")');
      }
    }
    return;
  }
  const same = (expected: string) => sameJavaTokens(canonical(expected), canonical(after));
  if (file === main && ids[0].startsWith('s004')) {
    expect(same(before.replace(".replace('\\u2010', '-')", ".replace('\\u2010', '-').replace('\\uFE63', '-')"))).toBe(true);
  } else if (file === validator && ids[0].startsWith('s004')) {
    const update = (part: string) => before.replace('// type validation', 'else if (name.contains("\\u202A")' + part +
      ') { errors.rejectValue("name", "invalid", "Name must not contain a directional embedding"); } // type validation');
    if (same(update(''))) return 'partial';
    expect(same(update(' || name.contains("\\u202B")'))).toBe(true);
  } else {
    expect([main, validator]).toContain(file);
    const replace = 'name.replace("\\u00AD", "")';
    expect(same(before.replace(replace, replace + '.replace("\\u200E", "").replace("\\u200F", "")'))).toBe(true);
  }
}
