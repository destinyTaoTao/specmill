import { describe, expect, it } from 'vitest';
import { mappedTests, suggestMappings, type LocalCase } from '../../src/cli/test-mapping.js';

function sample(title: string, group = 'tests.Profiles'): LocalCase {
  return { title, id: group + '.' + title, file: 'junit.xml', result: 'passed' };
}

const criteria = (...keys: string[]) => keys.map((key, index) => ({ index: index + 1, text: '[test:' + key + '] 检查' }));

describe('read-only test mapping suggestions', () => {
  it('uses full names for the draft, preserves existing mappings and does not suggest failed tests as passing', () => {
    const existing = Buffer.from('[{"key":"kept","test":"tests.Profiles.test_keep"}]');
    const tests = [sample('test_keep'), { ...sample('test_recent_limit'), result: 'failed' as const }, sample('[sort] ordering')];
    const result = suggestMappings(criteria('kept', 'recent.limit', 'sort', 'missing'), tests, existing);
    expect(result.suggestions.map(row => row.status)).toEqual(['linked', 'suggested', 'linked', 'missing']);
    expect(result.draft).toEqual([{ key: 'kept', test: 'tests.Profiles.test_keep' }, { key: 'recent.limit', test: 'tests.Profiles.test_recent_limit' }]);
    expect(mappedTests(tests, existing).map(t => t.key)).toEqual(['kept', 'sort']);
    expect(mappedTests(tests, Buffer.from(JSON.stringify(result.draft)))[1]).toEqual({ key: 'recent.limit', result: 'failed', file: 'junit.xml' });
  });

  it('keeps same-method collisions, partial parameter sets and two keys for one test out of the draft', () => {
    const tests = [sample('test_visible'), sample('test_visible', 'tests.Other'), sample('test_sort[one]'), sample('test_run_timeout')];
    const result = suggestMappings(criteria('visible', 'sort', 'one.timeout', 'two.timeout'), tests);
    expect(result.draft).toEqual([]);
    expect(result.suggestions.map(row => row.status)).toEqual(['ambiguous', 'ambiguous', 'ambiguous', 'ambiguous']);
    expect(result.suggestions[0].candidates).toEqual(['tests.Profiles.test_visible', 'tests.Other.test_visible']);
    expect(result.suggestions[1].candidates).toEqual(['tests.Profiles.test_sort[one]']);
  });

  it('never replaces an absent original mapping with a near match, and requires one distinct identity', () => {
    const old = Buffer.from('[{"key":"visible","test":"old.test_visible"}]');
    const result = suggestMappings(criteria('visible'), [sample('test_visible')], old);
    expect(result.suggestions[0]).toMatchObject({ status: 'stale', candidates: ['tests.Profiles.test_visible'] });
    expect(result.added).toBe(0);
    expect(result.draft[0].test).toBe('old.test_visible');
    const aliases = Buffer.from('[{"key":"visible","test":"tests.Profiles.test_visible"}]');
    expect(() => mappedTests([sample('test_visible'), sample('test_visible')], aliases)).toThrow();
    expect(() => mappedTests([sample('[visible] other')], aliases)).toThrow();
  });

  it('refuses unbounded tokenization without silently ignoring a possible duplicate', () => {
    expect(() => suggestMappings(criteria('visible'), [sample('test_visible'), sample('x '.repeat(3000) + 'visible')])).toThrow();
  });
});
