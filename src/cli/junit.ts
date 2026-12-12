import { spawnSync } from 'node:child_process';
import { win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { testKeyFromTitle, testKeyPattern } from '../shared/test-links.js';

type Result = 'passed' | 'failed' | 'skipped';
type Row = [string, string, string, Result];
const keyPattern = new RegExp('^' + testKeyPattern + '$');

function testMap(bytes?: Buffer) {
  const links = new Map<string, string>();
  const keys = new Set<string>();
  if (!bytes) return { links, keys };
  const entries: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (!Array.isArray(entries) || !entries.length || entries.length > 1000) throw new Error('Invalid test map');
  for (const entry of entries) {
    const { key, test } = entry ?? {};
    if (typeof key !== 'string' || !keyPattern.test(key) || typeof test !== 'string' || !test.trim() ||
        keys.has(key) || links.has(test) || Object.keys(entry).length !== 2) throw new Error('Invalid test mapping');
    links.set(test, key);
    keys.add(key);
  }
  return { links, keys };
}

// The CLI invokes only the packaged reader, with no shell or project imports.
export function readJUnitReport(bytes: Buffer, python: string, mapping?: Buffer) {
  const { links, keys } = testMap(mapping);
  const reader = fileURLToPath(new URL('../../python/read_junit.py', import.meta.url));
  const parsed = spawnSync(python, ['-I', '-S', '-B', reader], {
    input: bytes, timeout: 15000, maxBuffer: 32 * 1024 * 1024, windowsHide: true,
  });
  if (parsed.error || parsed.status !== 0) throw new Error('Cannot read JUnit XML');
  const { cases, consistent } = JSON.parse(parsed.stdout.toString('utf8')) as { cases: Row[]; consistent: boolean };
  const used = new Set<string>();
  const tests = cases.flatMap(([group, name, path, result]) => {
    if (!name.trim() || !['passed', 'failed', 'skipped'].includes(result)) throw new Error('Invalid test');
    const id = group ? group + '.' + name : name;
    const tagged = testKeyFromTitle(name);
    const alias = links.get(id);
    if (tagged && tagged !== alias && (alias || keys.has(tagged))) throw new Error('Conflicting test keys');
    const key = alias ?? tagged;
    if (!key) return [];
    if (used.has(key)) throw new Error('Duplicate test key');
    used.add(key);
    return [{ key, file: win32.basename(path) || 'junit.xml', result }];
  });
  return {
    framework: 'junit' as const, tests, success: consistent === true && cases.every(row => row[3] !== 'failed'),
    ...(consistent !== true && { inconsistentSuite: true }),
  };
}
