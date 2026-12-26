import { describe, expect, it } from 'vitest';
import { applyFields, suggestFields } from '../../src/shared/field-suggestions.js';

describe('field suggestions before saving the draft', () => {
  it('keeps the operation column out of pasted table rows without losing a previous field or the response', () => {
    const text = '[test:list] 引文包含 entry_id。| search_orders | 带 account_id 时返回 next_cursor、角色、时间、起止字符 | read |';
    expect(suggestFields(text)[0].candidates.map(item => item.field))
      .toEqual(['entry_id', 'next_cursor', 'role', 'occurred_at', 'start', 'end']);
    expect(suggestFields('[test:list] 返回 a_id | b_id')[0].candidates.map(item => item.field)).toEqual(['a_id', 'b_id']);
  });
  it('distinguishes returned fields from operation names, inputs and negated checks', () => {
    const excerpt = '| search_orders | 传入 `account_id`，带 page_number 时返回 next_cursor 和 `orderId` | read |';
    const draft = '[test:list] 不检查 `secret`，返回 createdAt';
    const [row] = suggestFields(draft, excerpt);
    expect(row.candidates.map(item => item.field)).toEqual(['createdAt', 'next_cursor', 'orderId']);
  });
  it('avoids assigning ambiguous or fenced source declarations and ignores invalid declarations', () => {
    const criteria = '[test:a] 查询结果';
    for (const selection of ['[test:a] `first`\n[test:a] `second`', '~~~ts\n[test:a] `example`\n~~~', '[test:a] [assert:] `ignored`']) {
      expect(suggestFields(criteria, selection)).toEqual([]);
    }
    expect(suggestFields(criteria + '\n[test:a] 另一个场景', '[test:a] `shared`')).toEqual([]);
  });

  it('uses a single scoped source paragraph to surface omissions absent from the linked condition', () => {
    const excerpt = '节选的 `start`、`end` 指原文区间，沿用相同来源 ID、角色、时间及权限。';
    const quote = '| 引文 | 返回来源 id、角色、时间、起止字符、引文 |';
    const draft = '[test:summary] 节选可还原\n[test:quote] 引文脱敏';
    expect(suggestFields(draft, excerpt)).toEqual([]);
    const [first] = suggestFields(draft, excerpt, 0);
    expect(first.candidates.map(item => item.field)).toEqual(['start', 'end', 'role', 'occurred_at']);
    expect(first.candidates.every(item => item.source === 'excerpt')).toBe(true);
    expect(suggestFields(draft, quote, 1).map(row => row.key)).toEqual(['quote']);
    expect(suggestFields('[test:quote] 引文脱敏', quote)[0].candidates.map(item => item.field))
      .toEqual(['role', 'occurred_at', 'start', 'end']);
    expect(suggestFields('[test:a] 人工检查', excerpt + '\n' + quote)).toEqual([]);
    expect(suggestFields('[test:a] 人工检查', '- [test:b] `another`')).toEqual([]);
    expect(suggestFields(draft, '- [test:quote] 比较 `ticketId`\n- [test:other] `secret`'))
      .toMatchObject([{ key: 'quote', candidates: [{ field: 'ticketId', source: 'excerpt' }] }]);
  });

  it('extracts explicit names and ignores syntax, generic prose, invalid links, manual and multi-test conditions', () => {
    const criteria = [
      '人工确认 `ignored`', '[test:a,b] 角色', '[test:bad,] 起止位置', '[test:c] [assert:] `name`',
      '[test:d] 时间变化，启动成功。`bad-key` `run()` `x.y` `--option` `123`',
      '[test:e] `orderId`、`user_name`、`orderId`，返回 {"total": 3} 和 trace_id',
    ].join('\n');
    expect(suggestFields(criteria)).toMatchObject([{ index: 6, line: 5, candidates: [
      { field: 'orderId' }, { field: 'user_name' }, { field: 'total' }, { field: 'trace_id' },
    ] }]);
  });

  it('merges only selected fields, retaining formatting, repeated keys and unrelated lines', () => {
    const text = '  [test:a] [assert:id,role] 角色和发生时间  \r\n\r\n[test:a] `other`\r\n手工';
    expect(suggestFields(text)).toMatchObject([{ line: 0, candidates: [{ field: 'occurred_at' }] }, { line: 2, index: 2 }]);
    const selection = { line: 0, field: 'occurred_at' };
    const merged = text.replace('id,role', 'id,role,occurred_at');
    expect(applyFields(text, [selection, selection])).toEqual({ text: merged });
    expect(suggestFields(merged)).toMatchObject([{ line: 2 }]);
    expect(applyFields(text, [selection, { line: 1, field: 'admin' }])).toHaveProperty('error');
  });

  it('keeps each edit atomic when condition, key or text limits are reached', () => {
    const fields = (start: number) => Array.from({ length: 16 }, (_, i) => 'f' + (start + i)).join(',');
    const one = '[test:a] [assert:' + fields(0) + '] `new_name`';
    const two = '[test:a] [assert:' + fields(16) + '] 保留字段';
    const last = '[test:a] `new_name`';
    expect(applyFields(one, [{ line: 0, field: 'new_name' }])).toHaveProperty('error', expect.stringContaining('16'));
    expect(applyFields([one, two, last].join('\n'), [{ line: 2, field: 'new_name' }])).toHaveProperty('error', expect.stringContaining('32'));
    expect(applyFields(last.padEnd(4000), [{ line: 0, field: 'new_name' }])).toHaveProperty('error', expect.stringContaining('4,000'));
  });

  it('offers local, explainable fields from requirements, with no implicit selections', () => {
    const draft = '[test:a] 保留说话人角色和发生时间\n[test:b] 提供引文的起止字符';
    const suggestions = suggestFields(draft);
    expect(suggestions.map(row => row.candidates.map(item => item.field))).toEqual([['role', 'occurred_at'], ['start', 'end']]);
    expect(suggestions[0].candidates[0]).toMatchObject({ source: 'criterion', reason: expect.stringContaining('角色') });
    expect(applyFields(draft, [])).toEqual({ text: draft });
    expect(applyFields(draft, [{ line: 0, field: 'role' }])).toEqual({
      text: '[test:a] [assert:role] 保留说话人角色和发生时间\n[test:b] 提供引文的起止字符',
    });
  });
});
