import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { expect, it, onTestFinished } from 'vitest';
import { analyzeImpact } from '../../src/cli/impact.js';
import { bindings } from '../../src/cli/test-mapping.js';
import { readTestReport } from '../../src/cli/test-reports.js';
import { summarizeImpact } from '../../src/shared/impact.js';

const json = (value: unknown) => Buffer.from(JSON.stringify(value));
const python = process.env.SPECMILL_TEST_PYTHON;
const typescript = createRequire(import.meta.url).resolve('typescript');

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

it.runIf(python)('suggests only the changed modules referenced by the mapped unittest, without changing ownership', () => {
  const { write, commit, inspect } = fixture();
  write('tests/test_reader.py', [
    'from book.store import Reader as R', 'from book.prompt import render',
    'from book.other import ignored', 'from book.shared import shared', 'raise RuntimeError("must not execute")',
    'class Doc:', '    def setUp(self):', '        self.store = R()', '    def test_read(self):',
    '        data = self.store.read()', '        render(data)', '        shared()', '    def test_other(self):',
    '        ignored()', '    def test_shadow(self):', '        render = object()', '        render()',
  ].join('\n'));
  write('book/shared.py'); // An unchanged second match prevents guessing the Python import root.
  const base = commit();
  for (const name of ['store', 'prompt', 'other', 'shared']) write('src/book/' + name + '.py');
  commit();
  write('tests/test_reader.py', 'this dirty copy should be ignored');
  const criteria = ['[test:read,shadow] 读取'];
  const map = json(['read', 'other', 'shadow'].map(key => ({ key, test: 'tests.test_reader.Doc.test_' + key })));
  const diff = inspect(base, criteria, undefined, map, undefined, { python });
  expect(diff.suggestions).toEqual([
    { key: 'read', path: 'src/book/store.py', testPath: 'tests/test_reader.py', line: 10, reason: 'call', symbol: 'Reader.read', functionImpact: { status: 'unknown' } },
    { key: 'read', path: 'src/book/prompt.py', testPath: 'tests/test_reader.py', line: 11, reason: 'call', symbol: 'render', functionImpact: { status: 'unknown' } },
  ]);
  expect(summarizeImpact(diff, criteria)).toMatchObject({ affected: [], rerunKeys: [], unmapped: diff.files.map(file => file.path) });
  const explicit = json([{ key: 'read', paths: ['src/book/store.py'] }]);
  expect(inspect(base, criteria, explicit, map, undefined, { python }).suggestions).toEqual(diff.suggestions!.slice(1));
  expect(inspect(base, criteria, undefined, map).suggestions).toBeUndefined();
});

it('uses a unique mapped Vitest case and its own relative imports, skipping ambiguous modules and test cases', () => {
  const { write, commit, inspect } = fixture();
  const test = [
    "import { read as fetchDoc } from '../src/doc.js';", "import { write } from '../src/save';",
    "import { other } from '../src/other';", "import type { Data } from '../src/data';",
    "describe('doc', () => {", "  it('reads', () => { expect(fetchDoc()).toBe(1); write(); });",
    "  it('writes', () => { other(); });", "  it('writes', () => { other(); });",
    "  it('shadow', () => { const other = () => 3; other(); });", "});",
  ].join('\n');
  write('tests/doc.test.ts', test);
  write('src/save.js');
  const base = commit();
  for (const name of ['doc', 'save', 'other', 'data']) write('src/' + name + '.ts');
  commit();
  const map = json(['reads', 'writes', 'shadow'].map(key => ({ key, test: 'doc.test.ts#' + key + '@' + 'a'.repeat(64) })));
  const criteria = ['[test:reads,writes,shadow] 核对'];
  expect(inspect(base, criteria, undefined, map, undefined, { typescript }).suggestions).toEqual([
    { key: 'reads', path: 'src/doc.ts', testPath: 'tests/doc.test.ts', line: 6, reason: 'call', symbol: 'read', functionImpact: { status: 'unknown' } },
  ]);
  write('duplicate/doc.test.ts', test);
  commit();
  expect(inspect(base, criteria, undefined, map, undefined, { typescript }).suggestions).toBeUndefined();
});

