import { expect, it } from 'vitest';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { affectedSpecs, type PublishedSpec, type SpecBook } from '../../src/shared/studio-specs.js';
import type { Round } from '../../src/shared/studio.js';
import { confirmImpacts } from '../../src/server/studio/specifications.js';
import { git, head, matchesDelivery } from '../../src/server/studio/git.js';

function publication(number: number, files: string[]): PublishedSpec {
  const key = 'S-00' + number + '-R1';
  return { key, root: key, order: number, mode: 'add', topic: '金额', at: '2026-01-01',
    source: { id: String(number), number, title: '金额' }, revision: 1, round: 1, target: 'commit',
    goal: '计算金额', scope: '', reason: '', questions: [], checks: [{ text: '正数', via: 'case', run: 1 }], files };
}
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
