import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, realpath, rename } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { Round, Ticket } from '../../shared/studio.js';
import { comparisonFiles } from '../../shared/studio-comparison.js';
import { taskInputs } from '../../shared/studio-inputs.js';
import { currentSpecs, deliveryFiles, type ProjectComparison, type SpecBook } from '../../shared/studio-specs.js';
import { pathKey } from '../workspace/git.js';
import { checkedPath, safePath } from './files.js';
import { detectRunner } from './test-detection.js';
import { sameJavaTokens } from './java-format.js';
import { directory, existingDirectory, inside, regular } from './paths.js';
import { requireThat, StudioError } from './validation.js';

const nul = process.platform === 'win32' ? 'NUL' : '/dev/null';
const objectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const split = (value: string) => value.split('\0').filter(Boolean);
const oid = (s: string) => {
  requireThat(objectId.test(s.trim()), 'INVALID_SHA', '无法确定代码版本。');
  return s.trim();
};
export function minimalEnvironment() {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['PATH', 'PATHEXT', 'SystemRoot', 'COMSPEC', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
    'TEMP', 'TMP', 'TMPDIR', 'LANG']) if (process.env[key]) env[key] = process.env[key];
  return env;
}
type EolPolicy = 'false' | 'true' | 'input';
// Match the original checkout's line-ending rules without loading unrelated
// user/system settings into the isolated clone or the update commands.
async function sourceEol(cwd: string): Promise<EolPolicy> {
  return new Promise((resolve, reject) => {
    execFile('git', ['config', '--default', 'false', '--get', 'core.autocrlf'],
      { cwd, env: minimalEnvironment(), windowsHide: true, timeout: 15000, encoding: 'utf8', maxBuffer: 1024 },
      (error, raw) => {
        const value = raw?.trim().toLowerCase();
        if (!error && ['true', 'yes', 'on', '1'].includes(value)) return resolve('true');
        if (!error && ['false', 'no', 'off', '0'].includes(value)) return resolve('false');
        if (!error && value === 'input') return resolve('input');
        reject(new StudioError('GIT_CONFIG', '无法识别原项目的 Git 换行设置，请检查 core.autocrlf。'));
      });
  });
}
export async function git(cwd: string, args: string[], input?: string, signal?: AbortSignal, eol: EolPolicy = 'false') {
  signal?.throwIfAborted();
  const env = { ...minimalEnvironment(), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: nul,
    GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_ALLOW_PROTOCOL: 'file', GIT_LITERAL_PATHSPECS: '1' };
  const options = ['-c', 'core.hooksPath=' + nul, '-c', 'core.autocrlf=' + eol, '-c', 'core.symlinks=false',
    '-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false', '-c', 'core.longpaths=true',
    '-c', 'user.name=SpecMill', '-c', 'user.email=studio@specmill.invalid', '-c', 'commit.gpgSign=false'];
  return new Promise<string>((resolve, reject) => {
    const child = execFile('git', [...options, ...args], { cwd, env, windowsHide: true, timeout: 120000, signal,
      maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      if (args[0] === 'grep' && error.code === 1 && !stderr && !stdout) return resolve('');
      const messages: Record<string, string> = {
        clone: '复制 Git 仓库失败，请检查本地仓库、磁盘空间和目录权限。',
        worktree: '新建工作目录失败，请检查磁盘空间和路径长度。',
        apply: '代码无法安全合并。请检查文件冲突、路径和源项目当前版本。',
        diff: '无法读取差异，改动可能过大或版本不存在。',
        commit: '无法保存改动。请检查文件内容和分配范围。',
      };
      reject(new StudioError('GIT_ERROR', messages[args[0]] ?? 'Git 操作失败。请检查仓库完整性和本机 Git。'));
    });
    child.stdin?.on('error', () => { /* execFile reports failures through its callback. */ });
    child.stdin?.end(input);
  });
}
export async function head(cwd: string) { return oid(await git(cwd, ['rev-parse', '--verify', 'HEAD'])); }
async function tree(cwd: string, commit: string) {
  return oid(await git(cwd, ['rev-parse', '--verify', oid(commit) + '^{tree}']));
}
// One tree read per commit, including tree IDs for file-to-folder changes.
// A deletion is only equivalent when no file obstructs its parent path.
async function fileState(repo: string, target: string, regularFiles?: Set<string>) {
  const entries = new Map<string, string>();
  for (const line of split(await git(repo, ['ls-tree', '-r', '-t', '-z', oid(target)]))) {
    const tab = line.indexOf('\t');
    const path = line.slice(tab + 1);
    entries.set(path, line.slice(0, tab));
    if (regularFiles && line.startsWith('100') && safePath(path)) regularFiles.add(path);
  }
  return (path: string) => {
    const entry = entries.get(path);
    if (entry) return entry;
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
      const parent = entries.get(path.slice(0, i));
      if (parent && !parent.startsWith('040000 ')) return 'blocked ' + i + ' ' + parent;
    }
    return 'absent';
  };
}
export async function matchesDelivery(repo: string, commit: string, previousRepo: string, delivered: Round) {
  if (!delivered.target || !delivered.files?.length) return false;
  const paths = deliveryFiles(delivered);
  let expected = delivered.fileStates;
  if (!expected) {
    existingDirectory(dirname(previousRepo), basename(previousRepo), '.git');
    expected = paths.map(await fileState(previousRepo, delivered.target));
  }
  const current = await fileState(repo, commit);
  return paths.length === expected.length && paths.every((path, i) => current(path) === expected[i]);
}

