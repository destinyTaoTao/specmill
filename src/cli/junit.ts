import { spawnSync } from 'node:child_process';
import { win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mappedTests } from './test-mapping.js';

type Result = 'passed' | 'failed' | 'skipped';
type Row = [string, string, string, Result];

// The CLI invokes only the packaged reader, with no shell or project imports.
export function readJUnitCases(bytes: Buffer, python: string) {
  const reader = fileURLToPath(new URL('../../python/read_junit.py', import.meta.url));
  const parsed = spawnSync(python, ['-I', '-S', '-B', reader], {
    input: bytes, timeout: 15000, maxBuffer: 32 * 1024 * 1024, windowsHide: true,
  });
  if (parsed.error || parsed.status !== 0) throw new Error('Cannot read JUnit XML');
  const { cases, consistent } = JSON.parse(parsed.stdout.toString('utf8')) as { cases: Row[]; consistent: boolean };
  const items = cases.map(([group, name, path, result]) => {
    if (!name.trim() || !['passed', 'failed', 'skipped'].includes(result)) throw new Error('Invalid test');
    const id = group ? group + '.' + name : name;
    // The original path stays local for source identity checks. Only the basename is reported.
    return { id, title: name, file: win32.basename(path) || 'junit.xml', result, ...(path && { path }) };
  });
  return {
    framework: 'junit' as const, cases: items, success: consistent === true && cases.every(row => row[3] !== 'failed'),
    ...(consistent !== true && { inconsistentSuite: true }),
  };
}

export function readJUnitReport(bytes: Buffer, python: string, mapping?: Buffer) {
  const { cases, ...report } = readJUnitCases(bytes, python);
  return { ...report, tests: mappedTests(cases, mapping) };
}
