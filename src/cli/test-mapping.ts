import { linkedTests, testKeyFromTitle, testKeyPattern } from '../shared/test-links.js';

export type LocalCase = { id: string; title: string; file: string; result: 'passed' | 'failed' | 'skipped'; path?: string; ancestors?: string[] };
type Entry = { key: string; test: string };
const keyPattern = new RegExp('^' + testKeyPattern + '$');

function readMap(bytes?: Buffer): Entry[] {
  if (!bytes) return [];
  const entries: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (!Array.isArray(entries) || !entries.length || entries.length > 1000) throw new Error('Invalid test map');
  const keys = new Set<string>();
  const tests = new Set<string>();
  for (const entry of entries) {
    const { key, test } = entry ?? {};
    if (typeof key !== 'string' || !keyPattern.test(key) || typeof test !== 'string' || !test.trim() ||
        keys.has(key) || tests.has(test) || Object.keys(entry).length !== 2) throw new Error('Invalid test mapping');
    keys.add(key);
    tests.add(test);
  }
  return entries;
}

export function bindings(cases: LocalCase[], mapping?: Buffer) {
  const entries = readMap(mapping);
  const aliases = new Map(entries.map(item => [item.test, item.key]));
  const reserved = new Set(aliases.values());
  const linked = new Map<string, LocalCase>();
  const available: LocalCase[] = [];
  for (const item of cases) {
    const tagged = testKeyFromTitle(item.title);
    const alias = aliases.get(item.id);
    if (tagged && tagged !== alias && (alias || reserved.has(tagged))) throw new Error('Conflicting test keys');
    const key = alias ?? tagged;
    if (!key) { available.push(item); continue; }
    if (linked.has(key)) throw new Error('Duplicate test key');
    linked.set(key, item);
  }
  return { entries, reserved, linked, available };
}

// Only explicit aliases and title tags can reach the service. Suggestions use a separate read-only path.
export function mappedTests(cases: LocalCase[], mapping?: Buffer) {
  const { linked } = bindings(cases, mapping);
  return Array.from(linked, ([key, { file, result }]) => ({ key, file, result }));
}

function words(text: string) {
  return text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

type Suggestion = {
  key: string; conditions: number[];
  status: 'linked' | 'suggested' | 'missing' | 'ambiguous' | 'stale';
  candidates: string[];
};

export function suggestMappings(criteria: { text: string; index: number }[], cases: LocalCase[], mapping?: Buffer) {
  const { entries, reserved, linked, available } = bindings(cases, mapping);
  const conditions = new Map<string, number[]>();
  for (const row of criteria) {
    for (const key of linkedTests(row.text) ?? []) {
      if (!conditions.has(key)) conditions.set(key, []);
      conditions.get(key)!.push(row.index);
    }
  }
  // A single parameter value cannot establish coverage of the whole parameterized test.
  const exact = new Map<string, LocalCase[]>();
  const keywords = new Map<string, LocalCase[]>();
  const names = Array.from(conditions.keys(), words);
  const soughtNames = new Set(names.map(tokens => tokens.join('.')));
  const soughtWords = new Set(names.map(tokens => tokens.at(-1)!));
  function add(index: Map<string, LocalCase[]>, name: string, item: LocalCase) {
    const list = index.get(name);
    if (!list) index.set(name, [item]);
    else if (list.length < 5) list.push(item);
  }
  for (const item of available) {
    const { title } = item;
    if (title.length > 4096) throw new Error('Test title too long for suggestions');
    const tokens = words(title.split('[', 1)[0]);
    if (tokens[0] === 'test') tokens.shift();
    const name = tokens.join('.');
    if (soughtNames.has(name)) add(exact, name, item);
    for (const token of new Set(tokens)) if (soughtWords.has(token)) add(keywords, token, item);
  }
  const suggestions: Suggestion[] = [];
  const claimed = new Map<string, Suggestion>();
  for (const [key, indices] of conditions) {
    const row: Suggestion = { key, conditions: indices, status: 'missing', candidates: [] };
    suggestions.push(row);
    if (linked.has(key)) { row.status = 'linked'; continue; }
    const tokens = words(key);
    const suffix = tokens.at(-1)!;
    const candidates = exact.get(tokens.join('.')) ?? keywords.get(suffix) ?? [];
    row.candidates = candidates.map(item => item.id.length > 512 ? item.id.slice(0, 512) + '…' : item.id);
    if (reserved.has(key)) { row.status = 'stale'; continue; }
    if (!candidates.length) continue;
    const [item] = candidates;
    if (candidates.length !== 1 || item.title.includes('[') || item.id.length > 512) { row.status = 'ambiguous'; continue; }
    const previous = claimed.get(item.id);
    if (previous) { previous.status = row.status = 'ambiguous'; continue; }
    claimed.set(item.id, row);
    row.status = 'suggested';
  }
  const additions = suggestions.flatMap(row => row.status === 'suggested' ? [{ key: row.key, test: row.candidates[0] }] : []);
  return { suggestions, draft: [...entries, ...additions], added: additions.length };
}
