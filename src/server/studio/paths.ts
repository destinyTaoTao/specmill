import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { pathKey } from '../workspace/git.js';
import { requireThat } from './validation.js';

export function inside(root: string, child: string) {
  const part = relative(pathKey(root), pathKey(child));
  return part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part);
}

export function directory(root: string, ...parts: string[]) {
  return checkedDirectory(root, true, parts);
}
export function existingDirectory(root: string, ...parts: string[]) {
  return checkedDirectory(root, false, parts);
}
function checkedDirectory(root: string, create: boolean, parts: string[]) {
  let at = root;
  for (const part of parts) {
    at = join(at, part);
    requireThat(inside(root, at), 'UNSAFE_DIR', '工作目录越界，请检查路径。');
    if (!lstatSync(at, { throwIfNoEntry: false })) {
      requireThat(create, 'MISSING_DIR', '缺少工作目录，请检查本机工作副本。');
      mkdirSync(at, { mode: 0o700 });
    }
    const stats = lstatSync(at);
    requireThat(stats.isDirectory() && !stats.isSymbolicLink() && pathKey(realpathSync.native(at)) === pathKey(at),
      'UNSAFE_DIR', '工作目录包含链接或别名，请使用普通文件夹。');
  }
  return at;
}
export function regular(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  requireThat(!stat || (stat.isFile() && stat.nlink === 1 && !stat.isSymbolicLink() &&
    pathKey(realpathSync.native(path)) === pathKey(path)), 'UNSAFE_FILE', '文件路径包含链接或别名，请检查。');
  return stat;
}
// This only avoids re-reading unchanged generated output while polling.
// Any actual write still goes through regular() and atomic replacement.
export function documentStamp(file: string) {
  const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!stat?.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n) return;
  return [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].join(':');
}
export function writeDocument(file: string, body: string) {
  const stat = regular(file);
  if (stat && stat.size === Buffer.byteLength(body) && readFileSync(file, 'utf8') === body) return;
  const tmp = join(dirname(file), randomUUID() + '.tmp');
  writeFileSync(tmp, body, { flag: 'wx', mode: 0o600 });
  try { renameSync(tmp, file); }
  catch (error) { unlinkSync(tmp); throw error; }
}
