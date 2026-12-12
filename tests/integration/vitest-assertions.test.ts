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
        { field: 'createdAt', status: 'unknown', issue: 'presence_only', line: 6 },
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
      ['direct', 2], ['direct', 2], ['direct', 3], ['direct', 3], ['direct', 2], ['unknown', 4], ['direct', 5],
      ['missing', 1], ['missing', 1], ['missing', 1],
    ]);
    expect(results[5]).toEqual({ field: 'expiresAt', status: 'unknown', issue: 'presence_only', line: 4 });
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

describe('Vitest assertion quality', () => {
  it.each([
    ["expect(hit.role).toBe(hit['role'])", 'self_comparison'],
    ["expect(hit.role).toBeCloseTo(hit.role)", 'self_comparison'],
    ["expect(hit.role).toBeGreaterThanOrEqual(hit.role)", 'self_comparison'],
    ["expect(hit.role).not.toBe((null as null))", 'presence_only'],
    ["const hit = {role: 'user'}; expect(hit.role, 'bad role').toBe('user')", 'fixture_only'],
    ["expect(hits[0]['role']).toStrictEqual(hits[0].role)", 'self_comparison'],
    ["expect(hit).toMatchObject({role: hit['role']})", 'self_comparison'],
    ["expect(hit.profile).toEqual({role: hit.profile.role})", 'self_comparison'],
    ["expect(hit).toHaveProperty('role', hit.role)", 'self_comparison'],
    ["expect(hit.role).not.toBeNull()", 'presence_only'],
    ["expect(hit.role).not.toEqual(null)", 'presence_only'],
    ["expect(hit.role).not.toBe(undefined)", 'presence_only'],
    ["expect(hit.role).not.toBeUndefined()", 'presence_only'],
    ["expect(hit.role).toBeDefined()", 'presence_only'],
    ["expect(hit).toHaveProperty('role')", 'presence_only'],
    ["expect(hit.role).toBeTruthy()", 'truthiness_only'],
    ["expect(hit.role).toBeFalsy()", 'truthiness_only'],
    ["expect(hit.role).not.toBeFalsy()", 'truthiness_only'],
    ["expect(({role: 'user'}).role).toBe('user')", 'fixture_only'],
    ["expect([{role: -1}][0].role).toBe(-1)", 'fixture_only'],
    ["expect({role: false}).toMatchObject({role: false})", 'fixture_only'],
    ["expect({role: null}).toHaveProperty('role', null)", 'fixture_only'],
    ["const hit = {role: 'user'}; expect(hit.role).toBe('user')", 'fixture_only'],
    ["const hit = {role: 'user'}; expect(hit).toEqual({role: 'user'})", 'fixture_only'],
  ])('explains the unsupported guarantee in %s in both outputs', (expression, issue) => {
    const source = `it('quality', () => {\n  ${expression};\n});`;
    const request = { title: 'quality', fields: ['role'] };
    const expected = { field: 'role', status: 'unknown', issue, line: 2 };
    expect(inspectVitest(ts, source, [request])).toEqual([[expected]]);
    const [inventory] = inventoryVitest(ts, source, [request]);
    expect(inventory.fields.find(check => check.field === 'role')).toEqual(expected);
  });

  it.each([
    "expect(hit.role).toBe(other.role)",
    "expect(hit.role).toBeCloseTo(other.role)",
    "expect(hits[0].role).toEqual(hits[1].role)",
    "expect(hit.role).toStrictEqual(hit.other)",
    "expect(hit.profile.role).toBe(hit['profile.role'])",
    "expect(hit).toMatchObject({role: other.role})",
    "expect(hit).toHaveProperty('role', other.role)",
    "expect(hit).toHaveProperty('role', false)",
    "expect(hit.role).toBe(false)",
    "expect(hit?.role).toBe('user')",
    "expect(hit.role).toBe(null)",
    "expect(hit.role).toBeNull()",
    "expect(hit.role).toBeUndefined()",
    "expect(hit.role).not.toBe(hit.role)",
    "expect(read().role).toBe(read().role)",
    "expect(row[key].role).toEqual(row[key].role)",
    "const alias = hit; expect(alias.role).toBe(hit.role)",
    "const hit = {role: 'user'}; update(hit); expect(hit.role).toBe('admin')",
    "const hit = {role: 'user'}; hit.role = read(); expect(hit.role).toBe('admin')",
    "const hit = {role: 'user'}; const alias = hit; expect(alias.role).toBe('user')",
    "const hit = {role: 'user'}; expect(hit.role).toBe(other.role)",
  ])('keeps the explicit comparison without assuming aliasing or a stable value in %s', expression => {
    const source = `it('quality', () => { ${expression} })`;
    const request = { title: 'quality', fields: ['role'] };
    const direct = { field: 'role', status: 'direct', line: 1 };
    expect(inspectVitest(ts, source, [request])).toEqual([[direct]]);
    expect(inventoryVitest(ts, source, [request])[0].fields).toEqual([direct]);
  });

  it('keeps each strong comparison even when surrounded by weak checks of the same field', () => {
    const source = `it('mixed', () => {
  expect(hit).toMatchObject({ role: hit.role, start: 1, end: hit.end });
  expect(hit.role).toEqual(other.role);
  expect(hit.role).toBeTruthy();
  expect(hit).toHaveProperty('start');
});`;
    const request = { title: 'mixed', fields: ['role', 'start', 'end'] };
    const fields = [
      { field: 'role', status: 'direct', line: 3 },
      { field: 'start', status: 'direct', line: 2 },
      { field: 'end', status: 'unknown', line: 2, issue: 'self_comparison' },
    ];
    expect(inspectVitest(ts, source, [request])).toEqual([fields]);
    expect(inventoryVitest(ts, source, [request])).toEqual([{ line: 1, complete: true, fields }]);
  });

  it('does not call nonliteral objects fixtures', () => {
    const source = "it('mixed', () => expect({role: readRole()}).toEqual({role: 'user'}))";
    const request = { title: 'mixed', fields: ['role'] };
    expect(inspectVitest(ts, source, [request])).toEqual([[{ field: 'role', status: 'unknown', line: 1 }]]);
    expect(inventoryVitest(ts, source, [request])).toEqual([{ line: 1, complete: false, fields: [] }]);
  });

  it('retains late direct checks when a long list of weak checks fills the inventory', () => {
    const weak = Array.from({ length: 128 }, (_, i) => 'expect(hit.key' + i + ').toBeDefined();').join('');
    const source = `it('many', () => { ${weak}\nexpect(hit.role).toBe('user'); })`;
    const [item] = inventoryVitest(ts, source, [{ title: 'many' }]);
    expect(item.complete).toBe(false);
    expect(item.fields).toHaveLength(128);
    expect(item.fields[0]).toEqual({ field: 'role', status: 'direct', line: 2 });
    expect(item.fields[1]).toEqual({ field: 'key0', status: 'unknown', line: 1, issue: 'presence_only' });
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
