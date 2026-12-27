import { expect, test } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { clonePetclinic, git, source } from './petclinic-fixture.js';
import { pasteStep, widthExamples } from './petclinic-planning.js';

test('reads a blob when the revision and path together exceed the Windows filename limit', async ({}, testInfo) => {
  const dir = testInfo.outputPath('repo');
  git(testInfo.outputDir, 'init', '-q', '--template=', dir);
  const file = 'a'.repeat(Math.max(1, 218 - dir.length)) + '.java';
  await writeFile(join(dir, file), 'original');
  git(dir, 'add', '--', file);
  git(dir, 'commit', '-qm', 'Initial file');
  const rev = git(dir, 'rev-parse', 'HEAD');
  expect(dir.length + rev.length + file.length).toBeGreaterThan(260);
  await writeFile(join(dir, file), 'uncommitted');
  expect(source(dir, rev, file)).toBe('original');
});

test('checks both lookup directions for literal and escaped fullwidth names', () => {
  const sample = (a: string, b: string, c: string, d: string) =>
    'pet.setName("' + a + '"); other.setName("' + b + '"); owner.getPet("' + c + '"); owner.getPet("' + d + '");';
  expect(widthExamples(sample('ＰＥＴ１２３', 'cat456', 'pet123', 'ｃａｔ４５６'), 'alphanumeric')).toBe(true);
  expect(widthExamples(sample('\\uFF30\\uFF11', 'Q2', 'p1', '\\uff51\\uff12'), 'alphanumeric')).toBe(true);
  expect(widthExamples(sample('Re－x', 'Bu-ddy', 'Re-x', 'Bu\\uFF0Dddy'), 'hyphen')).toBe(true);
  expect(widthExamples(sample('Ｐ１', 'Q2', 'P1', 'q2'), 'alphanumeric')).toBe(false);
  expect(widthExamples(sample('Ｐ１', 'Q2', 'p2', 'Ｑ２'), 'alphanumeric')).toBe(false);
  expect(widthExamples(sample('P１', 'Q2', 'P1', 'Q２'), 'alphanumeric')).toBe(false);
  expect(widthExamples(sample('Re–x', 'Bu-ddy', 'Re-x', 'Bu–ddy'), 'hyphen')).toBe(false);
  expect(widthExamples('assertEquals("ＰＥＴ１２３", pet.getName());', 'alphanumeric')).toBe(false);
});

test('the staged Petclinic check recognizes only the exact partial or complete validator change', () => {
  const before = 'if (name.contains("\\u2029")) { reject(); }';
  const partial = before.replace('))', ') || name.contains("\\u0085"))');
  const complete = partial.replace('))', ')\n\t|| name.contains("\\u000B"))');
  expect(pasteStep(before, partial)).toBe('partial');
  expect(pasteStep(before, complete)).toBe('complete');
  for (const invalid of [before, complete.replace('0085', '0084'), partial.replace('0085', '000B'),
    complete.replace('reject()', 'accept()'), complete + ' extra();']) expect(pasteStep(before, invalid)).toBeUndefined();
  expect(pasteStep('unrelated', 'unrelated')).toBeUndefined();
});

test('retained Petclinic clones are independent of named and detached sources', async ({}, testInfo) => {
  const source = testInfo.outputPath('local source');
  const root = testInfo.outputDir;
  git(root, 'init', '-q', '-b', 'petclinic', '--template=', source);
  for (const name of ['base', 'first', 'second']) git(source, 'commit', '-qm', name, '--allow-empty');
  const head = git(source, 'rev-parse', 'HEAD');
  for (const depth of [2, 1] as const) {
    if (depth === 1) git(source, 'switch', '--detach', '-q');
    const copy = testInfo.outputPath('Spring Petclinic ' + depth);
    clonePetclinic(root, source, copy, depth);
    expect(git(copy, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(copy, 'rev-list', '--count', 'HEAD')).toBe(String(depth));
    expect(git(copy, 'remote')).toBe('');
    git(copy, 'fsck', '--no-progress', '--no-dangling');
  }
});
