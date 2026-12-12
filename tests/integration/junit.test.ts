import { describe, expect, it } from 'vitest';
import { readJUnitReport } from '../../src/cli/junit.js';

const python = process.env.SPECMILL_TEST_PYTHON;
const read = (xml: string, map?: unknown) => readJUnitReport(Buffer.from(xml), python!,
  map === undefined ? undefined : Buffer.from(JSON.stringify(map)));
const good = '<testcase classname="profile.Normal" name="[visible] window"/>';
const suite = (item: string) => '<testsuite tests="1">' + item + '</testsuite>';

describe.runIf(python)('JUnit XML via the optional standard-library reader', () => {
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
