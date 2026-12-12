import { linkedTests } from './test-links.js';

export type SpecDraft = { goal: string; scope: string; criteria: string[] };
type Hint = { kind: string; conditions: number[]; advice: string };

// 只用中文关键词引导复核。允许将场景拆成多条条件，目标和范围不能替代验收条件。
const scenarios = [
  {
    kind: 'boundary',
    cue: /上限|下限|最多|至少|不超过|容量|限额|配额|前\s*\d+\s*[条项个名]|最近\s*\d+\s*[条项个]/,
    example: /恰好|恰为|正好|刚好|临界|达到[上下]限|超限|超出|越界|(?<![不未])超过|少于|低于/,
    advice: '边界值怎么处理？请写明达到限额和越界时的预期结果。',
  },
  {
    kind: 'failure',
    cue: /上传|下载|提交|保存|读取|写入|请求|导入|导出|恢复|重试|连接/,
    example: /失败|异常|超时|错误|中断|重试|无效|损坏|断网|不可用/,
    advice: '异常路径怎么处理？可补充失败时的提示、数据保留或重试结果。',
  },
  {
    kind: 'permission',
    cue: /权限|授权|登录|身份|角色|管理员|访客|私密|隐私|私有/,
    example: /未授权|未登录|无权|越权|权限不足|拒绝访问|不可见|(?:不可|不能|不得|禁止)(?:访问|查看|读取|操作|写入)/,
    advice: '权限不足时会怎样？请注明哪种身份会被拒绝，以及哪些数据不可见。',
  },
];

export function specQualityHints(draft: SpecDraft): Hint[] {
  const hints: Hint[] = [];
  if (!draft.criteria.length) return hints;
  const invalid: number[] = [];
  const manual: number[] = [];
  const empty: number[] = [];
  const links = new Map<string, number[]>();
  draft.criteria.forEach((text, i) => {
    const keys = linkedTests(text);
    if (keys === null) invalid.push(i + 1);
    else if (!keys.length) manual.push(i + 1);
    else {
      if (!text.slice(text.indexOf(']') + 1).trim()) empty.push(i + 1);
      for (const key of keys) {
        const indices = links.get(key) ?? [];
        indices.push(i + 1);
        links.set(key, indices);
      }
    }
  });
  if (invalid.length) hints.push({ kind: 'invalid', conditions: invalid, advice: '测试标识无效。冻结前请改成 [test:sort,trim] 后接空格和条件正文，每项最多 10 个不同标识。' });
  if (empty.length) hints.push({ kind: 'empty', conditions: empty, advice: '只写了测试标识。请补上可核对的预期结果。' });
  if (manual.length) hints.push({ kind: 'manual', conditions: manual, advice: '未关联测试，可手工登记证据。如需自动采集，请在开头添加 [test:sort] 这样的标识和空格。' });
  for (const [key, conditions] of links) {
    if (conditions.length > 1) hints.push({ kind: 'shared', conditions, advice: `共用测试 [${key}]。请核对该用例是否分别验证了这些条件。` });
  }

  for (const { kind, cue, example, advice } of scenarios) {
    const conditions = draft.criteria.flatMap((text, i) => cue.test(text) ? [i + 1] : []);
    if ((conditions.length || cue.test(draft.goal) || cue.test(draft.scope)) && !draft.criteria.some(text => example.test(text))) {
      hints.push({ kind, conditions, advice });
    }
  }
  return hints;
}
