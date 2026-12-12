import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { inspectVitest, inventoryVitest } from '../../src/cli/vitest-assertions.js';

describe('Vitest assertion inspection', () => {
  it('keeps report order and distinguishes a passed test from a directly checked field', () => {
    const source = `import { describe, test, it, expect } from 'vitest';
describe('profiles', () => {
  it('reads a profile', async () => {
    const result = await read({ role: 'user' });
    expect(result['name']).toBe('Ada');
    expect(result.createdAt).not.toBeNull();
  });
  test('changes a profile', () => expect(updated.role).toEqual('user'));
});`;
    expect(inspectVitest(ts, source, [
      { title: 'changes a profile', ancestors: ['profiles'], fields: ['role'] },
      { title: 'reads a profile', ancestors: ['profiles'], fields: ['createdAt', 'role', 'name'] },
    ])).toEqual([
      [{ field: 'role', status: 'direct', line: 8 }],
      [
        { field: 'createdAt', status: 'direct', line: 6 },
        { field: 'role', status: 'missing', line: 3 },
        { field: 'name', status: 'direct', line: 5 },
      ],
    ]);
  });

  it('reads literal object keys and explicit property assertions, ignoring matcher values', () => {
    const source = `it('fields', async function () {
  expect(entry.profile).toMatchObject({ role: input.tag, 'name': 'other' });
  expect(entry).toStrictEqual({ age, 'createdAt': expected.id });
  expect(entry).toHaveProperty('expiresAt');
  await expect(fetchData().kind).resolves.toBe('item');
});`;
    const fields = ['profile', 'role', 'createdAt', 'age', 'name', 'expiresAt', 'kind', 'tag', 'other', 'id'];
    const [results] = inspectVitest(ts, source, [{ title: 'fields', fields }]);
    expect(results.map(check => [check.status, check.line])).toEqual([
      ['direct', 2], ['direct', 2], ['direct', 3], ['direct', 3], ['direct', 2], ['direct', 4], ['direct', 5],
      ['missing', 1], ['missing', 1], ['missing', 1],
    ]);
  });

  it('isolates duplicate titles by the complete static ancestor path, with no fallback', () => {
    const source = `describe('profiles', () => {
  describe('read', () => { test('result', () => expect(row.id).toBe(1)); });
  describe('write', () => { test('result', () => expect(row.role).toBe('admin')); });
});
it('duplicate', () => expect(row.role).toBe('admin'));
it('duplicate', () => expect(row.id).toBe(1));`;
    const request = { title: 'result', fields: ['role'] };
    const results = inspectVitest(ts, source, [
      { ...request, ancestors: ['profiles', 'read'] },
      { ...request, ancestors: ['profiles', 'write'] },
      { ...request, ancestors: ['read'] },
      { ...request, ancestors: [] },
      request,
      { ...request, title: 'duplicate' },
    ]);
    expect(results.map(([check]) => check.status)).toEqual(['missing', 'direct', 'unknown', 'unknown', 'unknown', 'unknown']);
  });

  it('ignores setup, comments, messages, simple reads and unrelated names without running source', () => {
    const source = `throw Error('never execute a test module');
it('result', () => {
  // expect(result.role).toBe('admin');
  const input = { role: 'admin' };
  const text = "expect(result.role).toBe('admin')";
  const result = read(input.role);
  result.role;
  result['role'];
  expect(result.roleName, result.role).toBe('role');
});`;
    const result = inspectVitest(ts, source, [{ title: 'result', fields: ['role'] }]);
    expect(result).toEqual([[{ field: 'role', status: 'missing', line: 2 }]]);
  });

  it('falls back to review if a deeply nested expression exhausts the parser stack', () => {
    const expression = '('.repeat(5000) + 'row.role' + ')'.repeat(5000);
    const source = `it('result', () => expect(${expression}).toBe('user'))`;
    expect(inspectVitest(ts, source, [{ title: 'result', fields: ['role'] }]))
      .toEqual([[{ field: 'role', status: 'unknown' }]]);
  });

  it.each([
    "it('result', () => expect(row[key]).toBe('user'))",
    "it('result', () => expect(row).toHaveProperty(key))",
    "it('result', () => expect(row).toEqual({ ...expected }))",
    "it('result', () => expect(row.role).toBe)",
    "it('result', () => expect(row.role).toBe())",
    "it('result', () => expect(row.role).customMatcher())",
    "it('result', () => { const role = row.role; expect(role).toBe('user') })",
    "it('result', () => { const check = () => expect(row.role).toBe('user'); check() })",
    "it('result', () => { if (flag) expect(row.role).toBe('user') })",
    "it('result', () => { return; expect(row.role).toBe('user') })",
    "it('result', () => expect(({role: 'user'}).role).toBe('user'))",
    "it('result', function expect() { expect(row.role).toBe('user') })",
    "import {expect} from './helper'; it('result', () => expect(row.role).toBe('user'))",
    "it('result', () => { const matcher = expect(row.role).toBe })",
    "it('result', () => { const expect = fn; expect(row.role).toBe('user') })",
    "it('result', () => fake.expect(row.role).toBe('user'))",
    "it('result', helper)",
    "it.each(rows)('result', row => expect(row.role).toBe('user'))",
    "it('result', () => { expect(row.role).toBe('user')",
  ])('requires review for unresolved or unsupported assertions in %s', source => {
    const [[result]] = inspectVitest(ts, source, [{ title: 'result', fields: ['role'] }]);
    expect(result.status).toBe('unknown');
  });
});

