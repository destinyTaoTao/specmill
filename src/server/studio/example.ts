import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TaskPlan, Ticket } from '../../shared/studio.js';
import { createTicket } from './commands.js';
import { confirmRequirement } from './rounds.js';
import { git, Repository } from './git.js';
import { directory } from './paths.js';
import { event, interrupt, StudioStore } from './store.js';
import { messageOf } from './validation.js';

const shipping: TaskPlan[] = [
  { worker: 'codex', title: '计算订单运费', instructions: '实现 CommonJS 导出的 shipping(totalCents)，返回运费分数。', files: ['shipping.cjs'] },
  { worker: 'pi', title: '验证免邮门槛', instructions: '用 node:test 测试 require("./shipping.cjs") 导出的函数。覆盖低于、等于和高于门槛的情况。', files: ['shipping.test.cjs'] },
];

export async function createExample(db: StudioStore, input: Record<string, unknown>) {
  const existing = db.projects().find(p => p.example);
  if (existing) return existing;
  const repo = directory(db.dataDir, 'studio', 'examples', randomUUID());
  await git(repo, ['init', '-q', '--template=']);
  const seed = {
    'shipping.cjs': 'module.exports = function shipping(totalCents) { return 600; };\n',
    'catalog.cjs': 'module.exports = products => products;\n',
    'cart.cjs': 'module.exports = (cart, item) => [...cart, item];\n',
    'total.cjs': 'module.exports = items => 0;\n',
    'total.test.cjs': [
      "const test = require('node:test');", "const assert = require('node:assert/strict');", "const total = require('./total.cjs');",
      "test('空购物车金额为 0', () => assert.equal(total([]), 0));",
      "test('两件 19 元商品和一件 1 元商品共 3900 分', () => assert.equal(total([{price: 1900, qty: 2}, {price: 100, qty: 1}]), 3900));", '',
    ].join('\n'),
  };
  for (const [name, body] of Object.entries(seed)) await writeFile(join(repo, name), body, { flag: 'wx' });
  await git(repo, ['add', '--all']); await git(repo, ['commit', '-qm', 'SpecMill example shop']);
  let prepared: Ticket | undefined;
  const { id } = db.change('example', input, () => {
    const project = db.saveProject('晴空商店', repo, undefined, true);
    const sample = (title: string, brief: string, criteria: string[], priority: string, question?: string, tasks?: TaskPlan[]) => {
      const ticket = db.read(createTicket(db, project, { title, brief, priority }, true));
      ticket.criteria = criteria;
      if (question) ticket.questions = [{ prompt: question, answer: '' }];
      if (tasks) {
        confirmRequirement(ticket); ticket.suggestions = tasks;
        event(ticket, '准备好开发任务', criteria.join('\n'), '示例');
      } else event(ticket, '等待确认方案', question ?? '', '示例');
      db.save(ticket);
      return ticket;
    };
    sample('按价格区间筛选商品', '用户想在商品列表快速找到预算以内的商品。', ['筛选后只显示价格在区间内的商品'], 'normal',
      '价格刚好等于上限时是否保留？');
    sample('缺货商品不允许加入购物车', '避免结算时才发现商品不可购买。', ['库存为零时，购物车里不增加该商品'], 'high',
      '库存不足时，需要显示什么提示？');
    sample('合并购物车中的同款商品', '重复加入商品时只增加数量。', ['相同 id 合并数量，不同 id 分开保留'], 'normal', undefined, [
      { title: '按商品编号合并', instructions: 'cart.cjs 的每项含 id 和 qty，返回新数组，补充 node:test 单元测试。', worker: 'codex', files: ['cart.cjs', 'cart.test.cjs'] },
    ]);
    sample('订单满 99 元免运费', '小于 99 元收 6 元运费，满 99 元免运费。输入和输出均为非负整数，单位是分。',
      ['金额 9899 分时运费为 600 分', '金额等于或超过 9900 分时运费为 0', 'Node 测试覆盖临界值'], 'high', undefined, shipping);
    prepared = sample('汇总购物车商品金额', '单价以分计算。按每件商品的单价与数量计算总价。',
      ['空购物车金额为 0', '两件 19 元商品和一件 1 元商品共 3900 分'], 'normal', undefined, []);
    prepared.job = { id: randomUUID(), kind: 'develop', startedAt: new Date().toISOString() };
    event(prepared, '准备本机练习代码', '', '示例');
    db.save(prepared);
    return project;
  });
  for (const issue of db.list().filter(item => item.projectId === id)) db.view(issue.id);
  if (prepared) await integrateExample(db, repo, prepared);
  return db.project(id);
}

// The example is real, local Git content. No model is contacted, no tests or
// approvals are fabricated. The next step is for the user to run the tests.
async function integrateExample(db: StudioStore, repo: string, ticket: Ticket) {
  const signal = new AbortController().signal;
  try {
    const checkout = new Repository(db.dataDir, ticket);
    const base = await checkout.prepare(repo, ticket, signal);
    const dir = await checkout.worktree(base, 'example', signal);
    await writeFile(join(dir, 'total.cjs'), 'module.exports = items => items.reduce((sum, item) => sum + item.price * item.qty, 0);\n');
    const commit = await checkout.collect(dir, base, ['total.cjs'], 'Implement totals');
    const current = db.read(ticket.id);
    current.base = base;
    const round = current.rounds.at(-1)!;
    round.parent = base;
    round.tasks = [{ worker: 'manual', status: 'done', files: ['total.cjs'], title: '按分计算商品小计',
      instructions: '', directory: dir, commit, summary: '本机示例代码，等待运行测试。' }];
    const result = await checkout.integrate(current, signal);
    const finished = db.read(ticket.id);
    finished.base = base;
    Object.assign(finished.rounds.at(-1)!, round, result);
    delete finished.job;
    finished.stage = 'test';
    event(finished, '示例代码已合并，等待测试', result.target, '示例');
    db.save(finished);
  } catch (error) {
    const issue = db.read(ticket.id);
    interrupt(issue, messageOf(error));
    db.save(issue);
  }
  db.view(ticket.id);
}
