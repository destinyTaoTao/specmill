import { statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join } from 'node:path';

// The portable Windows runtime ships node.exe without npm. Resolve npm's JS
// entry point directly and never launch npm.cmd through a shell.
export function installedNpm() {
  const roots = [dirname(process.execPath), ...(process.env.PATH ?? '').split(delimiter).filter(isAbsolute)];
  return roots.map(root => join(root, 'node_modules/npm/bin/npm-cli.js')).find(file => {
    try { return statSync(file, { throwIfNoEntry: false })?.isFile(); }
    catch { return false; }
  });
}
