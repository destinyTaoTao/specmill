import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { analyzeImpact } from '../../src/cli/impact.js';

const json = (value: unknown) => Buffer.from(JSON.stringify(value));

function fixture() {
  const repo = mkdtempSync(join(tmpdir(), 'specmill-impact-'));
  onTestFinished(() => rmSync(repo, { recursive: true, force: true, maxRetries: 3 }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  const run = (args: string[], input?: Buffer) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd: repo, input, encoding: 'utf8', env: { ...env, GIT_CONFIG_GLOBAL: join(repo, '.git/test-config'), GIT_CONFIG_NOSYSTEM: '1' },
  }).trim();
  const git = (...args: string[]) => run(args);
  const write = (path: string, content = path) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  };
  const commit = () => {
    git('add', '-A');
    git('commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  function inspect(...args: Parameters<typeof analyzeImpact>) {
    const cwd = process.cwd();
    try { process.chdir(repo); return analyzeImpact(...args); }
    finally { process.chdir(cwd); }
  }
  git('init', '-q');
  return { repo, git, write, commit, inspect, run };
}

it('reports only committed files and joins exact owners on both sides of a rename', () => {
  const { repo, git, write, commit, inspect } = fixture();
  write('docs/旧 规格.md');
  write('src/removed.ts');
  write('src/calc.ts');
  const base = commit();
  renameSync(join(repo, 'docs/旧 规格.md'), join(repo, 'docs/new.md'));
  rmSync(join(repo, 'src/removed.ts'));
  write('src/calc.ts', 'private body');
  write('other/calc.ts');
  const head = commit();
  write('staged.ts');
  git('add', 'staged.ts');
  write('untracked.ts');
  const map = json([{ key: 'old', paths: ['docs/旧 规格.md'] }, { key: 'new', paths: ['docs/new.md', 'src/calc.ts'] }]);
  const impact = inspect(base, ['[test:old,new] 说明'], map, undefined, 'docs/旧 规格.md');
  expect(impact.base).toBe(base);
  expect(impact.commit).toBe(head);
  expect(impact.files).toHaveLength(4);
  expect(impact.files).toEqual(expect.arrayContaining([
    { status: 'R', previousPath: 'docs/旧 规格.md', path: 'docs/new.md', keys: ['new', 'old'], spec: true },
    { status: 'M', path: 'src/calc.ts', keys: ['new'], spec: false },
    { status: 'A', path: 'other/calc.ts', keys: [], spec: false },
    { status: 'D', path: 'src/removed.ts', keys: [], spec: false },
  ]));
  expect(inspect(head, [])).toEqual({ base: head, commit: head, files: [] });
});

it('uses an exact unittest module and infers Vitest ownership only for an unambiguous basename in both trees', () => {
  const { repo, write, commit, inspect } = fixture();
  write('tests/test_quote.py');
  write('tests/a/duplicate.test.ts');
  write('tests/b/duplicate.test.ts');
  write('tests/a/moved.test.ts');
  write('tests/a/deleted.test.ts');
  write('tests/b/deleted.test.ts');
  const base = commit();
  write('tests/test_quote.py', 'changed');
  write('other/test_quote.py', 'unrelated');
  write('tests/b/duplicate.test.ts', 'updated');
  renameSync(join(repo, 'tests/a/moved.test.ts'), join(repo, 'tests/b/moved.test.ts'));
  rmSync(join(repo, 'tests/b/deleted.test.ts'));
  write('tests/unique.test.ts');
  commit();
  const alias = (key: string, file: string) => ({ key, test: file + '#reads # a quote@' + 'a'.repeat(64) });
  const tests = json([
    { key: 'python', test: 'tests.test_quote.QuoteTest.test_coordinates' },
    alias('duplicate', 'duplicate.test.ts'), alias('moved', 'moved.test.ts'), alias('unique', 'unique.test.ts'),
    alias('deleted', 'deleted.test.ts'), { key: 'unrelated', test: 'tests.test_quote.Other.test_title' },
  ]);
  const paths = json([{ key: 'manual', paths: ['tests/b/duplicate.test.ts', 'tests/unique.test.ts'] }]);
  const impact = inspect(base, ['[test:python,duplicate,moved,unique,deleted,manual] 位置'], paths, tests);
  expect(Object.fromEntries(impact.files.map(file => [file.path, file.keys]))).toEqual({
    'tests/test_quote.py': ['python'],
    'other/test_quote.py': [],
    'tests/b/duplicate.test.ts': ['manual'],
    'tests/b/moved.test.ts': ['moved'],
    'tests/b/deleted.test.ts': [],
    'tests/unique.test.ts': ['manual', 'unique'],
  });
});

