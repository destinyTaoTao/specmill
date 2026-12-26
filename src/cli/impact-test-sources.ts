import { posix, resolve } from 'node:path';
import { validTest } from '../shared/impact.js';
import { linkedTests } from '../shared/test-links.js';
import { pythonSource } from './source-suggestions.js';
import type { LocalCase } from './test-mapping.js';

// Derive paths from the supplied aliases and the target Git tree only. The report corroborates
// an identity, never authorizes opening a file or choosing between ambiguous tree entries.
export function inferImpactSources(blobs: Map<string, string | null>, criteria: string[],
  entries: {key: string; test: string}[], linked: Map<string, LocalCase>, framework: 'junit' | 'vitest') {
  const keys = new Set(criteria.flatMap(text => linkedTests(text) ?? []));
  const unique = new Map<string, string | null>();
  if (framework === 'vitest') {
    for (const [path, oid] of blobs) {
      const name = posix.basename(path).toLowerCase();
      unique.set(name, oid && !unique.has(name) ? path : null);
    }
  }
  const paths = new Set<string>();
  const mapped = new Map<string, LocalCase>();
  for (const { key, test } of entries) {
    const item = linked.get(key);
    if (!keys.has(key) || !item || item.id !== test) continue;
    let path;
    if (framework === 'junit') {
      if (!validTest(test) || item.title.includes('.')) throw new Error('Invalid unittest identity');
      const module = test.split('.').slice(0, -2).join('.');
      path = pythonSource(blobs, module);
      if (path !== module.replaceAll('.', '/') + '.py') throw new Error('Unresolved unittest module');
    } else {
      const name = /^([^#\\/]{1,255}\.[mc]?[jt]s)#[\s\S]+@[0-9a-f]{64}$/.exec(test)?.[1];
      path = name && unique.get(name.toLowerCase());
      if (!path || !item.path || posix.basename(path) !== name) throw new Error('Unresolved Vitest file');
    }
    if (path.startsWith('-') || path.length > 512 || /[\\:\p{Cc}\p{Cs}\p{Cf}]/u.test(path) ||
        path.split('/').some(part => !part || part === '.' || part === '..') ||
        (item.path && (item.path.split(/[\\/]/).includes('..') || resolve(item.path) !== resolve(path)))) {
      throw new Error('Conflicting test source');
    }
    paths.add(path);
    mapped.set(key, item);
  }
  if (!paths.size || paths.size > 16) throw new Error('Expected between 1 and 16 mapped test files');
  return { paths: [...paths], mapped };
}
