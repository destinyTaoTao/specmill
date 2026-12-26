import { execFileSync } from 'node:child_process';
import { isAbsolute, posix } from 'node:path';
import type { ImpactDiff, ImpactFile } from '../shared/impact.js';
import { linkedTests } from '../shared/test-links.js';
import { bindings, type LocalCase } from './test-mapping.js';
import { suggestSources, type SourceDiff } from './source-suggestions.js';

export type ImpactParsers = {
  python?: string; typescript?: string;
  report?: { linked: ReadonlyMap<string, LocalCase>; paths: string[] };
};

const fullSha = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
type Owners = Map<string, Set<string>>;

function git(args: string[], input?: string, maxBuffer = 4 * 1024 * 1024) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  return decode.decode(execFileSync('git', ['--no-replace-objects', '--literal-pathspecs', ...args], {
    env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
      GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    input, maxBuffer, timeout: 15000, windowsHide: true, stdio: 'pipe',
  }));
}

// Keep non-regular paths for ambiguity checks, but never follow a symlink or read a submodule.
export function gitBlobs(commit: string) {
  if (!fullSha.test(commit)) throw new Error('Expected a full commit');
  const blobs = new Map<string, string | null>();
  const entries = git(['ls-tree', '-rz', '--full-tree', commit]).split('\0');
  if (entries.pop() !== '') throw new Error('Incomplete tree');
  for (const entry of entries) {
    const tab = entry.indexOf('\t');
    const match = /^100(?:644|755) blob ([a-f0-9]{40}(?:[a-f0-9]{24})?)$/.exec(entry.slice(0, tab));
    blobs.set(entry.slice(tab + 1), match?.[1] ?? null);
  }
  return blobs;
}

function repoPath(value: unknown, fromGit = false) {
  if (typeof value !== 'string' || !value.trim() || value.length > 512) throw new Error('Invalid repository path');
  const path = fromGit ? value : value.replaceAll('\\', '/');
  if (/[\\:\p{Cc}\p{Cs}]/u.test(path) || path.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('Invalid repository path');
  }
  return path;
}

function assign(owners: Owners, path: string, key: string) {
  if (!owners.has(path)) owners.set(path, new Set());
  owners.get(path)!.add(key);
}

function explicitOwners(keys: Set<string>, paths?: Buffer): Owners {
  const owners: Owners = new Map();
  if (!paths) return owners;
  const entries: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(paths));
  if (!Array.isArray(entries) || !entries.length || entries.length > 1000) throw new Error('Invalid impact map');
  const remaining = new Set(keys);
  for (const entry of entries) {
    if (!entry || !remaining.delete(entry.key) || Object.keys(entry).length !== 2 ||
        !Array.isArray(entry.paths) || !entry.paths.length) throw new Error('Invalid impact mapping');
    for (const raw of entry.paths) {
      const path = repoPath(raw);
      if (owners.get(path)?.has(entry.key)) throw new Error('Duplicate path');
      assign(owners, path, entry.key);
    }
  }
  return owners;
}

function changedFiles(base: string, commit: string, spec?: string) {
  const tokens = git(['diff-tree', '--no-commit-id', '-r', '-z', '--name-status', '--no-relative',
    '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', '--find-renames=50%', '-l500', base, commit, '--']).split('\0');
  if (tokens.pop() !== '') throw new Error('Incomplete diff');
  const files: ImpactFile[] = [];
  for (let i = 0; i < tokens.length;) {
    if (files.length >= 500) throw new Error('Too many changed files');
    const status = tokens[i++];
    const first = repoPath(tokens[i++], true);
    if (/^R(?:100|0\d\d)$/.test(status)) {
      const path = repoPath(tokens[i++], true);
      files.push({ status: 'R', previousPath: first, path, keys: [], spec: first === spec || path === spec });
    } else if (status === 'A' || status === 'M' || status === 'D' || status === 'T') {
      files.push({ status, path: first, keys: [], spec: first === spec });
    } else throw new Error('Unsupported diff status');
  }
  return files;
}

const readBlob = (oid: string) => git(['cat-file', 'blob', oid], undefined, 1024 * 1024).replace(/^\uFEFF/, '');

function sourceDiff(base: string, blobs: ReturnType<typeof gitBlobs>) {
  let previous: ReturnType<typeof gitBlobs> | undefined;
  return (file: ImpactFile): SourceDiff => {
    const after = blobs.get(file.path)!;
    const commit = readBlob(after);
    if (file.status === 'A') return { commit, hunks: [] };
    previous ??= gitBlobs(base);
    const before = previous.get(file.previousPath ?? file.path);
    if (!before) throw new Error('No regular base file');
    if (before === after) return { commit, base: commit, hunks: [] };
    const old = readBlob(before);
    // Comparing blob IDs keeps rename handling independent of path filters and path-based diff drivers.
    const patch = git(['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--text',
      '--unified=0', '--inter-hunk-context=0', before, after]);
    const hunks: SourceDiff['hunks'] = [];
    for (const line of patch.split('\n')) {
      if (!line.startsWith('@@')) continue;
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!m) throw new Error('Unexpected Git hunk');
      hunks.push({ base: [+m[1], Number(m[2] ?? 1)], commit: [+m[3], Number(m[4] ?? 1)] });
    }
    if (!hunks.length) throw new Error('No changed lines');
    return { commit, base: old, hunks };
  };
}

