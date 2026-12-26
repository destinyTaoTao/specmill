import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isAbsolute, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fieldPattern } from '../shared/assertions.js';
import { compareField, type CoverageSnapshot } from '../shared/field-coverage.js';
import { validTarget, validTest } from '../shared/impact.js';
import type { MutationPlan } from '../shared/impact-review.js';
import { readSource } from './assertion-sources.js';
import { gitBlobs } from './impact.js';
import { inspectUnittest, pythonSource } from './source-suggestions.js';
import { bindings } from './test-mapping.js';

type Calls = ReturnType<typeof inspectUnittest>[number]['calls'];
type Gap = Pick<MutationPlan['skipped'][number], 'key' | 'field'>;
const fieldName = new RegExp(fieldPattern);

function inspectCalls(coverage: CoverageSnapshot, keys: Set<string>, mapping: Map<string, string>,
  blobs: ReturnType<typeof gitBlobs>, python: string) {
  const files = new Map<string, { key: string; test: string; sha256?: string }[]>();
  for (const { key, file, sha256, inventory } of coverage.tests) {
    const test = mapping.get(key);
    if (!keys.has(key) || !inventory?.line || !test || !validTest(test)) continue;
    const module = test.split('.').slice(0, -2).join('.');
    const path = pythonSource(blobs, module);
    if (!path || path !== module.replaceAll('.', '/') + '.py' || posix.basename(path) !== file) continue;
    if (!files.has(path)) files.set(path, []);
    files.get(path)!.push({ key, test, sha256 });
  }
  if (files.size > 16) throw new Error('Too many test files');
  const calls = new Map<string, Calls>();
  for (const [path, tests] of files) {
    const { source, sha256 } = readSource(coverage.commit, path);
    if (tests.some(test => test.sha256 !== sha256)) throw new Error('Inconsistent test source');
    const methods = inspectUnittest(python, source, tests.map(item => item.test), true);
    for (const [i, { key }] of tests.entries()) calls.set(key, methods[i].calls);
  }
  return calls;
}

// A method accessed on an imported name may be external, inherited, asynchronous or re-exported.
// Check the committed definition, without loading it or following imports into other modules.
function localTargets(coverage: CoverageSnapshot, blobs: ReturnType<typeof gitBlobs>, python: string, targets: Set<string>) {
  const files = new Map<string, Set<string>>();
  for (const target of targets) {
    if (!validTarget(target)) continue;
    const [module, member] = target.split(':');
    if (!pythonSource(blobs, module)) continue;
    if (!files.has(module)) files.set(module, new Set());
    files.get(module)!.add(member);
  }
  const result = new Set<string>();
  const script = fileURLToPath(new URL('../../python/suggest_mutations.py', import.meta.url));
  for (const [module, members] of [...files].slice(0, 16)) {
    let source;
    try { source = readSource(coverage.commit, pythonSource(blobs, module)!).source; }
    catch { continue; } // Oversized or non-UTF-8 implementations cannot be confirmed.
    const response = spawnSync(python, ['-I', '-S', '-B', script], {
      input: JSON.stringify({ source, members: [...members] }), timeout: 15000, windowsHide: true,
    });
    if (response.error || response.status !== 0) throw new Error('Cannot inspect mutation targets');
    const found = JSON.parse(response.stdout.toString('utf8'));
    if (!Array.isArray(found) || found.some(name => !members.has(name))) throw new Error('Invalid target response');
    for (const member of found) result.add(module + ':' + member);
  }
  return result;
}

export function suggestMutationPlan(coverage: CoverageSnapshot, fields: (Gap & {index?: number})[], tests: Buffer, python: string): MutationPlan {
  if (coverage.framework !== 'junit' || !isAbsolute(python) ||
      createHash('sha256').update(tests).digest('hex') !== coverage.mappingSha256) {
    throw new Error('Invalid mutation planning inputs');
  }
  const mapping = new Map(bindings([], tests).entries.map(item => [item.key, item.test]));
  const pending = new Map<string, Gap & { canInfer: boolean }>();
  const scope = new Map<string, number | undefined>();
  for (const { key, field, index } of fields) {
    if (!fieldName.test(field)) throw new Error('Invalid mutation field');
    const { status, issue } = compareField(coverage, key, field);
    if (status !== 'missing' && status !== 'unknown') continue;
    const id = key + ':' + field;
    pending.set(id, { key, field, canInfer: status === 'missing' && !issue });
    scope.set(id, !scope.has(id) || scope.get(id) === index ? index : undefined);
  }
  const plan: MutationPlan['plan'] = [];
  const skipped: MutationPlan['skipped'] = [];
  if (!pending.size) return { plan, skipped };
  const blobs = gitBlobs(coverage.commit);
  const calls = inspectCalls(coverage, new Set([...pending.values()].map(item => item.key)), mapping, blobs, python);
  const selections = [...pending].map(([id, { canInfer, ...gap }]) => {
    const candidates = calls.get(gap.key) ?? [];
    const explicit = candidates.filter(item => item.fields.includes(gap.field));
    // An unresolved read (for example rows[index].role) cannot be moved to the only other known path.
    if (explicit.length || !canInfer) return { gap, matches: explicit };
    if (candidates.length <= 1) return { gap, matches: candidates };
    // A missing field has no lookup of its own. Use sibling lookups only within one criterion,
    // and never choose between multiple paths solely by counting the number of reads.
    const index = scope.get(id);
    const siblings = new Set(fields.filter(row => index !== undefined && row.index === index && row.key === gap.key)
      .map(row => row.field));
    const related = candidates.filter(item => item.fields.some(name => siblings.has(name)));
    return { gap, matches: related.length === 1 ? related : candidates };
  });
  const targets = localTargets(coverage, blobs, python,
    new Set(selections.flatMap(({ matches }) => matches.length === 1 ? [matches[0].target] : [])));
  const grouped = new Map<string, MutationPlan['plan'][number]>();
  let count = 0;
  for (const { gap, matches } of selections) {
    const { key, field } = gap;
    if (matches.length !== 1 || !targets.has(matches[0].target)) {
      skipped.push({ ...gap, reason: matches.length > 1 ? '存在多个方法或返回路径，请手动指定'
        : '未能确认唯一的本地同步类方法和返回路径，请手动指定' });
      continue;
    }
    if (count >= 64) {
      skipped.push({ ...gap, reason: '单次最多 64 个变异，请分批核对' });
      continue;
    }
    const { target, path } = matches[0];
    if (path.length > 16 || path.some(p => p !== '*' && !fieldName.test(p))) throw new Error('Invalid mutation path');
    const id = JSON.stringify([key, target, path]);
    if (!grouped.has(id)) {
      const row = { key, test: mapping.get(key)!, target, path, fields: [] };
      grouped.set(id, row);
      plan.push(row);
    }
    grouped.get(id)!.fields.push(field);
    count++;
  }
  return { plan, skipped };
}
