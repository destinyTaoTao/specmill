import { describe, expect, it } from 'vitest';
import { readJUnitCases, readJUnitReport } from '../../src/cli/junit.js';
import { inspectSources } from '../../src/cli/assertion-sources.js';

const python = process.env.SPECMILL_TEST_PYTHON;
const read = (xml: string, map?: unknown) => readJUnitReport(Buffer.from(xml), python!,
  map === undefined ? undefined : Buffer.from(JSON.stringify(map)));
const good = '<testcase classname="profile.Normal" name="[visible] window"/>';
const suite = (item: string) => '<testsuite tests="1">' + item + '</testsuite>';

describe.runIf(python)('JUnit XML via the optional standard-library reader', () => {
  it('rejects contradictory JUnit file and module identities even if the basename matches', () => {
    const item = '<testcase classname="tests.test_a.Rows" name="test_role" file="other/test_a.py"/>';
    const { cases } = readJUnitCases(Buffer.from(suite(item)), python!);
    const criteria = [{ text: '[test:row] [assert:role] 来源角色' }];
    expect(() => inspectSources({ paths: ['tests/test_a.py'], commit: 'a'.repeat(40), criteria },
      new Map([['row', cases[0]]]), python)).toThrow('Conflicting test source');
    expect(read(suite(item), [{ key: 'row', test: 'tests.test_a.Rows.test_role' }]).tests)
      .toEqual([{ key: 'row', file: 'test_a.py', result: 'passed' }]);
  });

  it('matches complete parametrized names and strips Windows paths, params and output', () => {
    const xml = '<testsuites tests="1"><testsuite tests="1"><properties><property name="private" value="x"/></properties>' +
      '<testcase classname="private.Profile" name="test_recent[中文 &amp; a]" file="C:\\private\\recall.py">' +
      '<system-out><![CDATA[private]]></system-out></testcase></testsuite></testsuites>';
    expect(read(xml, [{ key: 'limit', test: 'private.Profile.test_recent[中文 & a]' }])).toEqual({
      framework: 'junit', success: true, tests: [{ key: 'limit', file: 'recall.py', result: 'passed' }],
    });
    expect(read(xml, [{ key: 'limit', test: 'test_recent' }]).tests).toHaveLength(0);
  });

  it('withholds passing evidence for unmatched errors and inconsistent suite totals', () => {
    for (const xml of [
      '<testsuite tests="2">' + good + '<testcase name="other"><error>trace</error></testcase></testsuite>',
      '<testsuites failures="1">' + suite(good) + '</testsuites>',
      '<testsuite tests="2">' + good + '</testsuite>',
      '<testsuite tests="1" status="failed">' + good + '</testsuite>',
    ]) expect(read(xml).success).toBe(false);
    expect(read(suite('<testcase name="[item]"><failure/></testcase>')).tests[0].result).toBe('failed');
  });

  it('refuses DTDs, ambiguous status, duplicate identities and incomplete reports', () => {
    for (const xml of [
      '<!DOCTYPE testsuite [<!ENTITY a "value">]>' + suite(good), '<testsuite tests="1">' + good,
      '<testsuite tests="0"/>', '<testsuite>' + good + '</testsuite>', '<testsuite tests="2">' + good + good + '</testsuite>',
      suite('<testcase name="[item]" status="notrun"/>'), suite('<testcase name="[item]"><rerunFailure/></testcase>'),
      suite('<testcase name="[item]" skipped="true"/>'), suite('<testcase name="[item]" disabled="true"/>'),
      suite('<testcase name="[item]"><skipped/><failure/></testcase>'),
    ]) expect(() => read(xml)).toThrow();
  });

  it('rejects conflicting aliases and does not mistake a different class for the same test', () => {
    const tagged = { key: 'other', test: 'profile.Normal.[visible] window' };
    const first = { key: 'a', test: 'profile.Normal.test_empty' };
    for (const map of [[tagged], [first, first], [first, { ...first, key: 'b' }],
      [first, { ...first, test: 'other' }], [{ ...first, key: 'a b' }], []]) {
      expect(() => read(suite(good), map)).toThrow();
    }
    expect(read(suite('<testcase classname="profile.Other" name="test_empty"/>'), [first]).tests).toEqual([]);
    expect(() => read(suite('<testcase name="[a] wrong method"/>'), [first])).toThrow();
  });
});
