import { assertionSpec, fieldPattern, requestedAssertions } from './assertions.js';
import { linkedTests } from './test-links.js';

type Candidate = { field: string; reason: string; source: 'criterion' | 'excerpt' };
type Suggestion = { line: number; index: number; key: string; text: string; candidates: Candidate[] };
type Selection = { line: number; field: string };
const fieldName = new RegExp(fieldPattern);

// Keep the wording that triggered a guess. A field name is not evidence of a test or of its semantics.
function collect(body: string, source: Candidate['source'], candidates: Map<string, Candidate>, existing: string[]) {
  function offer(field: string, reason: string) {
    if (fieldName.test(field) && !existing.includes(field) && !candidates.has(field)) {
      candidates.set(field, { field, reason, source });
    }
  }
  // Only infer a timestamp from a named time or a source metadata list, never from 时间 alone.
  const cues = /`([^`\n]*)`|"([a-zA-Z_]\w{0,63})"\s*[:：]|(?<![\w./-])[a-zA-Z]\w{0,63}(?![\w./(-])|(?:说话人|发言人)?角色(?:[、，,和及与]\s*(?:发生)?时间)?|发生时间|起止(?:位置|字符|偏移量|下标)|起点和终点/g;
  // A pasted Markdown row can follow a criterion sentence. Its operation name is a column heading.
  const row = /(?:^|[。！？：:]\s*)\|\s*`?[a-zA-Z_]\w*`?\s*\|(?=[^|\r\n]+\|)/.exec(body);
  for (const match of body.matchAll(cues)) {
    const [word, code, jsonKey] = match;
    if (row && match.index >= row.index && match.index < row.index + row[0].length) continue;
    const before = body.slice(Math.max(0, match.index - 24), match.index);
    if (/(?:传入|输入|指定|带|参数|不检查|无需核对|忽略|排除)\s*[:：]?\s*$/.test(before)) continue;
    if (source === 'excerpt' && match.index < 24 && /^\s*\|\s*$/.test(before)) continue;
    if (code !== undefined) offer(code, word);
    else if (jsonKey) offer(jsonKey, word);
    else if (word.includes('角色')) {
      offer('role', word);
      if (word.endsWith('时间')) offer('occurred_at', word);
    } else if (word === '发生时间') offer('occurred_at', word);
    else if (word.startsWith('起')) { offer('start', word); offer('end', word); }
    else if (word.includes('_') || /^[a-z][a-z0-9]*[A-Z]/.test(word)) offer(word, word);
  }
}

const prefix = /^\s*\[test:[^\]]+\]\s*(?:\[assert:[^\]]+\]\s*)?/;

// An untagged paragraph needs an unambiguous destination. Never pool fields from a whole document.
function sourceLines(excerpt: string) {
  const tagged = new Map<string, string>();
  const lines = excerpt.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  let fenced = false;
  for (const line of lines) {
    if (/^(?:```|~~~)/.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const text = line.replace(/^[-*+]\s+/, '');
    const keys = linkedTests(text);
    if (keys?.length !== 1) continue;
    const key = keys[0];
    tagged.set(key, tagged.has(key) || assertionSpec(text) === null ? '' : text.replace(prefix, ''));
  }
  const single = lines.length === 1 && !lines[0].includes('[test:') && !/^(?:#|```|~~~|<)/.test(lines[0]) ? lines[0] : '';
  return { single, tagged };
}

export function suggestFields(criteria: string, excerpt?: string, excerptLine?: number): Suggestion[] {
  const rows: Suggestion[] = [];
  let index = 0;
  const { tagged, single } = sourceLines(excerpt ?? '');
  const lines = criteria.split(/\r?\n/);
  const unique = lines.filter(text => text.trim()).length === 1;
  const seen = new Set<string>();
  for (const text of lines) {
    for (const key of linkedTests(text) ?? []) {
      if (seen.has(key)) tagged.delete(key);
      seen.add(key);
    }
  }
  for (const [line, text] of lines.entries()) {
    if (!text.trim()) continue;
    index++;
    const keys = linkedTests(text);
    const spec = assertionSpec(text);
    if (keys?.length !== 1 || spec === null) continue;
    const key = keys[0];
    const candidates = new Map<string, Candidate>();
    const body = text.replace(prefix, '');
    collect(body, 'criterion', candidates, spec?.fields ?? []);
    const source = tagged.get(key) ?? ((excerptLine === undefined ? unique : line === excerptLine) ? single : '');
    if (source) collect(source, 'excerpt', candidates, spec?.fields ?? []);
    if (candidates.size) rows.push({ line, index, key, text, candidates: [...candidates.values()] });
  }
  return rows;
}

export function applyFields(criteria: string, selected: Selection[], excerpt?: string, excerptLine?: number): { text: string } | { error: string } {
  if (!selected.length) return { text: criteria };
  const lines = criteria.split('\n');
  const suggestions = suggestFields(criteria, excerpt, excerptLine);
  const additions = new Map<number, Set<string>>();
  for (const { line, field } of selected) {
    const row = suggestions.find(item => item.line === line);
    if (!row?.candidates.some(item => item.field === field)) return { error: '建议已变化，请重新核对字段。' };
    if (!additions.has(line)) additions.set(line, new Set());
    additions.get(line)!.add(field);
  }
  for (const [line, fields] of additions) {
    const text = lines[line];
    const previous = assertionSpec(text);
    const combined = [...(previous?.fields ?? []), ...fields];
    if (combined.length > 16) return { error: '每条验收条件最多核对 16 个字段，请减少选择。' };
    const tag = '[assert:' + combined.join(',') + ']';
    lines[line] = previous ? text.replace(/\[assert:[^\]]+\]/, tag) : text.replace(/^\s*\[test:[^\]]+\]/, '$& ' + tag);
    if (lines[line].replace(/\r$/, '').length > 4000) return { error: '加入后条件超过 4,000 字，请缩短正文。' };
  }
  for (const [key, fields] of requestedAssertions(lines.map(text => ({ text })))) {
    if (fields.size > 32) return { error: '用例 ' + key + ' 合计最多核对 32 个字段，请减少选择。' };
  }
  return { text: lines.join('\n') };
}
