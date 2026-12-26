import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { basename, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requestedAssertions, validChecks, type SourceChecks } from '../shared/assertions.js';
import { linkedTests } from '../shared/test-links.js';
import type { CoverageTest } from '../shared/field-coverage.js';
import type { LocalCase } from './test-mapping.js';
import { inspectVitest, inventoryVitest } from './vitest-assertions.js';

export type Inspection = { commit: string; paths: string[]; criteria: { text: string }[]; typescript?: string };

function git(...args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  return execFileSync('git', ['--no-replace-objects', '--literal-pathspecs', ...args], {
    env: { ...env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0' },
    maxBuffer: 1024 * 1024, timeout: 15000, windowsHide: true, stdio: 'pipe',
  });
}

// Only explicit ordinary Git blobs. Paths from a report are used for identity checks, never as read instructions.
export function readSource(commit: string, path: string) {
  const entry = git('ls-tree', '-z', commit, '--', path).toString('utf8');
  const match = /^100(?:644|755) blob ([a-f0-9]{40}(?:[a-f0-9]{24})?)\t([^\0]+)\0$/.exec(entry);
  if (!match || match[2] !== path) throw new Error('Not a regular tracked file');
  const bytes = git('cat-file', 'blob', match[1]);
  return { source: new TextDecoder('utf-8', { fatal: true }).decode(bytes), sha256: createHash('sha256').update(bytes).digest('hex') };
}

type Request = { key: string; test: LocalCase; fields: string[] };
function inspectPython(python: string, source: string, requests: Request[], inventory = false): unknown {
  const reader = fileURLToPath(new URL('../../python/check_assertions.py', import.meta.url));
  const tests = requests.map(({ test, fields }) => ({ id: test.id, fields }));
  const parsed = spawnSync(python, ['-I', '-S', '-B', reader], {
    input: JSON.stringify({ source, tests, inventory }), timeout: 15000, maxBuffer: (inventory ? 16 : 8) * 1024 * 1024, windowsHide: true,
  });
  if (parsed.error || parsed.status !== 0) throw new Error('Cannot inspect unittest');
  return JSON.parse(parsed.stdout.toString('utf8'));
}

function* sourceBatches({ paths, commit, typescript }: Inspection, requested: Map<string, Set<string>>, linked: Map<string, LocalCase>, python?: string) {
  if (paths.length > 16 || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(commit) ||
      (python ? typescript !== undefined : !typescript || !isAbsolute(typescript))) throw new Error('Invalid scan arguments');
  const seen = new Set<string>();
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
      if (seen.has(key)) throw new Error('Duplicate source');
      seen.add(key);
      requests.push({ key, test, fields: [...fields] });
    }
    if (!requests.length) throw new Error('Source has no mapped assertions');
    yield { ...readSource(commit, path), file: basename(path), requests };
  }
}

export function inspectSources(inspection: Inspection, linked: Map<string, LocalCase>, python?: string) {
  const { typescript } = inspection;
  const requested = requestedAssertions(inspection.criteria);
  const checks = new Map<string, SourceChecks>();
  for (const { file, sha256, source, requests } of sourceBatches(inspection, requested, linked, python)) {
    const findings = python ? inspectPython(python, source, requests)
      : inspectVitest(createRequire(import.meta.url)(typescript!), source,
        requests.map(({ test, fields }) => ({ title: test.title, ancestors: test.ancestors, fields })));
    if (!Array.isArray(findings) || findings.length !== requests.length) throw new Error('Invalid analysis');
    for (const [i, { key }] of requests.entries()) {
      const result = findings[i];
      if (!validChecks(result, requested.get(key)!)) throw new Error('Invalid field result');
      checks.set(key, { file, sha256, checks: result });
    }
  }
  return checks;
}

// An excerpt can introduce new candidates later. Keep only field identifiers and locations for linked cases.
export function inventorySources(inspection: Inspection, linked: Map<string, LocalCase>, python?: string): CoverageTest[] {
  const requested = new Map<string, Set<string>>();
  const tests = new Map<string, CoverageTest>();
  for (const { text } of inspection.criteria) {
    for (const key of linkedTests(text) ?? []) {
      const test = linked.get(key);
      if (!test) continue;
      requested.set(key, new Set());
      tests.set(key, { key, result: test.result });
    }
  }
  for (const { file, sha256, source, requests } of sourceBatches(inspection, requested, linked, python)) {
    const findings = python ? inspectPython(python, source, requests, true)
      : inventoryVitest(createRequire(import.meta.url)(inspection.typescript!), source,
        requests.map(({ test }) => ({ title: test.title, ancestors: test.ancestors })));
    if (!Array.isArray(findings) || findings.length !== requests.length) throw new Error('Invalid inventory');
    for (const [i, { key, test }] of requests.entries()) {
      tests.set(key, { key, result: test.result, file, sha256, inventory: findings[i] });
    }
  }
  return [...tests.values()];
}
