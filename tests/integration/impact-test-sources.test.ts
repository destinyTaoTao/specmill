import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { inferImpactSources } from '../../src/cli/impact-test-sources.js';
import type { LocalCase } from '../../src/cli/test-mapping.js';

const key = 'read';
const criteria = ['[test:read] 核对角色'];
const test = 'tests.test_rows.Rows.test_read';
const file = 'tests/test_rows.py';
const source = 'tests/rows.test.ts';
const blobs = (...paths: string[]) => new Map<string, string | null>(paths.map(path => [path, 'a'.repeat(40)]));
const row = (id: string, path?: string): LocalCase => ({ id, title: 'test_read', file: 'test_rows.py', result: 'passed', path });

it('infers each source once, including only criteria with exact aliases in the report', () => {
  const aliases = [{ key, test }, { key: 'again', test: test + '_again' }, { key: 'other', test: 'other.C.test' }];
  const linked = new Map(aliases.map(item => [item.key, row(item.test)]));
  linked.set('tag', row('tagged.C.test'));
  const inferred = inferImpactSources(blobs(file), [...criteria, '[test:again,tag,missing] 再次核对'], aliases, linked, 'junit');
  expect(inferred.paths).toEqual([file]);
  expect([...inferred.mapped.keys()]).toEqual(['read', 'again']);
  expect(() => inferImpactSources(blobs(file), criteria, [], linked, 'junit')).toThrow();
  expect(() => inferImpactSources(blobs(file), criteria, [{ key, test: 'different.C.test' }], linked, 'junit')).toThrow();
});

it('rejects non-regular entries, module collisions, conflicting report paths and partial matches', () => {
  const infer = (files: ReturnType<typeof blobs>, path?: string) =>
    inferImpactSources(files, criteria, [{ key, test }], new Map([[key, row(test, path)]]), 'junit');
  expect(infer(blobs(file), resolve(file)).paths).toEqual([file]);
  for (const files of [blobs(), blobs().set(file, null), blobs(file, 'src/' + file), blobs(file, 'tests/test_rows/__init__.py')]) {
    expect(() => infer(files)).toThrow();
  }
  for (const path of ['elsewhere/test_rows.py', '../outside.py', 'tests/../' + file, 'tests\\..\\' + file]) {
    expect(() => infer(blobs(file), path)).toThrow();
  }
  const ids = [test, 'tests.missing.Rows.test_read'];
  const aliases = ids.map((test, i) => ({ key: 'k' + i, test }));
  const linked = new Map(aliases.map(item => [item.key, row(item.test)]));
  expect(() => inferImpactSources(blobs(file), ['[test:k0,k1] 核对'], aliases, linked, 'junit')).toThrow();
});

it('matches Vitest against one tracked basename and confirms the full local report path', () => {
  const test = 'rows.test.ts#reads@' + 'a'.repeat(64);
  const infer = (files: ReturnType<typeof blobs>, path?: string) =>
    inferImpactSources(files, criteria, [{ key, test }], new Map([[key, row(test, path)]]), 'vitest');
  expect(infer(blobs(source), resolve(source)).paths).toEqual([source]);
  for (const files of [blobs(source, 'other/rows.test.ts'), blobs(source, 'tests/ROWS.test.ts'),
    blobs(source).set('other/rows.test.ts', null), blobs().set(source, null)]) {
    expect(() => infer(files, source)).toThrow();
  }
  for (const path of [undefined, 'other/rows.test.ts', '../outside/rows.test.ts', 'other/../' + source]) {
    expect(() => infer(blobs(source), path)).toThrow();
  }
  for (const path of ['../rows.test.ts', 'a:b/rows.test.ts', 'dir\n/rows.test.ts', '-tests/rows.test.ts']) {
    expect(() => infer(blobs(path), path)).toThrow();
  }
});

it('refuses to silently truncate an inferred batch larger than 16 test files', () => {
  const map = Array.from({ length: 17 }, (_, i) => ({ key: 't' + i, test: 't' + i + '.Case.test_read' }));
  const infer = (n: number) => inferImpactSources(blobs(...map.map(({ key }) => key + '.py')),
    map.slice(0, n).map(({ key }) => '[test:' + key + '] 核对'), map,
    new Map(map.map(({ key, test }) => [key, row(test)])), 'junit');
  expect(infer(16).paths).toHaveLength(16);
  expect(() => infer(17)).toThrow();
});