export async function compareProject(repo: string, book: SpecBook): Promise<ProjectComparison> {
  const empty = { edition: book.edition, differences: {} };
  if (!repo || !book.edition) return empty;
  try {
    if (pathKey(await realpath(repo)) !== pathKey(repo) ||
      pathKey((await git(repo, ['rev-parse', '--show-toplevel'])).trim()) !== pathKey(repo)) return empty;
    const commit = await head(repo);
    const read = await fileState(repo, commit);
    const differences: Record<string, string[]> = {};
    for (const spec of currentSpecs(book)) {
      const states = spec.fileStates;
      const paths = deliveryFiles(spec);
      if (paths.length && states?.length === paths.length)
        differences[spec.key] = paths.filter((name, i) => read(name) !== states[i]);
    }
    return await head(repo) === commit ? { ...empty, commit, differences } : empty;
  } catch (error) {
    // A missing source must never make the owner's recorded rules unreadable.
    if (error instanceof StudioError || (error as NodeJS.ErrnoException).code) return empty;
    throw error;
  }
}
async function cleanAt(cwd: string, expected: string, eol: EolPolicy = 'false') {
  requireThat(await head(cwd) === expected && !await git(cwd, ['status', '--porcelain=v1', '--untracked-files=all'], undefined, undefined, eol),
    'DIRTY', '代码版本或工作区内容发生了变化。请先保存本地工作，再使用对应版本。');
  // Status does not report changes masked by assume-unchanged or skip-worktree.
  const indexed = split(await git(cwd, ['ls-files', '-v', '-z']));
  requireThat(indexed.every(line => line.startsWith('H ')), 'DIRTY',
    'Git 索引中有跳过检查的文件。请使用完整、新建的工作目录。');
}
async function changedFiles(repo: string, from: string, to: string) {
  const args = ['diff', '--name-only', '--no-ext-diff', '--no-textconv', '--no-renames', '-z', oid(from), oid(to), '--'];
  const paths = split(await git(repo, args));
  requireThat(paths.length, 'NO_EDITS', '没有检测到有效的代码改动。');
  requireThat(paths.length <= 256 && paths.every(safePath), 'OUT_OF_SCOPE', '改动含不支持的路径或文件过多。');
  return paths;
}
async function patch(repo: string, base: string, target: string) {
  const diff = await git(repo, ['diff', '--binary', '--full-index', '--no-ext-diff', '--no-color', '--no-textconv',
    '--no-renames', oid(base), oid(target), '--']);
  requireThat(diff && !diff.includes('GIT binary patch') && !diff.includes('\uFFFD') &&
    !/^(?:old mode|new mode|new file mode|deleted file mode) (?:120000|160000)$/m.test(diff),
  'UNSUPPORTED_DIFF', '仅支持 UTF-8 文本文件改动，不能新增或修改链接、子模块。');
  requireThat(Buffer.byteLength(diff) <= 256 * 1024, 'DIFF_SIZE', '整体差异超过 256 KiB，请分成更小的需求。');
  return diff;
}
async function runnerAt(repo: string, commit: string, paths: Set<string>, focus: string[]) {
  return detectRunner(paths, focus, async path => {
    const object = oid(commit) + ':' + path;
    if (Number(await git(repo, ['cat-file', '-s', object])) > 128 * 1024) return '';
    return git(repo, ['cat-file', 'blob', object]);
  });
}

