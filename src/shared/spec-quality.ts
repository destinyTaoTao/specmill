import { assertionSpec, requestedAssertions } from './assertions.js';
import { linkedTests } from './test-links.js';

export type SpecDraft = { goal: string; scope: string; criteria: string[] };
type Hint = { kind: string; conditions: number[]; advice: string; example?: string };

function addIndex(rows: Map<string, number[]>, key: string, index: number) {
  if (!rows.has(key)) rows.set(key, []);
  rows.get(key)!.push(index);
}

const boundary = /上限|下限|最多|至少|不超过|容量|限额|配额|前\s*\d+\s*[条项个名]|最近\s*\d+\s*[条项个]/;
const boundaryCase = /恰好|恰为|正好|刚好|临界|达到[上下]限|超限|超出|越界|(?<![不未])超过|少于|低于/;
const operation = /上传|下载|提交|保存|读取|写入|请求|导入|导出|恢复|连接/g;
const failureCase = /失败|异常|超时|错误|中断|重试|无效|损坏|断网|不可用/;
const permission = /权限|授权|登录|身份|角色|管理员|访客|私密|隐私|私有/;
const denial = /未授权|未登录|无权|越权|权限不足|拒绝访问|不可见|(?:不可|不能|不得|禁止)(?:访问|查看|读取|操作|写入)/;

function quantity(text: string) {
  return /\d+(?:\.\d+)?\s*(?:[kmgt]i?b|毫秒|秒|分钟|小时|条|项|个|名|次|页|字节|字|%)/i.exec(text)?.[0];
}

// 只对照措辞相同的规则，保留主体、适用场景和单位，不推断同义词或换算限额。
function conflictingExpectations(bodies: string[]): Hint[] {
  const groups = new Map<string, { conditions: number[]; values: Set<string>; advice: string }>();
  function record(key: string[], index: number, value: string, advice: string) {
    const id = JSON.stringify(key);
    const group = groups.get(id) ?? { conditions: [], values: new Set<string>(), advice };
    group.conditions.push(index);
    group.values.add(value);
    groups.set(id, group);
  }
  bodies.forEach((body, i) => {
    const text = body.replace(/[。.]$/, '');
    const rule = /^([^，。；,;]{1,80}?)(不允许|不能|不得|不可|可以|允许)\s*((?:访问|查看|读取|写入|修改|删除|下载|上传|导出|编辑).+)$/.exec(text);
    if (rule) record(['permission', rule[1].trim(), rule[3]], i + 1, rule[2].startsWith('不') ? 'deny' : 'allow',
      '同一操作出现了相反的权限描述。请核对身份和生效条件。');
    const limit = /(最多|至少|不超过|上限|下限)(返回|保留|显示|为)?\s*(\d+(?:\.\d+)?)\s*([kmgt]i?b|毫秒|秒|分钟|小时|条|项|个|名|次|页|字节|字|%)/i.exec(text);
    if (limit) record(['limit', text.slice(0, limit.index), limit[1], limit[2] ?? '', limit[4], text.slice(limit.index + limit[0].length)],
      i + 1, String(Number(limit[3])), '相同描述中的限额不同。请统一数值或写明各自适用的场景。');
  });
  return [...groups.values()].filter(group => group.values.size > 1).map(({ conditions, advice }) => ({ kind: 'conflict', conditions, advice }));
}