it('refuses non-commit objects, symbolic names and abbreviations, and ignores replacement refs', () => {
  const { git, write, commit, inspect } = fixture();
  write('before.ts');
  const base = commit();
  write('after.ts');
  const head = commit();
  git('tag', '-a', 'snapshot', '-m', 'tag');
  for (const invalid of ['HEAD', '--all', base.slice(0, 8), base + '0'.repeat(24), '0'.repeat(40),
    git('rev-parse', 'HEAD^{tree}'), git('rev-parse', 'HEAD:before.ts'), git('rev-parse', 'snapshot')]) {
    expect(() => inspect(invalid, []), invalid).toThrow();
  }
  git('replace', head, base);
  git('config', 'diff.external', 'invalid-external-diff');
  expect(inspect(base, []).files).toEqual([{ path: 'after.ts', status: 'A', keys: [], spec: false }]);
});

it('rejects malformed, unrelated, duplicate and non-repository mappings', () => {
  const { inspect } = fixture();
  const base = 'a'.repeat(40);
  const row = { key: 'quote', paths: ['src/quote.ts'] };
  const compare = (paths: Buffer) => inspect(base, ['[test:quote] 引文'], paths);
  for (const invalid of [null, {}, [], [null], [row, row], [{ ...row, extra: true }], [{ ...row, key: 'other' }],
    [{ ...row, paths: [] }], [{ ...row, paths: ['src/quote.ts', 'src\\quote.ts'] }]]) {
    expect(() => compare(json(invalid))).toThrow(/Invalid impact|Duplicate path/);
  }
  for (const path of [0, '', '../name', '/absolute', 'C:\\private', '\\\\host\\share', 'docs/../hidden',
    'docs//name', './file', 'docs/line\nbreak', 'src/file\x7f', 'a'.repeat(513)]) {
    expect(() => compare(json([{ key: 'quote', paths: [path] }]))).toThrow(/Invalid repository path/);
  }
  expect(() => compare(Buffer.from([255]))).toThrow(/utf-8/i);
  expect(() => inspect(base, [], undefined, undefined, '../spec.md')).toThrow(/Invalid repository path/);
});

it('enforces the 500-file limit and rejects invalid raw Git names before displaying a partial diff', () => {
  const { write, commit, git, run, inspect } = fixture();
  write('seed');
  commit();
  const blob = git('rev-parse', 'HEAD:seed');
  // Create raw trees without relying on the host filesystem supporting control bytes or non-UTF-8 filenames.
  const treeCommit = (names: (string | Buffer)[]) => {
    const entries = ['seed', ...names].flatMap(name => [Buffer.from('100644 blob ' + blob + '\t'), Buffer.from(name), Buffer.from([0])]);
    const tree = run(['mktree', '-z'], Buffer.concat(entries));
    return git('commit-tree', tree, '-m', 'other');
  };
  const files = Array.from({ length: 500 }, (_, i) => 'file' + i);
  expect(inspect(treeCommit(files), []).files).toHaveLength(500);
  expect(() => inspect(treeCommit([...files, 'extra']), [])).toThrow(/Too many changed files/);
  expect(() => inspect(treeCommit(['bad\nname']), [])).toThrow(/Invalid repository path/);
  expect(() => inspect(treeCommit([Buffer.from([0xff, 0x61])]), [])).toThrow(/utf-8/i);
});

it('keeps explicit owners for a type change when the tree listing exceeds the basename inference budget', () => {
  const { write, commit, git, run, inspect } = fixture();
  write('seed');
  const initial = commit();
  const blob = git('rev-parse', 'HEAD:seed');
  // Reuse the same subtree 100 times so no large checkout or large blobs are needed.
  const tree = (entries: string) => run(['mktree', '-z'], Buffer.from(entries));
  const subtree = tree(Array.from({ length: 500 }, (_, i) => '100644 blob ' + blob + '\t' + 'x'.repeat(90) + i + '\0').join(''));
  const shared = Array.from({ length: 100 }, (_, i) => '040000 tree ' + subtree + '\tdir' + i + '\0').join('');
  const version = (mode: string, parent: string) =>
    git('commit-tree', tree(shared + mode + ' blob ' + blob + '\tquote.test.ts\0'), '-p', parent, '-m', 'fixture');
  const base = version('100644', initial);
  const head = version('120000', base);
  git('update-ref', 'HEAD', head);
  const paths = json([{ key: 'explicit', paths: ['quote.test.ts'] }]);
  const tests = json([{ key: 'inferred', test: 'quote.test.ts#case@' + 'a'.repeat(64) }]);
  expect(inspect(base, ['[test:explicit,inferred] 引文'], paths, tests)).toEqual({
    base, commit: head, files: [{ status: 'T', path: 'quote.test.ts', keys: ['explicit'], spec: false }],
  });
});
