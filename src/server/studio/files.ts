import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TaskPlan } from '../../shared/studio.js';
import { inputProblem, overlappingFile } from '../../shared/studio-inputs.js';
import { directory, regular } from './paths.js';
import { field, list, object, requireThat, StudioError, worker } from './validation.js';

const devices = /^(?:aux|con|nul|prn|com[1-9]|lpt[1-9])(?:\.|$)/i;
const secret = /^(?:\.env(?:\..*)?|\.netrc|\.npmrc|\.pypirc|\.ssh|\.aws|\.gnupg|\.kube|\.config|\.git.*|\.specmill|\.codex|\.pi|\.claude|id_(?:rsa|dsa|ecdsa|ed25519).*|credentials(?:\..*)?|secrets?(?:\..*)?|.*\.(?:key|p12|pfx|pem|jks|keystore))$/i;
export function safePath(path: string) {
  const parts = path.split('/');
  return path.length <= 220 && parts.length <= 16 && parts.every(p => p.length > 0 && p.length <= 120 &&
    /^[\p{L}\p{M}\p{N} _@.[\]()+-]+$/u.test(p) && p.trim() === p && !p.endsWith('.') && !secret.test(p) && !devices.test(p));
}
export function paths(items: unknown, min: number) {
  return list(items, '文件', 16, min).map(item => {
    const path = field(item, '文件路径', 220).replaceAll('\\', '/');
    requireThat(safePath(path), 'UNSAFE_PATH', '请用仓库相对路径。不能包含上级目录、敏感文件或特殊路径。', 400);
    return path;
  });
}
// Only reorder the already filtered catalog. Never add a path from prose.
export function planningFiles(paths: string[], request: string) {
  if (paths.length <= 600) return paths;
  const names = new Set(request.toLowerCase().match(/[\w$.-]+/g)?.map(w => w.replace(/\.$/, '')));
  const stems = new Set(request.toLowerCase().match(/[\w$-]+/g));
  const exact: string[] = [], related: string[] = [], rest: string[] = [];
  for (const path of paths) {
    const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
    const stem = name.replace(/\.[^.]+$/, '');
    if (names.has(name)) exact.push(path);
    else if (stems.has(stem) || stems.has(stem.replace(/^test_|_test$|[.-](?:test|spec)$|tests?$/g, ''))) related.push(path);
    else rest.push(path);
  }
  return [...exact, ...related, ...rest].slice(0, 600);
}
export function plans(value: unknown, criteria?: number, source: 'owner' | 'planner' = 'owner'): TaskPlan[] {
  const tasks = list(value, '开发任务', 4, 1).map(item => {
    const data = object(item);
    const files = paths(data.files, 1);
    const references = paths(data.context ?? [], 0);
    const requested = paths(data.inputs ?? [], 0);
    // Only for a model draft. An explicit dependency must still wait for the
    // producer. Collapse exact repeats, never guess across case or path aliases.
    const inputs = source === 'planner' ? [...new Set(requested)] : requested;
    const context = source === 'planner' ? references.filter(path => !inputs.includes(path)) : references;
    // A clarification can still be reordered or edited before confirmation.
    const checks = criteria === undefined || data.checks === undefined ? [] :
      list(data.checks, '负责标准', criteria).map(n => {
        requireThat(typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= criteria,
          'INVALID_INPUT', '请选择当前版本的验收标准。', 400);
        return n;
      });
    requireThat(new Set(checks).size === checks.length, 'INVALID_INPUT', '同一任务不能重复选择标准。', 400);
    return { title: field(data.title, '任务名', 160), instructions: field(data.instructions, '任务说明', 4000, false),
      worker: worker(data.worker), files, context, ...(inputs.length ? { inputs } : {}), ...(checks.length ? { checks } : {}) };
  });
  requireThat(!overlappingFile(tasks), 'FILE_OVERLAP', '同一轮不能重复分配文件或重叠路径，请把它们分给同一个任务。', 400);
  const problem = inputProblem(tasks);
  if (problem) throw new StudioError('INVALID_DEPENDENCY', problem, 400);
  return tasks;
}
export function checkedPath(root: string, name: string, create = false) {
  requireThat(safePath(name), 'UNSAFE_PATH', '文件路径不安全。');
  const parts = name.split('/');
  let parent = root;
  for (const part of parts.slice(0, -1)) {
    if (!create && !lstatSync(join(parent, part), { throwIfNoEntry: false })) return join(root, name);
    parent = directory(parent, part);
  }
  const file = join(root, name);
  regular(file);
  return file;
}
export function readSource(root: string, name: string) {
  const file = checkedPath(root, name);
  const stats = regular(file);
  if (!stats) return null;
  requireThat(stats.size <= 96 * 1024, 'FILE_SIZE', name + ' 太大。请选择更小的文件或用外部 Agent 接手。');
  const bytes = readFileSync(file);
  const content = bytes.toString('utf8');
  requireThat(!content.includes('\0') && Buffer.from(content).equals(bytes), 'FILE_TYPE', name + ' 需要是 UTF-8 文本。');
  return content;
}
export type Source = { path: string; content: string | null; writable: boolean };
export function readSources(root: string, plan: TaskPlan) {
  const sources = [...new Set([...plan.files, ...plan.context ?? [], ...plan.inputs ?? []])].map(path =>
    ({ path, content: readSource(root, path), writable: plan.files.includes(path) }));
  requireThat(Buffer.byteLength(JSON.stringify(sources)) <= 128 * 1024, 'FILE_SIZE', '单个任务文件总量超过 128 KiB，请拆分或使用手动接手。');
  return sources;
}
export function applyEdits(root: string, sources: Source[], value: unknown) {
  const updates = new Map<string, string>();
  for (const entry of list(value, '代码修改', 32, 1)) {
    const edit = object(entry);
    const file = sources.find(f => f.path === edit.path && f.writable);
    requireThat(file, 'OUT_OF_SCOPE', 'Agent 试图修改分配范围外的文件，已阻止。');
    let content = updates.get(file.path) ?? file.content ?? '';
    if (typeof edit.content === 'string') {
      requireThat(!updates.has(file.path), 'BAD_EDIT', '同一文件存在相互覆盖的修改。');
      content = edit.content;
    } else {
      const { find, replace } = edit;
      requireThat(typeof find === 'string' && find && typeof replace === 'string' &&
        content.includes(find) && content.indexOf(find) === content.lastIndexOf(find),
      'BAD_EDIT', 'Agent 给出的替换片段无法唯一定位，请补充说明后重试。');
      content = content.replace(find, () => replace);
    }
    requireThat(!content.includes('\0') && Buffer.byteLength(content) <= 192 * 1024 &&
      Buffer.from(content).toString() === content, 'BAD_EDIT', 'Agent 输出超过大小限制或含无效文本。');
    updates.set(file.path, content);
  }
  for (const file of sources) requireThat(readSource(root, file.path) === file.content, 'CHANGED',
    'Agent 处理期间文件已被修改，已停止写入。请检查目录后手动收集。');
  for (const [name, body] of updates) writeFileSync(checkedPath(root, name, true), body, 'utf8');
}
