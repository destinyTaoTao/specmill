import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { isAbsolute, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sourceSymbolPattern, type FunctionImpact, type ImpactFile, type SourceSuggestion } from '../shared/impact.js';
import type { ImpactParsers } from './impact.js';
import { vitestFunctionRanges, vitestReferences } from './vitest-references.js';

export type SourceReference = Pick<SourceSuggestion, 'line' | 'reason' | 'symbol'> & { module: string; lookup?: string };
export type FunctionRange = { start: number; end: number };
export type SourceDiff = {
  commit: string; base?: string;
  hunks: { base: [start: number, count: number]; commit: [start: number, count: number] }[];
};
type Method = {
  references: SourceReference[];
  calls: { target: string; line: number; path: string[]; fields: string[] }[];
};
type Blobs = Map<string, string | null>;
const sourceSymbol = new RegExp(sourceSymbolPattern);

function inspectPython(python: string, request: object) {
  if (!isAbsolute(python)) throw new Error('Expected an absolute Python path');
  const reader = fileURLToPath(new URL('../../python/suggest_sources.py', import.meta.url));
  const parsed = spawnSync(python, ['-I', '-S', '-B', reader], {
    input: JSON.stringify(request), timeout: 15000, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
  });
  if (parsed.error || parsed.status !== 0) throw new Error('Cannot resolve unittest imports');
  return JSON.parse(parsed.stdout.toString('utf8'));
}

export function inspectUnittest(python: string, source: string, tests: string[], mutations = false): Method[] {
  const methods = inspectPython(python, { source, tests, mutations });
  if (!Array.isArray(methods) || methods.length !== tests.length ||
      methods.some(method => !Array.isArray(method?.references) || !Array.isArray(method.calls))) {
    throw new Error('Invalid unittest inspection');
  }
  return methods;
}

const unknown: FunctionImpact = { status: 'unknown' };
function locateFunctions(file: ImpactFile, diff: SourceDiff, parsers: ImpactParsers) {
  const sources = diff.base === undefined || diff.base === diff.commit ? [diff.commit] : [diff.commit, diff.base];
  // Git numbers LF-delimited lines. Defer when an AST could count a different set of line breaks.
  if (sources.some(source => /\r(?!\n)|[\u2028\u2029]/.test(source))) return () => unknown;
  const ranges: Map<string, FunctionRange | undefined>[] = file.path.endsWith('.py')
    ? inspectPython(parsers.python!, { sources }).map((items: Record<string, FunctionRange>) => new Map(Object.entries(items)))
    : sources.map(source => vitestFunctionRanges(createRequire(import.meta.url)(parsers.typescript!), source, file.path));
  const [current, previous = current] = ranges;
  function hit(side: 'base' | 'commit', range: FunctionRange): FunctionImpact | undefined {
    for (const hunk of diff.hunks) {
      const [start, count] = hunk[side];
      if (start > range.end) break;
      // A zero-length span points *between* lines and does not touch either neighbouring function.
      if (count && start + count > range.start) {
        return { status: 'hit', side, ...range, changed: Math.max(start, range.start) };
      }
    }
  }
  return (symbol: string): FunctionImpact => {
    const range = current.get(symbol);
    const old = previous.get(symbol);
    if (!range) {
      // The test may still import a function which was removed in its entirety.
      if (old && !current.has(symbol) && diff.hunks.some(({ base: [start, count], commit }) =>
        !commit[1] && start <= old.start && start + count > old.end)) {
        return { status: 'hit', side: 'base', ...old, changed: old.start };
      }
      return unknown;
    }
    if (file.status === 'A') return { status: 'hit', side: 'commit', ...range, changed: range.start };
    const direct = hit('commit', range);
    if (direct) return direct;
    if (!old) return unknown;
    return hit('base', old) ?? { status: 'miss', ...range };
  };
}

function functionLookup(parsers: ImpactParsers, diff: (file: ImpactFile) => SourceDiff) {
  const cache = new Map<string, (symbol: string) => FunctionImpact>();
  return (file: ImpactFile, symbol: string) => {
    let locate = cache.get(file.path);
    if (!locate) {
      if (cache.size >= 16) return unknown;
      try { locate = locateFunctions(file, diff(file), parsers); }
      catch {
        // A missing base blob, oversized implementation or parser failure cannot invalidate the file hint.
        locate = () => unknown;
      }
      cache.set(file.path, locate);
    }
    return locate(symbol);
  };
}

function unique(blobs: Blobs, candidates: string[]) {
  // Include unchanged files, even when only one of the possible modules changed.
  const paths = candidates.filter(path => blobs.has(path));
  if (paths.length === 1 && blobs.get(paths[0])) return paths[0];
}

