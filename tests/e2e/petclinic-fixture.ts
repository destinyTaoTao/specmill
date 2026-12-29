import { expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';

export const pin = '3be767b4d6ebde5e331302c546d31a3e6884737c';
export const owner = 'org/springframework/samples/petclinic/owner/';
export const main = 'src/main/java/' + owner + 'Owner.java';
export const tests = 'src/test/java/' + owner + 'OwnerTests.java';
export const criteria = [
  '查询名和已保存的名字都忽略两端空白（含全角空格），忽略大小写。不改写原名，不忽略内部空格。',
  '同名时默认返回首个匹配。ignoreNew 为 true 时跳过未保存的宠物，返回匹配的已保存宠物。',
  '查询名为 null 或全空白时返回 null。跳过名字为 null 的宠物，找不到时返回 null。',
];

export function git(dir: string, ...args: string[]) {
  return execFileSync('git', ['-C', dir, '-c', 'core.hooksPath=disabled', '-c', 'core.autocrlf=false',
    '-c', 'init.defaultBranch=main', '-c', 'user.name=Trial', '-c', 'user.email=trial@example.invalid', '-c', 'commit.gpgSign=false', ...args],
  { windowsHide: true, encoding: 'utf8', env: { ...process.env, GIT_ALLOW_PROTOCOL: 'file',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' } }).trim();
}

export type TrialDepth = 1 | 2 | 5 | 7 | 10 | 14 | 17;
export function clonePetclinic(root: string, upstream: string, repo: string, depth: TrialDepth) {
  git(root, 'clone', '-q', '--no-local', '--no-tags', '--template=', '--depth=' + depth, '--', upstream, repo);
  // Git 2.45 can leave origin/HEAD pointing at a deleted tracking branch.
  git(repo, 'remote', 'set-head', 'origin', '--delete');
  git(repo, 'remote', 'remove', 'origin');
  git(repo, 'config', 'core.autocrlf', 'false');
}

// Keep this opt-in trial narrowly scoped. Check the original source surrounding
// the edit and the allowed vocabulary before trusting any model-written code.
export function checkEdit(dir: string, file: string, fragment: string, revision = 'HEAD') {
  const original = source(dir, pin, file), current = source(dir, revision, file);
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

export const validator = 'src/main/java/' + owner + 'PetValidator.java';
export const mvc = 'src/test/java/' + owner + 'PetControllerTests.java';
export const spaces = '边缘空白还包含不换行空格、数字空格、窄不换行空格。全空白仍查不到，内部不换行空格与普通空格不同。';
export const accents = '比较前对两边做 Unicode NFC 规范化。组合和分解形式的重音字母等价，不删除重音，不改写原名。';
export const forms = ['新增时仅有普通与不换行空白的名字报 name.required。', '编辑时同样拒绝这类空名字，报 name.required。',
  '新增时已有名字 petty 前后含不换行空白且大小写不同时，按原查重规则报 name.duplicate。'];
export const lookup = '查询名和存储名两端也忽略零宽空格 U+200B 和 BOM U+FEFF。内部保留这两个字符，不改原名，去掉后为空则不匹配。';
export const required = ['新增宠物时，名字只含原有空白、U+200B 和 U+FEFF 时，报 name.required。',
  '编辑宠物时也拒绝这种空名字，报 name.required。'];
export const edges = '查询名和存储名两端忽略 U+2060。保留内部 U+2060 和原名，仅有这类空白时查不到。';
export const hyphen = '仅在比较宠物名时将不换行连字符 U+2011 与普通连字符等同，双向匹配，不删除连字符，不改存储原文。';
export const lines = ['新增宠物时，正常名字中间含 LF 换行应报 name.invalid，留在表单。',
  '编辑宠物时，正常名字中间含 U+2028 行分隔符应报 name.invalid，留在表单。'];
export const source = (dir: string, rev: string, file: string) => git(dir, 'cat-file', 'blob', rev + ':' + file).replaceAll('\r\n', '\n');
const method = 'public Pet getPet(String name, boolean ignoreNew) {';

// Narrow allowlist for this public fixture only. Inspect each integrated
// commit before trusting Maven. No new imports, annotations or build scripts.
export function inspect(dir: string, base: string, file: string, ids: string[], revision = 'HEAD', pasteRules: boolean | 'clipboard' = false) {
  const before = source(dir, base, file), after = source(dir, revision, file);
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
  const escaped = isTest ? fresh.replace(/\\u(?:[fF]{2}(?:0[dD]|1[0-9]|[24][1-9a-fA-F]|[35][0-9aA])|0085|000[bB])/g, 'x') : fresh;
  const marks = isTest && pasteRules === 'clipboard' ? escaped.replace(/\\u(?:200[ef]|202[ab]|fe63)/gi, 'x') : escaped;
  const known = isTest && pasteRules ? marks.replace(/\\u(?:00[aA][dD]|2010|2212|202[dDeE])/g, 'x') : marks;
  const safe = known.replace(/\\u(?:00[aA]0|2007|202[fF]|3000|0301|00[eEcC]9|200[bB]|[fF][eE][fF]{2}|2060|2011|2028|2029)/g, 'x');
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
