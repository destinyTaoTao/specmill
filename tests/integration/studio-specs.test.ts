import { expect, it } from 'vitest';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { affectedSpecs, type PublishedSpec, type SpecBook } from '../../src/shared/studio-specs.js';
import { suggestHistory } from '../../src/shared/studio-history.js';
import type { Round } from '../../src/shared/studio.js';
import { confirmImpacts } from '../../src/server/studio/specifications.js';
import { git, head, matchesDelivery } from '../../src/server/studio/git.js';

function publication(number: number, files: string[]): PublishedSpec {
  const key = 'S-00' + number + '-R1';
  return { key, root: key, order: number, mode: 'add', topic: '金额', at: '2026-01-01',
    source: { id: String(number), number, title: '金额' }, revision: 1, round: 1, target: 'commit',
    goal: '计算金额', scope: '', reason: '', questions: [], checks: [{ text: '正数', via: 'case', run: 1 }], files };
}
it('suggests only relevant current deliveries from the same project, with a local reason', () => {
  const first = publication(1, ['old.java']);
  const current = { ...publication(2, ['src/PetValidator.java']), basis: first.key, root: first.root,
    mode: 'replace' as const, topic: '宠物名', goal: '过滤空白', checks: [{ text: '保留内部连字符', via: 'case' as const, run: 1 }] };
  const book = { edition: 2, history: [first, current] };
  const issues = ['旧版金额', '表单去空白', '宠物名不能为空', '宠物名不能为空', '宠物名不能为空', '宠物名不能为空', '导出订单']
    .map((title, i) => ({ id: String(i + 1), number: i + 1, title, projectId: i === 2 ? 'other' : 'p',
      stage: i === 3 ? 'test' as const : 'done' as const, archived: i === 4, job: i === 5 ? { id: 'busy' } : undefined }));
  const pick = (title: string, brief = '') => suggestHistory('p', issues, book, title, brief);
  expect(pick('宠物名不能为空')).toMatchObject({ id: '2', match: '宠物名' });
  expect(pick('修正', 'PetValidator.java')).toMatchObject({ id: '2', match: 'petvalidator' });
  expect(pick('连字符支持全角')?.id).toBe('2');
  expect(pick('S-002 补测')?.id).toBe('2');
  expect(pick('导出订单为 CSV')?.id).toBe('7');
  for (const text of ['', '宠', '新增需求和测试', 'java', '旧版金额', 'S-001', '开具发票', 'OldPetValidator']) {
    expect(pick(text)).toBeUndefined();
  }
});

it('keeps earlier file associations only on live rules and binds the exact remaining set to delivery', () => {
  const initial = publication(1, ['src/价格.js']);
  const extra = publication(2, ['src/价格.js', 'src/round.js']);
  const current = { ...publication(3, ['README.md']), mode: 'replace' as const, basis: initial.key, root: initial.root };
  const book: SpecBook = { edition: 3, history: [initial, extra, current] };
  expect(affectedSpecs(book, ['src/价格.js.map', 'test/价格.js'])).toEqual([]);
  for (const name of ['src/价格.js', 'SRC\\价格.js', 'src', 'src/价格.js/new']) {
    expect(affectedSpecs(book, [name]).map(s => s.key)).toEqual([current.key, extra.key]);
  }
  const round: Round = { number: 1, parent: 'p', reason: '', tasks: [], tests: [], files: ['src/价格.js'] };
  const review = (keys: string[]) => confirmImpacts(round, book, { impact: { edition: 3, keys } });
  for (const keys of [[], [extra.key, extra.key], [initial.key, extra.key], [current.key]]) expect(() => review(keys)).toThrow();
  expect(round.impacts).toBeUndefined();
  review([extra.key, current.key]);
  expect(round.impacts?.map(s => s.key)).toEqual([current.key, extra.key]);
});

it('distinguishes a deletion from a folder, a blocking parent file, and unrelated changes in Git', async () => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'specmill-deletion-'));
  try {
    const commit = async (message: string) => {
      await git(dir, ['add', '.']);
      await git(dir, ['commit', '-qm', message]);
      return head(dir);
    };
    await git(dir, ['init', '-q']);
    await writeFile(join(dir, 'README.md'), 'initial');
    const first = await commit('absent files');
    const round: Round = { number: 1, parent: 'p', reason: '', tasks: [], tests: [], target: first, files: ['a/b', 'x'] };
    await mkdir(join(dir, 'a'));
    await writeFile(join(dir, 'a/c'), 'unrelated');
    expect(await matchesDelivery(dir, await commit('other file'), dir, round)).toBe(true);
    await mkdir(join(dir, 'x'));
    await writeFile(join(dir, 'x/y'), 'folder');
    expect(await matchesDelivery(dir, await commit('folder instead of x'), dir, round)).toBe(false);
    await rm(join(dir, 'a/c'));
    await rm(join(dir, 'a'), { recursive: true });
    await writeFile(join(dir, 'a'), 'blocking parent');
    expect(await matchesDelivery(dir, await commit('parent file'), dir, { ...round, files: ['a/b'] })).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}, 20000);