it('uses the exact reported Vitest identity and suite for source suggestions, including explicit source selection', () => {
  const { write, commit, inspect } = fixture();
  write('cases.test.ts', [
    "import { read } from './reader'; import { save } from './writer';",
    "const title = 'dynamic';",
    "describe('A', () => { it(title, () => { read() }); it('same', () => { read() }); });",
    "describe('B', () => { it('dynamic', () => { save() }); it('same', () => { save() }); });",
    "describe('new', () => { it('moved', () => { save() }); });",
    "it('absent', () => { save() });",
  ].join('\n'));
  write('other.test.ts', "import { save } from './writer'; it('other', () => { save() });");
  const base = commit();
  write('reader.ts', 'export function read() {}');
  write('writer.ts', 'export function save() {}');
  commit();
  const result = (title: string, ...ancestorTitles: string[]) => ({
    title, ancestorTitles, fullName: [...ancestorTitles, title].join(' '), status: 'passed', failureMessages: [],
  });
  const report = (suite: string) => readTestReport({
    success: true, numTotalTests: 6, numFailedTests: 0, numFailedTestSuites: 0,
    testResults: [
      { name: 'cases.test.ts', status: 'passed', assertionResults: [
        result('dynamic', 'A'), result('dynamic', 'B'), result('same', 'A'), result('same', 'B'), result('moved', suite),
      ] },
      { name: 'other.test.ts', status: 'passed', assertionResults: [result('other')] },
    ],
  }, true).cases;
  const cases = report('new');
  const map = json([
    { key: 'dynamic', test: cases[0].id }, { key: 'same', test: cases[2].id },
    { key: 'stale', test: report('old')[4].id }, { key: 'other', test: cases[5].id },
    { key: 'absent', test: 'cases.test.ts#absent@' + 'a'.repeat(64) },
  ]);
  const { linked } = bindings(cases, map);
  const criteria = ['[test:dynamic,same,stale,other,absent] 核对'];
  const withReport = (paths: string[]) => inspect(base, criteria, undefined, map, undefined,
    { typescript, report: { linked, paths } }).suggestions;
  expect(withReport([])).toMatchObject([
    { key: 'same', path: 'reader.ts', symbol: 'read' },
    { key: 'other', path: 'writer.ts', symbol: 'save' },
  ]);
  expect(withReport(['cases.test.ts'])).toMatchObject([{ key: 'same', path: 'reader.ts', symbol: 'read' }]);
});

it('only counts tests for languages with candidate implementation changes against the source limit', () => {
  const { write, commit, inspect, repo } = fixture();
  const entries = Array.from({ length: 17 }, (_, i) => {
    write('t' + i + '.py');
    return { key: 't' + i, test: 't' + i + '.Sample.test_read' };
  });
  write('read.test.ts', "import { read } from './reader'; it('read', () => { read() });");
  entries.push({ key: 'read', test: 'read.test.ts#read@' + 'a'.repeat(64) });
  const base = commit();
  const compare = () => inspect(base, entries.map(({ key }) => '[test:' + key + '] 核对'), undefined, json(entries),
    'spec.md', { python: join(repo, 'unused-python'), typescript });
  write('spec.md');
  commit();
  expect(compare().suggestions).toBeUndefined();
  write('t0.py', 'class Sample: pass');
  commit();
  expect(compare()).toMatchObject({ files: [{ path: 'spec.md' }, { path: 't0.py', keys: ['t0'] }] });
  write('reader.ts', 'export function read() {}');
  commit();
  expect(compare().suggestions).toMatchObject([{ key: 'read', path: 'reader.ts' }]);
  write('reader.py');
  commit();
  expect(compare).toThrow(/Too many test files/);
}, 15000);

it.runIf(python)('compares both function ranges across a rename, accounting for deleted lines and other classes', () => {
  const { repo, write, commit, inspect } = fixture();
  const before = [
    'class A:', '    def read(self):', '        return 3', 'class B:', '    def read(self):',
    '        obsolete = 1', '        return 2', 'def render(', '    data,', '):', '    return data',
  ];
  write('old.py', before.join('\n'));
  const base = commit();
  renameSync(join(repo, 'old.py'), join(repo, 'library.py'));
  write('library.py', before.filter(line => !line.includes('obsolete')).join('\n').replace('return data', 'return 4'));
  write('test_app.py', [
    'from library import A, B, render', 'class T:', '    def test_a(self): A().read()', '    def test_b(self): B().read()',
    '    def test_both(self): render(A().read())', '    def test_calls(self): A().read(); B().read()',
  ].join('\n'));
  commit();
  write('library.py', 'uncommitted');
  const cases = ['a', 'b', 'both', 'calls'];
  const map = json(cases.map(key => ({ key, test: 'test_app.T.test_' + key })));
  const diff = inspect(base, ['[test:a,b,both,calls] 核对'], undefined, map, undefined, { python });
  expect(diff.files).toContainEqual(expect.objectContaining({ path: 'library.py', previousPath: 'old.py' }));
  const deleted = { status: 'hit', side: 'base', start: 5, end: 7, changed: 6 };
  expect(diff.suggestions).toMatchObject([
    { key: 'a', symbol: 'A.read', functionImpact: { status: 'miss', start: 2, end: 3 } },
    { key: 'b', symbol: 'B.read', functionImpact: deleted },
    { key: 'both', symbol: 'render', functionImpact: { status: 'hit', side: 'commit', start: 7, end: 10, changed: 10 } },
    { key: 'calls', symbol: 'B.read', functionImpact: deleted },
  ]);
});