describe('Vitest assertion inventory', () => {
  it('lists each direct field once at its first line and preserves test order and exact suite identity', () => {
    const source = `describe('read', () => {
  it('result', () => {
    const hit = lookup({ input: 1 });
    expect(hit.role, 'private message').toBe('user');
    expect(hit).toMatchObject({ role: 'user', occurred_at: input.id });
  });
});
describe('write', () => {
  it('result', () => expect(hit.id).toBe(2));
});`;
    expect(inventoryVitest(ts, source, [
      { title: 'result', ancestors: ['write'] }, { title: 'result', ancestors: ['read'] },
      { title: 'result' }, { title: 'not found' },
    ])).toEqual([
      { line: 9, complete: true, fields: [{ field: 'id', status: 'direct', line: 9 }] },
      { line: 2, complete: true, fields: [
        { field: 'role', status: 'direct', line: 4 },
        { field: 'occurred_at', status: 'direct', line: 5 },
      ] },
      { complete: false, fields: [] },
      { complete: false, fields: [] },
    ]);
  });

  it('keeps direct evidence alongside opaque expressions, withholding any conclusion about absent fields', () => {
    const source = `it('partial', () => {
  verify(hit);
  expect(hit.role).toBe('user');
  expect(hit[key]).toBe(2);
});`;
    expect(inventoryVitest(ts, source, [{ title: 'partial' }])).toEqual([
      { line: 1, complete: false, fields: [{ field: 'role', status: 'direct', line: 3 }] },
    ]);
    expect(inventoryVitest(ts, source + '{', [{ title: 'partial' }])).toEqual([{ complete: false, fields: [] }]);
  });

  it('only emits spec-compatible ASCII identifiers', () => {
    const longest = 'n'.repeat(64);
    const source = `it('names', () => {
  expect(row).toMatchObject({ _: 1, ${longest}: 1, ${longest}x: 2, 'role.name': 3, '0id': 4, '名字': 5, $x: 6 });
});`;
    const [item] = inventoryVitest(ts, source, [{ title: 'names' }]);
    expect(item.fields.map(entry => entry.field)).toEqual(['_', longest]);
  });

  it('caps each inventory independently without limiting an explicit field request', () => {
    const keys = Array.from({ length: 129 }, (_, i) => 'field' + i);
    const source = `it('exact', () => expect(row).toEqual({${keys.slice(0, 128).join()}}));
it('extra', () => expect(row).toEqual({${keys.join()}}));`;
    const [exact, extra] = inventoryVitest(ts, source, [{ title: 'exact' }, { title: 'extra' }]);
    expect(exact.complete).toBe(true);
    expect(extra.complete).toBe(false);
    for (const entry of [exact, extra]) expect(entry.fields.map(f => f.field)).toEqual(keys.slice(0, 128));
    expect(inspectVitest(ts, source, [{ title: 'extra', fields: ['field128', 'absent'] }])).toEqual([[
      { field: 'field128', status: 'direct', line: 2 }, { field: 'absent', status: 'missing', line: 2 },
    ]]);
  });
});
