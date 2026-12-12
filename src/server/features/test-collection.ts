import { linkedTests, testKeyPattern } from '../../shared/test-links.js';
import { assertionIssues, fieldPattern, requestedAssertions, validChecks, type SourceChecks } from '../../shared/assertions.js';

type Test = { key: string; file: string; result: 'passed' | 'failed' | 'skipped'; assertions?: SourceChecks };
export type Report = {
  baselineId: string; framework: 'vitest' | 'playwright' | 'junit'; sha256: string;
  mappingSha256?: string; inconsistentSuite?: boolean; tests: Test[];
};

export const reportSchema = {
  type: 'object', additionalProperties: false, required: ['baselineId', 'framework', 'sha256', 'tests'],
  properties: {
    baselineId: { type: 'string', minLength: 1, maxLength: 128 },
    framework: { type: 'string', enum: ['vitest', 'playwright', 'junit'] },
    mappingSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    inconsistentSuite: { type: 'boolean' },
    sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
    tests: { type: 'array', minItems: 1, maxItems: 1000, items: {
      type: 'object', additionalProperties: false, required: ['key', 'file', 'result'],
      properties: {
        key: { type: 'string', pattern: `^${testKeyPattern}$` },
        file: { type: 'string', minLength: 1, maxLength: 255, pattern: '^[^/\\\\\\r\\n]+$' },
        result: { type: 'string', enum: ['passed', 'failed', 'skipped'] },
        assertions: { type: 'object', additionalProperties: false, required: ['file', 'sha256', 'checks'], properties: {
          file: { type: 'string', minLength: 1, maxLength: 255, pattern: '^[^/\\\\:\\x00-\\x1f]+$' },
          sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
          checks: { type: 'array', minItems: 1, maxItems: 32, items: {
            type: 'object', additionalProperties: false, required: ['field', 'status'], properties: {
              field: { type: 'string', pattern: fieldPattern },
              status: { type: 'string', enum: ['direct', 'missing', 'unknown'] },
              issue: { type: 'string', enum: assertionIssues },
              line: { type: 'integer', minimum: 1, maximum: 1048576 },
            },
          } },
        } },
      },
    } },
  },
};

type Outcome = {
  criterionId: string; index: number; keys: string[]; tests: Test[];
  result: 'passed' | 'failed' | 'skipped' | 'missing' | 'inconclusive';
};
const labels = { passed: '通过', failed: '失败', skipped: '跳过', missing: '缺测', inconclusive: '整次执行未通过' };

// 条件中的标识集合由用户冻结。每次采集独立判断，不能把两次不完整的执行拼成一次通过。
export function matchReport(report: Report, criteria: { id: string; text: string }[], runPassed: boolean) {
  const requested = requestedAssertions(criteria);
  const tests = new Map<string, Test>();
  for (const test of report.tests) {
    if (tests.has(test.key)) return { error: '报告内测试标识重复，请为每个用例指定唯一标识。' };
    if (test.assertions) {
      const expected = requested.get(test.key);
      if (!expected || !validChecks(test.assertions.checks, expected) || report.framework === 'playwright' ||
          (report.framework === 'junit' && !test.assertions.file.endsWith('.py')) ||
          (test.assertions.file !== test.file && !(report.framework === 'junit' && test.file === 'junit.xml'))) {
        return { error: '字段断言与冻结条件、报告或测试来源不一致。' };
      }
    }
    tests.set(test.key, test);
  }
  const outcomes: Outcome[] = [];
  for (const [i, criterion] of criteria.entries()) {
    const keys = linkedTests(criterion.text);
    if (!keys?.length) continue;
    const found = keys.flatMap(key => tests.get(key) ?? []);
    const result = found.some(test => test.result === 'failed') ? 'failed'
      : found.length !== keys.length ? 'missing'
      : found.some(test => test.result === 'skipped') ? 'skipped'
      : runPassed ? 'passed' : 'inconclusive';
    outcomes.push({ criterionId: criterion.id, index: i + 1, keys, tests: found, result });
  }
  if (!outcomes.some(item => item.tests.length)) return { error: '本报告没有命中冻结条件中的 [test:标识]，请核对基线和用例标题。' };
  const { framework, sha256, baselineId } = report;
  const summary = outcomes.map(item => {
    const gaps = item.keys.flatMap(key => {
      const test = tests.get(key);
      return test?.result === 'passed' ? [] : [`${labels[test?.result ?? 'missing']} [${key}]`];
    });
    return `条件 ${item.index} ${gaps.length ? gaps.join('、') : labels[item.result]}`;
  }).join(' · ');
  const mapping = report.mappingSha256 ? { mappingSha256: report.mappingSha256 } : {};
  const warning = report.inconsistentSuite ? '套件计数或状态与用例明细不符，请核对报告是否完整。unittest 子测试可用随包脚本重新生成报告。' : '';
  return {
    collection: { framework, sha256, ...mapping, baselineId, outcomes, ...(warning && { warning }) },
    notes: `外部报告 SHA-256 ${sha256}${mappingNote(report)} · 基线 ${baselineId} · ${warning}${summary}`,
  };
}

function mappingNote(report: Report) {
  return report.mappingSha256 ? ` · 映射 SHA-256 ${report.mappingSha256}` : '';
}

export function evidenceNotes(report: Report, outcome: Outcome) {
  const details = outcome.tests.map(test => `[${test.key}] ${test.file} ${labels[test.result]}`).join(' · ');
  return `${report.framework} 外部报告 · ${details} · SHA-256 ${report.sha256}${mappingNote(report)}`;
}
