import { assertionSpec } from './assertions.js';
import { compareField, type CoverageSnapshot } from './field-coverage.js';
import { suggestFields } from './field-suggestions.js';

export type MutationPlan = {
  plan: { key: string; test: string; target: string; path: string[]; fields: string[] }[];
  skipped: { key: string; field: string; reason: string }[];
};

export function planDocument(commit: string, plan: MutationPlan['plan']) {
  return { format: 'specmill-mutation-plan-v1', commit, plan };
}

export const coverageLabels = { covered: '直接断言', missing: '需补测', unknown: '待核对', unchecked: '未比对' };

// Bind suggestions to individual criteria. A draft item may contain embedded newlines.
export function reviewFields(criteria: string[], coverage: CoverageSnapshot) {
  const fields: (ReturnType<typeof compareField> & {
    index: number; key: string; field: string; declared: boolean;
  })[] = [];
  for (const [i, criterion] of criteria.entries()) {
    const text = criterion.replace(/[\r\n]+/g, ' ');
    const declared = assertionSpec(text);
    const [suggested] = suggestFields(text);
    const key = declared?.key ?? suggested?.key;
    if (!key) continue;
    const names = [...(declared?.fields ?? []), ...(suggested?.candidates.map(c => c.field) ?? [])];
    if (fields.length + names.length > 1000) return;
    for (const field of names) {
      fields.push({ index: i + 1, key, field, declared: !!declared?.fields.includes(field), ...compareField(coverage, key, field) });
    }
  }
  return fields;
}

export type ReviewField = NonNullable<ReturnType<typeof reviewFields>>[number];

export function fieldGaps(fields: ReviewField[]) {
  const unique = new Map<string, { key: string; field: string }>();
  for (const { key, field, status } of fields) {
    if (status === 'missing' || status === 'unknown') unique.set(key + ':' + field, { key, field });
  }
  return [...unique.values()];
}
