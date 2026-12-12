import { describe, expect, it } from 'vitest';
import { specQualityHints } from '../../src/shared/spec-quality.js';

describe('规格草案自查', () => {
  it('[spec.boundary] 围绕可见数量上限提示临界和越界场景，允许另写一项给出结果', () => {
    const draft = { goal: '按可见性筛选最近记录', scope: '', criteria: [
      '[test:recent] 空查询返回可见记录',
      '[test:limit] 最近记录最多返回 40 条',
    ] };
    expect(specQualityHints(draft)).toMatchObject([{ kind: 'boundary', conditions: [2] }]);
    const extended = [...draft.criteria, '[test:order] 超过 40 条时，恰好保留最新 40 条，按时间倒序'];
    expect(specQualityHints({ ...draft, criteria: extended })).toEqual([]);
  });

  it('[spec.scenarios] 从目标和范围识别异常、权限场景，但只依据条件正文判断是否已提及', () => {
    const draft = {
      goal: '即使上传失败也可以重试', scope: '管理员与未授权用户', nonGoals: '文件容量上限',
      criteria: ['[test:post] 新附件可以打开'],
    };
    expect(specQualityHints(draft)).toMatchObject([
      { kind: 'failure', conditions: [] },
      { kind: 'permission', conditions: [] },
    ]);
    const extended = [...draft.criteria, '[test:deny] 未授权用户不可查看附件', '[test:retry] 上传失败后重试不产生重复文件'];
    expect(specQualityHints({ ...draft, criteria: extended })).toEqual([]);
  });

  it('没有风险线索时不列通用检查单，未填写条件时不打断录入', () => {
    expect(specQualityHints({ goal: '上传附件', scope: '权限', criteria: [] })).toEqual([]);
    expect(specQualityHints({ goal: '排序', scope: '', criteria: ['[test:order] 结果按名称排序'] })).toEqual([]);
  });

  it('[spec.links] 区分无效标识、手工登记、没有预期结果和允许的跨条件共享', () => {
    const criteria = [
      '[test:order,order] 升序',
      '人工核对排版',
      '[test:sort,trim] 先去除空格再按名称排序',
      '[test:sort] 大小写不影响顺序',
      '[test:Sort] 大写字母排在数字之后',
      ' [test:size]  ',
      '[test:wrong]缺少空格',
    ];
    const hints = specQualityHints({ goal: '', scope: '', criteria });
    expect(hints).toHaveLength(4);
    expect(hints).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'invalid', conditions: [1, 7] }),
      expect.objectContaining({ kind: 'manual', conditions: [2] }),
      expect.objectContaining({ kind: 'empty', conditions: [6] }),
      expect.objectContaining({ kind: 'shared', conditions: [3, 4], advice: expect.stringContaining('sort') }),
    ]));
  });
});
