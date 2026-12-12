import { linkedTests } from './test-links.js';

export const fieldPattern = '^[A-Za-z_][A-Za-z0-9_]{0,63}$';
const fieldName = new RegExp(fieldPattern);
export type FieldCheck = { field: string; status: 'direct' | 'missing' | 'unknown'; line?: number };
export type AssertionFinding = { key: string; field: string; status: FieldCheck['status'] | 'unchecked'; file?: string; line?: number };
export type SourceChecks = { file: string; sha256: string; checks: FieldCheck[] };

// undefined means no declaration. An invalid explicit declaration must be fixed before freezing.
export function assertionSpec(text: string) {
  if (!text.includes('[assert:')) return undefined;
  const keys = linkedTests(text);
  const match = /^\s*\[test:[^\]]+\]\s+\[assert:([^\]]+)\](?:\s|$)/.exec(text);
  if (keys?.length !== 1 || !match || text.indexOf('[assert:') !== text.lastIndexOf('[assert:')) return null;
  const fields = match[1].split(',').map(value => value.trim());
  if (fields.length > 16 || fields.some(field => !fieldName.test(field)) || new Set(fields).size !== fields.length) return null;
  return { key: keys[0], fields };
}

export function requestedAssertions(criteria: { text: string }[]) {
  const requested = new Map<string, Set<string>>();
  for (const criterion of criteria) {
    const spec = assertionSpec(criterion.text);
    if (!spec) continue;
    if (!requested.has(spec.key)) requested.set(spec.key, new Set());
    for (const field of spec.fields) requested.get(spec.key)!.add(field);
  }
  return requested;
}

export function validChecks(value: unknown, expected: Set<string>): value is FieldCheck[] {
  return Array.isArray(value) && value.length === expected.size && new Set(value.map(item => item?.field)).size === expected.size &&
    value.every(item => expected.has(item?.field) && ['direct', 'missing', 'unknown'].includes(item.status) &&
      (item.line === undefined ? item.status !== 'direct' : Number.isSafeInteger(item.line) && item.line > 0 && item.line <= 1048576));
}
