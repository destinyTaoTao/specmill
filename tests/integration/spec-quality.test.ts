import { describe, expect, it } from 'vitest';
import { specQualityHints } from '../../src/shared/spec-quality.js';

describe('规格草案自查', () => {
  it('[spec.expected] 不让测试和断言标签代替预期，区分无效字段与不可核对的措辞', () => {
    const criteria = [
      '[test:search] [assert:score]  ',
      '[test:match] [assert:score] 返回正确结果',
      '[test:rank] [assert:score,score] 按分值降序',
      '[test:order] 速度足够快',
      '[test:time] 95% 的响应耗时小于 100 毫秒',
      '[test:name] 把字符串“正常”作为状态名称显示',
    ];
    const hints = specQualityHints({ goal: '', scope: '', criteria });
    expect(hints).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'empty', conditions: [1] }),
      expect.objectContaining({ kind: 'vague', conditions: [2, 4], advice: expect.stringContaining('预期') }),
      expect.objectContaining({ kind: 'invalidAssertion', conditions: [3] }),
    ]));
    expect(hints).toHaveLength(3);
  });

  it('[spec.paths] 一种操作的失败用例和一种限额的越界用例不能掩盖其他条件的缺口', () => {
    const draft = { goal: '', scope: '', criteria: [
      '[test:save] 保存后可以看到修改', '[test:retry] 保存失败时保留草案',
      '[test:export] 导出一份项目包', '[test:count] 列表最多 40 条',
      '[test:limit] 超过 40 条只保留前 40 条', '[test:file] 附件最大容量为 8 MiB',
    ] };
    const hints = specQualityHints(draft);
    expect(hints).toMatchObject([
      { kind: 'boundary', conditions: [6], example: expect.stringContaining('8 MiB') },
      { kind: 'failure', conditions: [3], example: expect.stringContaining('导出') },
    ]);
    const extra = ['[test:size] 超过 8 MiB 时拒绝添加附件', '[test:disk] 导出失败时不覆盖已有文件'];
    expect(specQualityHints({ ...draft, criteria: [...draft.criteria, ...extra] })).toEqual([]);
  });

  it('[spec.conflict] 只提示同一主体和场景中相反的授权或相同单位下不同的明确限额', () => {
    const draft = { goal: '', scope: '', criteria: [
      '[test:view] 访客可以查看附件。', '[test:deny] 访客不得查看附件',
      '[test:admin] 管理员可以查看附件', '[test:private] 访客不得查看私有附件',
      '[test:small] 每页最多返回 10 条', '[test:big] 每页最多返回20条。',
      '[test:another] 每组最多返回 20 条', '[test:more] 每页至少返回 5 条',
      '[test:equal] 单个附件不超过 2 MiB', '[test:same] 单个附件不超过 2.0 MiB',
      '[test:condition] 已授权时访客可以查看附件', '[test:other] 访客不能查看附件时提示申请权限',
    ] };
    const conflicts = specQualityHints(draft).filter(hint => hint.kind === 'conflict');
    expect(conflicts).toEqual([
      expect.objectContaining({ conditions: [1, 2], advice: expect.stringContaining('权限') }),
      expect.objectContaining({ conditions: [5, 6], advice: expect.stringContaining('限额') }),
    ]);
    expect(specQualityHints({ ...draft, criteria: draft.criteria.filter((_, i) => i !== 1 && i !== 5) })
      .some(hint => hint.kind === 'conflict')).toBe(false);
  });

  it('识别同一正文重复登记，允许不同预期共用测试标识', () => {
    const criteria = ['[test:first] 结果按名称排序', '[test:second] [assert:name] 结果按名称排序  ', '[test:first] 空值排在最后'];
    expect(specQualityHints({ goal: '', scope: '', criteria })).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'duplicate', conditions: [1, 2] }),
      expect.objectContaining({ kind: 'shared', conditions: [1, 3] }),
    ]));
  });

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