export async function catalog(repo: string, pinned?: string, suggest = false) {
  const base = pinned ? oid(pinned) : await head(repo);
  const entries = split(await git(repo, ['ls-tree', '-r', '-z', base]));
  const paths = entries.filter(x => x.startsWith('100')).map(x => x.slice(x.indexOf('\t') + 1)).filter(safePath);
  return { base, paths: paths.slice(0, 10000), limited: paths.length > 10000,
    suggestedRunner: suggest ? await runnerAt(repo, base, new Set(paths), []) : undefined,
    dirty: !pinned && !!await git(repo, ['status', '--porcelain=v1', '--untracked-files=normal'], undefined, undefined, await sourceEol(repo)) };
}

// Each issue owns one independent object database. Linked worktrees, temporary
// commits and refs live here only. Source index and branches stay untouched.
export class Repository {
  readonly dir: string;
  readonly repo: string;
  constructor(private dataDir: string, issue: Pick<Ticket, 'number'>) {
    this.dir = directory(dataDir, 'studio', 'work', String(issue.number));
    this.repo = join(this.dir, 'repo');
  }
  async prepare(source: string, issue: Ticket, signal: AbortSignal, expected?: unknown, verifyFiles?: string[]) {
    requireThat(pathKey(await realpath(source)) === pathKey(source) &&
      !inside(source, this.dataDir) && this.validSource(source), 'INVALID_REPO', '项目目录已变更，请检查路径。');
    const delivery = issue.fromDelivery && issue.previous;
    const pinned = issue.base || (delivery ? delivery.target : await head(source));
    // The clone stays at the original commit. A repair starts at the last integration.
    const start = issue.rounds.at(-1)?.parent || pinned;
    requireThat(expected === undefined || start === expected, 'BASE_MOVED', '开发起点已变化。请刷新并核对文件后再开始。');
    // Reject a bad selection before committing the issue to a private clone.
    // After a missing file is committed the same draft can be tried again.
    if (verifyFiles) await this.baselineSources(pinned, verifyFiles, source);
    if (!await lstat(this.repo).catch(() => null)) {
      const temp = join(this.dir, 'new-' + randomUUID().slice(0, 8));
      if (delivery) {
        const prior = new Repository(this.dataDir, delivery);
        existingDirectory(prior.dir, 'repo', '.git');
        await git(this.dir, ['init', '-q', '--template=', temp], undefined, signal);
        await git(temp, ['fetch', '--no-tags', '--depth=1', '--', prior.repo, oid(pinned)], undefined, signal);
        await git(temp, ['update-ref', 'HEAD', pinned], undefined, signal);
      } else {
        await git(this.dir, ['clone', '--no-checkout', '--no-local', '--no-tags', '--depth=1', '--single-branch', '--template=', '--', source, temp], undefined, signal);
      }
      requireThat(await head(temp) === pinned, 'BASE_MOVED', '项目已有新提交。请刷新并核对文件后再开始。');
      signal.throwIfAborted();
      await rename(temp, this.repo);
    }
    existingDirectory(this.dir, 'repo', '.git');
    requireThat(await head(this.repo) === pinned, 'BASE_MOVED', '仓库起点已变化，请重新创建需求，以免混入其他版本。');
    return pinned;
  }
  async worktree(base: string, prefix: string, signal: AbortSignal) {
    const dest = join(this.dir, prefix + '-' + randomUUID().slice(0, 8));
    await git(this.repo, ['worktree', 'add', '--detach', '--', dest, oid(base)], undefined, signal);
    await this.verify(dest);
    return dest;
  }
  async verify(dir: string) {
    requireThat(pathKey(dirname(dir)) === pathKey(this.dir) && inside(this.dir, dir), 'INVALID_WORKTREE', '工作目录不匹配。');
    existingDirectory(this.dir, basename(dir));
    requireThat(regular(join(dir, '.git')), 'INVALID_WORKTREE', '工作目录缺少 Git 信息。');
    const actual = (await git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim();
    requireThat(pathKey(await realpath(actual)) === pathKey(join(this.repo, '.git')), 'INVALID_WORKTREE', '工作目录不属于当前需求。');
  }
  files(parent: string, suggest = false) { return catalog(this.repo, parent, suggest); }
  async checkTarget(round: Pick<Round, 'directory' | 'target'>) {
    const dir = round.directory!;
    await this.verify(dir);
    await cleanAt(dir, round.target!);
  }
  async existingMethods(base: string, names: string[], signal: AbortSignal) {
    // Workbench numbers are local. A different installation can already have
    // used this prefix. Search the immutable starting tree, including on repair.
    const methods = names.map(name => name.match(/^[\p{ID_Continue}$]+/u)?.[0] ?? '');
    const patterns = [...new Set(methods.filter(Boolean))];
    if (!patterns.length) return [];
    const matches = await git(this.repo, ['grep', '--no-color', '--no-textconv', '-I', '-h', '-o', '-F', '-f', '-', oid(base), '--'],
      patterns.join('\n') + '\n', signal);
    const found = new Set(matches.split(/\r?\n/));
    return names.filter((_, i) => found.has(methods[i]));
  }
  async comparisonCheckout(base: string, target: string, signal: AbortSignal) {
    // Always start at the requirement's original commit, including after a repair.
    // Take the test paths from Git, never from the request or a working tree.
    const paths = comparisonFiles(await changedFiles(this.repo, base, target));
    const before = await fileState(this.repo, base);
    const after = await fileState(this.repo, target);
    requireThat(paths.length && before('pom.xml').startsWith('100') && paths.every(path => {
      const pom = path.slice(0, path.lastIndexOf('src/test/java/')) + 'pom.xml';
      return before(pom).startsWith('100') && after(pom).startsWith('100') &&
        [before(path), after(path)].every(entry => entry === 'absent' || entry.startsWith('100'));
    }), 'NO_COMPARISON', '请检查旧版模块的 pom.xml 和标准 Java 测试目录。');
    const directory = await this.worktree(base, 'compare', signal);
    await cleanAt(directory, base);
    for (const path of paths) checkedPath(directory, path);
    await git(directory, ['restore', '--source=' + oid(target), '--staged', '--worktree',
      '--pathspec-from-file=-', '--pathspec-file-nul'], paths.join('\0') + '\0', signal);
    await git(directory, ['commit', '-qm', 'SpecMill test comparison'], undefined, signal);
    const checkout = await head(directory);
    const actual = await changedFiles(this.repo, base, checkout);
    const copied = await fileState(this.repo, checkout);
    requireThat(actual.length === paths.length && paths.every((path, i) => path === actual[i] && copied(path) === after(path)),
      'OUT_OF_SCOPE', '对照副本与预期的 Java 测试改动不一致。');
    await cleanAt(directory, checkout);
    const layout = await this.mavenLayout(directory, signal);
    requireThat(layout !== 'built', 'STALE_BUILD', '旧版含构建产物，无法进行干净的对照测试。');
    return { directory, target: checkout, baseTree: layout === 'single' ? await tree(this.repo, base) : undefined };
  }
  async hasMavenOutput(dir: string, signal: AbortSignal) {
    return await this.mavenLayout(dir, signal) === 'built';
  }
  private async mavenLayout(dir: string, signal: AbortSignal) {
    // A fresh Surefire XML can still describe stale bytecode. A clean Git
    // status says nothing about ignored build directories in a reactor.
    const files = split(await git(dir, ['ls-files', '-z'], undefined, signal));
    const modules = new Set(files.filter(p => /(^|\/)pom\.xml$/.test(p)).map(p => p.slice(0, -'pom.xml'.length)));
    requireThat(modules.has(''), 'NO_POM', '当前提交的根目录没有 pom.xml，请选择其他测试方式。');
    requireThat(!files.some(path => {
      const match = /^(.*\/)?target\/(?:test-)?classes\/.+\.class$/i.exec(path);
      return match && modules.has(match[1] ?? '');
    }), 'TRACKED_CLASSES', '项目提交中包含 Maven 编译的 class 文件，请移除构建产物后重新验证，或手动测试。');
    for (const module of modules) {
      signal.throwIfAborted();
      try {
        await lstat(join(dir, module, 'target'));
        return 'built';
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    return modules.size === 1 ? 'single' : 'multi';
  }
  async assertFiles(base: string, files: string[], references: string[] = [], repo = this.repo) {
    const paths = [...files, ...references];
    const entries = split(await git(repo, ['ls-tree', '-z', oid(base), '--', ...paths]));
    requireThat(entries.every(entry => entry.startsWith('100') && paths.includes(entry.slice(entry.indexOf('\t') + 1))),
      'UNSAFE_PATH', '只能选择普通文件，请检查是否有目录、链接或子模块。');
    const missing = references.find(path => !entries.some(entry => entry.endsWith('\t' + path)));
    requireThat(!missing, 'MISSING_REFERENCE', '找不到参考文件 ' + missing + '，请重新分工并核对路径。');
  }
  // Read the original blobs, never the source working tree or files a test
  // might have written. Only these explicitly selected files go to reviewers.
  async baselineSources(target: string, paths: string[], repo = this.repo) {
    await this.assertFiles(target, [], paths, repo);
    const sources = [];
    let size = 0;
    for (const path of paths) {
      requireThat(safePath(path), 'UNSAFE_PATH', '文件路径不安全。');
      const object = oid(target) + ':' + path;
      size += Number(await git(repo, ['cat-file', '-s', object]));
      requireThat(size <= 128 * 1024, 'FILE_SIZE', '核验文件总量超过 128 KiB，请缩小范围。');
      const content = await git(repo, ['cat-file', 'blob', object]);
      requireThat(!content.includes('\0') && !content.includes('\uFFFD'), 'FILE_TYPE', path + ' 需要是 UTF-8 文本。');
      sources.push({ path, content });
    }
    return sources;
  }
  async baseline(target: string, files: string[], signal: AbortSignal) {
    const dir = await this.worktree(target, 'baseline', signal);
    await cleanAt(dir, target);
    return this.snapshot(dir, target, files);
  }
  async taskDirectory(round: Round, index: number, signal: AbortSignal) {
    const task = round.tasks[index];
    await this.assertFiles(round.parent, [...task.files, ...task.inputs ?? []], task.context);
    const groups = new Map<string, string[]>();
    for (const { from, path } of taskInputs(round.tasks, task)) {
      const source = round.tasks[from];
      requireThat(source?.status === 'done' && source.commit, 'INPUT_PENDING', '请先完成提供参考文件的任务。');
      const paths = groups.get(source.commit) ?? [];
      paths.push(path);
      groups.set(source.commit, paths);
    }
    for (const [commit, paths] of groups) await this.assertFiles(commit, [], paths);
    const directory = await this.worktree(round.parent, 'r' + round.number + 't' + (index + 1), signal);
    if (!groups.size) return { directory, start: round.parent };
    // Materialize just the selected blobs from immutable commits in a fresh
    // worktree. A peer's other edits and its uncommitted files stay private.
    for (const [commit, paths] of groups) {
      for (const path of paths) checkedPath(directory, path);
      await git(directory, ['restore', '--source=' + oid(commit), '--staged', '--worktree', '--', ...paths], undefined, signal);
    }
    const staged = split(await git(directory, ['diff', '--cached', '--no-renames', '--name-only', '-z', '--']));
    requireThat(staged.every(path => task.inputs?.includes(path)), 'OUT_OF_SCOPE', '参考文件范围有变化，请核对分工。');
    if (staged.length) await git(directory, ['commit', '-qm', 'SpecMill task inputs'], undefined, signal);
    const start = await head(directory);
    await cleanAt(directory, start);
    return { directory, start };
  }
  async collect(dir: string, parent: string, files: string[], title: string) {
    await this.verify(dir);
    await git(dir, ['merge-base', '--is-ancestor', oid(parent), 'HEAD']);
    const edits = split(await git(dir, ['diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', parent, '--']));
    const untracked = split(await git(dir, ['ls-files', '--others', '--exclude-standard', '-z']));
    const staged = split(await git(dir, ['diff', '--cached', '--no-renames', '--name-only', '-z', parent, '--']));
    const changed = [...new Set([...edits, ...untracked, ...staged])];
    requireThat(changed.length > 0, 'NO_EDITS', '没有检测到改动。请在分配的工作目录完成代码后再收集。');
    for (const name of changed) {
      requireThat(files.includes(name), 'OUT_OF_SCOPE', '发现任务范围以外的改动。请核对已分配文件再收集。');
      checkedPath(dir, name);
    }
    if (await git(dir, ['status', '--porcelain=v1', '--untracked-files=all'])) {
      await git(dir, ['add', '--all', '--', '.']);
      const paths = split(await git(dir, ['diff', '--cached', '--no-renames', '--name-only', '-z', '--']));
      requireThat(paths.length && paths.every(path => files.includes(path)), 'OUT_OF_SCOPE', '暂存区内容不符合分配范围。');
      await git(dir, ['commit', '-qm', title]);
    }
    const commit = await head(dir);
    await cleanAt(dir, commit);
    requireThat((await changedFiles(this.repo, parent, commit)).every(path => files.includes(path)),
      'OUT_OF_SCOPE', '已提交的改动超出任务范围。');
    await patch(this.repo, parent, commit);
    return commit;
  }
  async integrate(issue: Ticket, signal: AbortSignal, prior?: Round) {
    const round = issue.rounds.at(-1)!;
    const dir = await this.worktree(round.parent, 'merge' + round.number, signal);
    for (const task of round.tasks) {
      signal.throwIfAborted();
      const changes = await patch(this.repo, task.start ?? round.parent, task.commit!);
      await git(dir, ['apply', '--index', '--whitespace=nowarn', '-'], changes, signal);
    }
    await git(dir, ['commit', '-qm', 'S-' + issue.number + ' ' + issue.title + ' (' + round.number + ')']);
    return this.integrationSnapshot(dir, issue.base, await head(dir), prior);
  }
  async collectFormatting(issue: Ticket, dir: string, paths: string[], signal: AbortSignal) {
    const prior = issue.rounds.at(-1)!;
    const parent = prior.target!;
    await this.verify(dir);
    requireThat(await head(dir) === parent, 'DIRTY', '格式化目录已更换提交，请分步处理。');
    const target = await this.collect(dir, parent, paths, 'SpecMill Spring Java Format');
    const formatted = await changedFiles(this.repo, parent, target);
    const summary = await git(this.repo, ['diff', '--summary', '--no-renames', parent, target, '--']);
    requireThat(!summary && paths.length === formatted.length, 'FORMAT_SCOPE', '整理结果与格式检查列出的文件不一致。');
    const before = await this.baselineSources(parent, formatted);
    const after = await this.baselineSources(target, formatted);
    requireThat(before.every((f, i) => sameJavaTokens(f.content, after[i].content)),
      'FORMAT_UNSAFE', '无法确认格式化只改动空白，已保留原版本。请分步核对。');
    // Never run the follow-up tests in the formatter's working tree.
    const clean = await this.worktree(target, 'formatted', signal);
    await this.checkTarget(prior);
    return { ...await this.integrationSnapshot(clean, issue.base, target, prior), formatted };
  }
  private async integrationSnapshot(dir: string, base: string, target: string, prior?: Round) {
    const files = await changedFiles(this.repo, base, target);
    await patch(this.repo, base, target);
    await cleanAt(dir, target);
    const changed = new Set(files);
    const inheritedFiles = prior && deliveryFiles(prior).filter(path => !changed.has(path));
    return this.snapshot(dir, target, files, inheritedFiles);
  }
  private async snapshot(dir: string, target: string, files: string[], inheritedFiles?: string[]) {
    const tracked = new Set<string>();
    const fileStates = deliveryFiles({ files, inheritedFiles }).map(await fileState(this.repo, target, tracked));
    const suggestedRunner = await runnerAt(this.repo, target, tracked, files);
    return { target, directory: dir, files, inheritedFiles, fileStates, suggestedRunner,
      tree: suggestedRunner === 'maven' ? await tree(this.repo, target) : undefined };
  }
  async diff(issue: Ticket, target: string) {
    return patch(this.repo, issue.base, target);
  }
  private validSource(source: string) {
    return !inside(this.dataDir, source) ||
      (pathKey(dirname(source)) === pathKey(join(this.dataDir, 'studio', 'examples')) && /^[a-f0-9-]{36}$/.test(basename(source)));
  }
  async apply(issue: Ticket, source: string) {
    const round = issue.rounds.at(-1)!;
    await this.checkTarget(round);
    requireThat(pathKey(await realpath(source)) === pathKey(source) && this.validSource(source) &&
      !inside(source, this.dataDir), 'INVALID_REPO', '项目目录已变更。');
    const eol = await sourceEol(source);
    const start = issue.fromDelivery ? await head(source) : issue.base;
    if (issue.fromDelivery) {
      requireThat(await tree(source, start) === await tree(this.repo, issue.base), 'NEED_PREVIOUS',
        '请先将上次交付完整合入项目并提交，或下载本次补丁自行合并。');
    }
    await cleanAt(source, start, eol);
    for (const name of await changedFiles(this.repo, issue.base, round.target!)) checkedPath(source, name);
    const diff = await this.diff(issue, round.target!);
    await git(source, ['apply', '--check', '--whitespace=nowarn', '-'], diff, undefined, eol);
    await cleanAt(source, start, eol);
    await git(source, ['apply', '--whitespace=nowarn', '-'], diff, undefined, eol);
  }
}