it('matches Vitest aliases to exported functions and arrow functions, keeping ambiguous suggestions visible', () => {
  const { write, commit, inspect } = fixture();
  const source = [
    'export function same() { return 1 }', 'export const read = () => {', '  return same()', '};',
    'export function ambiguous() {}', 'export function ambiguous() {}',
  ].join('\n');
  write('doc.ts', source + '\nexport function gone() { return 0 }\n');
  write('check.test.ts', [
    "import { same, read as readDoc, ambiguous, gone } from './doc.js';", "import { added } from './new.js';",
    "it('same', () => { same() });", "it('multi', () => { same(); readDoc() });",
    "it('ambiguous', () => { ambiguous() });", "it('added', () => { added() });",
    "it('gone', () => { gone() });",
  ].join('\n'));
  const base = commit();
  write('doc.ts', source.replace('return same()', 'return 2') + '\n');
  write('new.ts', 'export function added() {\n  return 42;\n}');
  commit();
  const keys = ['same', 'multi', 'ambiguous', 'added', 'gone'];
  const map = json(keys.map(key => ({ key, test: 'check.test.ts#' + key + '@' + 'a'.repeat(64) })));
  const diff = inspect(base, ['[test:same,multi,ambiguous,added,gone] 核对'], undefined, map, undefined, { typescript });
  expect(diff.suggestions).toMatchObject([
    { key: 'same', functionImpact: { status: 'miss', start: 1, end: 1 } },
    { key: 'multi', symbol: 'read', functionImpact: { status: 'hit', side: 'commit', start: 2, end: 4, changed: 3 } },
    { key: 'ambiguous', functionImpact: { status: 'unknown' } },
    { key: 'added', functionImpact: { status: 'hit', side: 'commit', start: 1, end: 3, changed: 1 } },
    { key: 'gone', functionImpact: { status: 'hit', side: 'base', start: 7, end: 7, changed: 7 } },
  ]);
});

it('matches new only to the explicit constructor, excluding instance methods and implicit initializers', () => {
  const { write, commit, inspect } = fixture();
  const source = [
    'export class Queue {', '  pending = 1;', '  constructor(', '    private task: string,',
    '  ) {}', '  flush() {}', '}', 'export class Implicit { pending = 1 }',
    'export class Other {', '  constructor() {}', '  flush() {}', '}',
  ].join('\n');
  write('queue.ts', source);
  write('queue.test.ts', [
    "import { Queue as Alias, Implicit, Other } from './queue';",
    "it('direct', () => { new Alias('msg') });", "it('plain', () => { Alias() });",
    "it('implicit', () => { new Implicit() });", "it('other', () => { new Other() });",
  ].join('\n'));
  const base = commit();
  write('queue.ts', source.replace('  ) {}', '    private done?: () => void,\n  ) {}')
    .replace('Implicit { pending = 1', 'Implicit { pending = 2').replaceAll('flush() {}', 'flush() { return 2 }'));
  commit();
  const keys = ['direct', 'plain', 'implicit', 'other'];
  const map = json(keys.map(key => ({ key, test: 'queue.test.ts#' + key + '@' + 'a'.repeat(64) })));
  const diff = inspect(base, ['[test:direct,plain,implicit,other] 核对'], undefined, map, undefined, { typescript });
  expect(diff.suggestions).toMatchObject([
    { key: 'direct', symbol: 'Queue.constructor', functionImpact: { status: 'hit', side: 'commit', start: 3, end: 6, changed: 5 } },
    { key: 'plain', functionImpact: { status: 'unknown' } },
    { key: 'implicit', functionImpact: { status: 'unknown' } },
    { key: 'other', functionImpact: { status: 'miss', start: 11, end: 11 } },
  ]);
});

it('requires explicit, absolute parser paths and mapped tests', () => {
  const { write, commit, inspect } = fixture();
  write('seed');
  const base = commit();
  for (const parsers of [{ typescript: 'typescript' }, { python: 'python' }, { typescript }]) {
    expect(() => inspect(base, [], undefined, undefined, undefined, parsers)).toThrow();
  }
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
