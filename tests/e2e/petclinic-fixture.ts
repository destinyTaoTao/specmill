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

export function clonePetclinic(root: string, upstream: string, repo: string, depth: 1 | 2) {
  git(root, 'clone', '-q', '--no-local', '--no-tags', '--template=', '--depth=' + depth, '--', upstream, repo);
  // Git 2.45 can leave origin/HEAD pointing at a deleted tracking branch.
  git(repo, 'remote', 'set-head', 'origin', '--delete');
  git(repo, 'remote', 'remove', 'origin');
  git(repo, 'config', 'core.autocrlf', 'false');
}

// Keep this opt-in trial narrowly scoped. Check the original source surrounding
// the edit and the allowed vocabulary before trusting any model-written code.
export function checkEdit(dir: string, file: string, fragment: string) {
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
