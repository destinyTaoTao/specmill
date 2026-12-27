import { expect, test } from '@playwright/test';
import { clonePetclinic, git } from './petclinic-fixture.js';
import { pasteStep } from './petclinic-planning.js';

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