function addTestOwners(owners: Owners, diff: ImpactDiff, keys: Set<string>, tests: Buffer, parsers: ImpactParsers) {
  const mapped = new Map<string, {test: string; path: string}>();
  // Test ownership remains valid even when no implementation needs static analysis.
  const candidates = diff.files.filter(file => !file.spec && file.status !== 'D');
  const python = parsers.python && candidates.some(file => file.path.endsWith('.py'));
  const typescript = parsers.typescript && candidates.some(file => /\.[mc]?[jt]sx?$/.test(file.path));
  const names = new Set<string>();
  const renamed = new Map<string, string>();
  for (const { path, previousPath } of diff.files) {
    names.add(posix.basename(path));
    if (previousPath) {
      names.add(posix.basename(previousPath));
      renamed.set(previousPath, path);
    }
  }
  const aliases: Owners = new Map();
  for (const { key, test } of bindings([], tests).entries) {
    if (!keys.has(key)) continue;
    const vitest = /^([^#\\/]{1,512}\.[mc]?[jt]sx?)#[\s\S]+@[0-9a-f]{64}$/.exec(test);
    if (vitest) {
      if (names.has(vitest[1]) || typescript) assign(aliases, vitest[1], key);
      if (typescript) mapped.set(key, { test, path: '' });
    } else if (test.length <= 4096) {
      const parts = test.split('.');
      if (parts.length >= 3 && parts.every(part => /^[A-Za-z_]\w*$/.test(part))) {
        const path = parts.slice(0, -2).join('/') + '.py';
        assign(owners, path, key);
        if (python && parts.at(-1)!.startsWith('test')) mapped.set(key, { test, path });
      }
    }
  }
  if (!aliases.size) return mapped;

  // A Vitest ID exposes only the basename. Include unchanged siblings in both trees before using that hint.
  const unique = new Map<string, string | null>();
  for (const tree of [diff.base, diff.commit]) {
    let paths: string;
    try { paths = git(['ls-tree', '-rz', '--name-only', '--full-tree', tree]); }
    catch (error) {
      // A large tree prevents basename inference. Exact path mappings remain usable.
      if ((error as NodeJS.ErrnoException).code === 'ENOBUFS') return mapped;
      throw error;
    }
    for (const path of paths.split('\0')) {
      const name = posix.basename(path);
      if (!aliases.has(name)) continue;
      const target = tree === diff.base ? renamed.get(path) ?? path : path;
      if (!unique.has(name)) unique.set(name, target);
      else if (unique.get(name) !== target) unique.set(name, null);
    }
  }
  for (const [name, path] of unique) {
    if (path) for (const key of aliases.get(name)!) {
      assign(owners, path, key);
      const test = mapped.get(key);
      if (test && posix.basename(path) === name) test.path = path;
    }
  }
  return mapped;
}

export function analyzeImpact(base: string, criteria: string[], paths?: Buffer, tests?: Buffer, specPath?: string,
  parsers: ImpactParsers = {}): ImpactDiff {
  if (!fullSha.test(base)) throw new Error('Expected a full base commit');
  for (const parser of [parsers.python, parsers.typescript]) {
    if (parser !== undefined && (!isAbsolute(parser) || !tests)) throw new Error('Expected a test map and absolute parser paths');
  }
  const spec = specPath === undefined ? undefined : repoPath(specPath);
  const keys = new Set(criteria.flatMap(text => linkedTests(text) ?? []));
  const owners = explicitOwners(keys, paths);
  const commit = git(['rev-parse', '--verify', 'HEAD']).trim();
  if (!fullSha.test(commit) || base.length !== commit.length ||
    git(['cat-file', '--batch-check=%(objectname) %(objecttype)'], base + '\n' + commit + '\n').trim() !==
      [base, commit].map(id => id + ' commit').join('\n')) throw new Error('Expected commit objects');
  const files = changedFiles(base, commit, spec);
  const diff: ImpactDiff = { base, commit, files };
  const mapped = tests && addTestOwners(owners, diff, keys, tests, parsers);
  for (const file of files) {
    const matches = new Set(owners.get(file.path));
    if (file.previousPath) for (const key of owners.get(file.previousPath) ?? []) matches.add(key);
    file.keys = [...matches].sort();
  }
  if (mapped?.size && files.length) {
    const blobs = gitBlobs(commit);
    const suggestions = suggestSources(files, mapped, parsers, blobs, readBlob, sourceDiff(base, blobs));
    if (suggestions.length) diff.suggestions = suggestions;
  }
  return diff;
}
