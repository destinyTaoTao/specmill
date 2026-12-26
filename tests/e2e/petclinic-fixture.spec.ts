import { expect, test } from '@playwright/test';
import { clonePetclinic, git } from './petclinic-fixture.js';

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
