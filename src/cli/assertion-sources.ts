import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { basename, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requestedAssertions, validChecks, type SourceChecks } from '../shared/assertions.js';
import type { LocalCase } from './test-mapping.js';
import { inspectVitest } from './vitest-assertions.js';

export type Inspection = { commit: string; paths: string[]; criteria: { text: string }[]; typescript?: string };

function git(...args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  return execFileSync('git', ['--no-replace-objects', '--literal-pathspecs', ...args], {
    env: { ...env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0' },
    maxBuffer: 1024 * 1024, timeout: 15000, windowsHide: true, stdio: 'pipe',
  });
}

// Only explicit ordinary Git blobs. Paths from a report are used for identity checks, never as read instructions.
function readSource(commit: string, path: string) {
  const entry = git('ls-tree', '-z', commit, '--', path).toString('utf8');
  const match = /^100(?:644|755) blob ([a-f0-9]{40}(?:[a-f0-9]{24})?)\t([^\0]+)\0$/.exec(entry);
  if (!match || match[2] !== path) throw new Error('Not a regular tracked file');
  const bytes = git('cat-file', 'blob', match[1]);
  return { source: new TextDecoder('utf-8', { fatal: true }).decode(bytes), sha256: createHash('sha256').update(bytes).digest('hex') };
}

type Request = { key: string; test: LocalCase; fields: string[] };
function inspectPython(python: string, source: string, requests: Request[]): unknown {
  const reader = fileURLToPath(new URL('../../python/check_assertions.py', import.meta.url));
  const tests = requests.map(({ test, fields }) => ({ id: test.id, fields }));
  const parsed = spawnSync(python, ['-I', '-S', '-B', reader], {
    input: JSON.stringify({ source, tests }), timeout: 15000, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
  });
  if (parsed.error || parsed.status !== 0) throw new Error('Cannot inspect unittest');
  return JSON.parse(parsed.stdout.toString('utf8'));
}

export function inspectSources({ paths, commit, criteria, typescript }: Inspection, linked: Map<string, LocalCase>, python?: string) {
  if (paths.length > 16 || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(commit) ||
      (python ? typescript !== undefined : !typescript || !isAbsolute(typescript))) throw new Error('Invalid scan arguments');
  const requested = requestedAssertions(criteria);
  const checks = new Map<string, SourceChecks>();
  for (const raw of paths) {
    const path = raw.replaceAll('\\', '/');
    if (path.startsWith('-') || /[:\x00-\x1f]/.test(path) || path.split('/').some(part => !part || part === '.' || part === '..') ||
        (python ? !/^(?:[a-zA-Z_]\w*\/)*[a-zA-Z_]\w*\.py$/.test(path) : !/\.[mc]?[jt]s$/.test(path))) throw new Error('Invalid path');
    const requests: Request[] = [];
    for (const [key, fields] of requested) {
      const test = linked.get(key);
      if (!test) continue;
      const matches = python ? test.id.split('.').slice(0, -2).join('/') + '.py' === path
        : test.path && resolve(test.path) === resolve(path);
      if (!matches) continue;
      if (python && (test.title.includes('.') || (test.path && resolve(test.path) !== resolve(path)))) {
        throw new Error('Conflicting test source');
      }
      if (checks.has(key)) throw new Error('Duplicate source');
      requests.push({ key, test, fields: [...fields] });
    }
    if (!requests.length) throw new Error('Source has no mapped assertions');
    const { source, sha256 } = readSource(commit, path);
    const findings = python ? inspectPython(python, source, requests)
      : inspectVitest(createRequire(import.meta.url)(typescript!), source,
        requests.map(({ test, fields }) => ({ title: test.title, ancestors: test.ancestors, fields })));
    if (!Array.isArray(findings) || findings.length !== requests.length) throw new Error('Invalid analysis');
    for (const [i, { key }] of requests.entries()) {
      const result = findings[i];
      if (!validChecks(result, requested.get(key)!)) throw new Error('Invalid field result');
      checks.set(key, { file: basename(path), sha256, checks: result });
    }
  }
  return checks;
}