export function pythonSource(blobs: Blobs, module: string) {
  if (!/^[a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*$/.test(module)) return;
  const path = module.replaceAll('.', '/');
  return unique(blobs, [path + '.py', path + '/__init__.py', 'src/' + path + '.py', 'src/' + path + '/__init__.py']);
}

function relativeSource(blobs: Blobs, testPath: string, module: string) {
  if (!/^\.\.?\//.test(module) || /[\\?#:]/.test(module)) return;
  const path = posix.join(posix.dirname(testPath), module);
  if (path === '..' || path.startsWith('../')) return;
  const ext = posix.extname(path);
  if (!ext) {
    const extensions = ['.ts', '.js', '.tsx', '.jsx', '.mts', '.mjs', '.cts', '.cjs'];
    return unique(blobs, extensions.flatMap(suffix => [path + suffix, path + '/index' + suffix]));
  }
  if (/^\.[mc]?jsx?$/.test(ext)) {
    const ts = path.slice(0, -ext.length) + ext.replace('j', 't');
    return unique(blobs, ext === '.js' ? [path, ts, ts + 'x'] : [path, ts]);
  }
  if (/^\.[mc]?tsx?$/.test(ext)) return unique(blobs, [path]);
}

export function suggestSources(files: ImpactFile[], mapped: Map<string, {test: string; path: string}>,
  parsers: ImpactParsers, blobs: Blobs, read: (oid: string) => string, diff: (file: ImpactFile) => SourceDiff) {
  const locate = functionLookup(parsers, diff);
  const rank = { hit: 2, miss: 1, unknown: 0 };
  const testPaths = new Set(Array.from(mapped.values(), item => item.path));
  const candidates = files.filter(file => !file.spec && file.status !== 'D' && !testPaths.has(file.path) && blobs.get(file.path));
  const pythonFiles = candidates.filter(file => file.path.endsWith('.py'));
  const vitestFiles = candidates.filter(file => /\.[mc]?[jt]sx?$/.test(file.path));
  const changed = new Map(candidates.map(file => [file.path, file]));
  const { report } = parsers;
  const selected = new Set(report?.paths.map(path => path.replaceAll('\\', '/')));
  const grouped = new Map<string, {key: string; test: string; ancestors?: string[]}[]>();
  for (const [key, { test, path }] of mapped) {
    if (!blobs.get(path) || path.length > 512 || /[\\:\p{Cc}\p{Cs}]/u.test(path)) continue;
    const item = report?.linked.get(key);
    // The map and Git tree select the file. A supplied report must confirm this exact case.
    if (report && (item?.id !== test || (item.path && resolve(item.path) !== resolve(path)) ||
        (selected.size && !selected.has(path)))) continue;
    const implementations = path.endsWith('.py') ? pythonFiles : vitestFiles;
    if (!implementations.some(file => !file.keys.includes(key))) continue;
    if (!grouped.has(path)) grouped.set(path, []);
    grouped.get(path)!.push({ key, test, ancestors: item?.ancestors });
  }
  if (grouped.size > 16) throw new Error('Too many test files');
  const result: SourceSuggestion[] = [];
  for (const [testPath, cases] of grouped) {
    const source = read(blobs.get(testPath)!);
    const python = testPath.endsWith('.py');
    const references = python
      ? inspectUnittest(parsers.python!, source, cases.map(item => item.test)).map(method => method.references)
      : vitestReferences(createRequire(import.meta.url)(parsers.typescript!), source, testPath,
        cases.map(({ test, ancestors }) => ({ title: test.slice(test.indexOf('#') + 1, -65), ancestors })));
    for (const [i, { key }] of cases.entries()) {
      const best = new Map<string, SourceSuggestion>();
      for (const { module, line, reason, symbol, lookup } of references[i]) {
        if (symbol.length > 255 || !sourceSymbol.test(symbol)) continue;
        const path = python ? pythonSource(blobs, module) : relativeSource(blobs, testPath, module);
        const file = path && changed.get(path);
        if (!file || file.keys.includes(key)) continue;
        const functionImpact = locate(file, lookup ?? symbol);
        const previous = best.get(path);
        if (!previous || rank[functionImpact.status] > rank[previous.functionImpact!.status] ||
            (previous.functionImpact!.status === functionImpact.status && previous.reason === 'import' && reason === 'call')) {
          best.set(path, { key, path, testPath, line, reason, symbol, functionImpact });
        }
      }
      result.push(...best.values());
      if (result.length > 256) throw new Error('Too many source suggestions');
    }
  }
  return result;
}