// 跨条件查找同一限额或操作的反例。没有明确线索时不推断业务规则。
function scenarioHints(context: string, bodies: string[]): Hint[] {
  const hints: Hint[] = [];
  const limits = bodies.filter(text => boundaryCase.test(text)).map(text => quantity(text)?.replace(/\s/g, '').toLowerCase());
  const missing = bodies.flatMap((body, i) => {
    if (!boundary.test(body) || boundaryCase.test(body)) return [];
    const value = quantity(body)?.replace(/\s/g, '').toLowerCase();
    return limits.some(other => !value || !other || value === other) ? [] : [i + 1];
  });
  if (missing.length || (boundary.test(context) && !limits.length)) {
    const value = quantity(missing.length ? bodies[missing[0] - 1] : context) ?? '限额';
    hints.push({ kind: 'boundary', conditions: missing, advice: '边界值怎么处理？请写明达到限额和越界时的预期结果。',
      example: '分别用刚好达到和越过 ' + value + ' 的输入，核对返回内容或拒绝原因。' });
  }
  const covered = new Set(bodies.filter(body => failureCase.test(body)).flatMap(body => body.match(operation) ?? []));
  const uncovered = new Map<string, number[]>();
  bodies.forEach((body, i) => {
    for (const verb of new Set(body.match(operation))) if (!covered.has(verb)) addIndex(uncovered, verb, i + 1);
  });
  for (const verb of context.match(operation) ?? []) if (!covered.has(verb) && !uncovered.has(verb)) uncovered.set(verb, []);
  if (!uncovered.size && /重试/.test(context) && !bodies.some(body => failureCase.test(body))) uncovered.set('重试', []);
  for (const [verb, conditions] of uncovered) {
    hints.push({ kind: 'failure', conditions, advice: verb + '的异常路径怎么处理？请说明失败时的可观察结果。',
      example: '模拟' + verb + '中断，核对错误提示、已有数据和再次操作后的状态。' });
  }
  const roles = bodies.flatMap((body, i) => permission.test(body) ? [i + 1] : []);
  if ((roles.length || permission.test(context)) && !bodies.some(body => denial.test(body))) {
    hints.push({ kind: 'permission', conditions: roles, advice: '权限不足时会怎样？请注明哪种身份会被拒绝，以及哪些数据不可见。',
      example: '用无权限的身份访问同一资源，核对返回内容和数据是否发生变化。' });
  }
  return hints;
}

export function specQualityHints(draft: SpecDraft): Hint[] {
  if (!draft.criteria.length) return [];
  const hints: Hint[] = [];
  const invalid: number[] = [];
  const invalidAssertion: number[] = [];
  const manual: number[] = [];
  const empty: number[] = [];
  const vague: number[] = [];
  const links = new Map<string, number[]>();
  const statements = new Map<string, number[]>();
  const assertions = requestedAssertions(draft.criteria.map(text => ({ text })));
  const bodies = draft.criteria.map((text, i) => {
    const keys = linkedTests(text);
    const spec = assertionSpec(text);
    if (keys === null) invalid.push(i + 1);
    else if (spec === null || (spec && (assertions.get(spec.key)?.size ?? 0) > 32)) invalidAssertion.push(i + 1);
    else if (!keys.length) manual.push(i + 1);
    else for (const key of keys) addIndex(links, key, i + 1);
    const body = text.replace(/^\s*\[test:[^\]]+\]\s*/, '').replace(/^\[assert:[^\]]+\]\s*/, '').trim();
    if (!body && keys?.length) empty.push(i + 1);
    if (body) addIndex(statements, body, i + 1);
    if (/^(?:待定|待补充|TBD|(?:功能|系统|操作|运行|工作|行为|结果|显示|返回)?(?:正常|正确|符合预期)|(?:返回|显示)正确(?:的)?结果|(?:性能|速度|响应)(?:良好|更快|足够快|流畅|快))[。.!！]?$/i.test(body)) vague.push(i + 1);
    return body;
  });
  if (invalid.length) hints.push({ kind: 'invalid', conditions: invalid, advice: '测试标识无效。冻结前请改成 [test:sort,trim] 后接空格和条件正文，每项最多 10 个不同标识。' });
  if (invalidAssertion.length) hints.push({ kind: 'invalidAssertion', conditions: invalidAssertion, advice: '断言声明无效。用 [test:sort] [assert:score] 后接预期结果，每条最多 16 个不同字段，同一标识合计最多 32 个。' });
  if (empty.length) hints.push({ kind: 'empty', conditions: empty, advice: '只有测试或断言标识。请补上可核对的预期结果。' });
  if (vague.length) hints.push({ kind: 'vague', conditions: vague, advice: '预期不够具体。请给出输入、触发动作和能比较的值或状态。',
    example: '给出固定样本，写明返回顺序、错误码或可测量的耗时上限。' });
  for (const conditions of statements.values()) {
    if (conditions.length > 1) hints.push({ kind: 'duplicate', conditions, advice: '条件正文相同。请核对是否需合并，或分别说明不同场景的预期。' });
  }
  if (manual.length) hints.push({ kind: 'manual', conditions: manual, advice: '未关联测试，可手工登记证据。如需自动采集，请在开头添加 [test:sort] 这样的标识和空格。' });
  for (const [key, conditions] of links) {
    if (conditions.length > 1) hints.push({ kind: 'shared', conditions, advice: '共用测试 [' + key + ']。请核对该用例是否分别验证了这些条件。' });
  }
  return [...hints, ...conflictingExpectations(bodies), ...scenarioHints(draft.goal + '\n' + draft.scope, bodies)];
}
