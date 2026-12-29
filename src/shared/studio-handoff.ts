import { countLabel, coverage, decisions, failures, latestTests, missingCases, outcome, proofLabels } from './studio-checks.js';
import { findings, sharedVotes, type DevelopmentTask, type Review, type TaskPlan, type Ticket, type TicketView } from './studio.js';
import { taskInputs } from './studio-inputs.js';
import { comparisonState, comparisonSummary } from './studio-comparison.js';
import { regressionNotes } from './studio-specs.js';

// Use the same bounded test context in CLI model prompts and copied reviews.
// Keep terminal output, case names, manual commands and owner notes local.
export function reviewEvidence(ticket: Ticket) {
  const round = ticket.rounds.at(-1)!;
  const { current } = comparisonState(ticket);
  const parent = ticket.rounds.at(-2);
  const earlier = parent?.target && parent.target === round.parent && parent.revision === round.revision
    ? latestTests(parent) : undefined;
  const tests = round.tests.map(t => ({
    source: t.source, passed: t.passed, unverified: t.unverified, target: t.target, at: t.at,
    command: t.source === 'runner' ? t.command : undefined,
    counts: t.report && { passed: t.report.passed, failed: t.report.failed, skipped: t.report.skipped,
      expected: t.report.expected, todo: t.report.todo },
  }));
  return {
    comparison: current && comparisonSummary(current),
    criteriaEvidence: coverage(ticket).map(({ criterion, proof, regression }) => {
      const evidence = { criterion, via: proof?.via, run: proof?.run };
      if (!proof?.regression || !regression) return { ...evidence, regression: undefined };
      const run = earlier?.get('runner:' + regression.command);
      const before = run && parent?.tests[run - 1];
      const restored = before && before.report?.cases ? missingCases(regression.cases, before).length : 0;
      return { ...evidence, regression: { passed: regression.cases.length, restored } };
    }),
    tests, test: tests.at(-1),
    failures: failures(ticket).map(({ key, test, resolution, missing }) => ({
      key, source: test.source, target: test.target, command: test.source === 'runner' ? test.command : undefined,
      disposition: resolution?.decision, retestedAtTarget: resolution?.retest ? resolution.target : undefined,
      missingCases: missing.length,
    })),
  };
}
const join = (...parts: (string | undefined | false)[]) => parts.filter(Boolean).join('\n\n');
function verifyBrief(ticket: TicketView) {
  const round = ticket.rounds.at(-1)!;
  const packet = reviewEvidence(ticket);
  const checks = packet.criteriaEvidence;
  return join(ticket.documents['02-澄清.md'], round.reason && '本轮要求\n' + round.reason,
    '验证目录 ' + round.directory + '\n核对 HEAD ' + round.target +
    (round.baseline ? '\n核验已有功能，只读检查以下文件\n' + round.files!.join('\n') :
      '\n查看完整改动\n    git diff ' + ticket.base + ' ' + round.target),
    regressionNotes(ticket.impacts),
    packet.comparison && join('新旧版本对照 · 起点 ' + packet.comparison.base +
      (packet.comparison.acknowledged ? ' · 已说明局限，仍需核对' : ''),
      !!packet.comparison.focusedClasses && '旧版仅对照 ' + packet.comparison.focusedClasses + ' 个相关测试类',
      !!packet.comparison.scopeMismatch && '两版测试范围或跳过状态不一致',
      ...packet.comparison.checks.map(c => '标准 ' + c.criterion + (c.missing ? ' · 缺少可对照的用例' :
        ' · 旧版断言失败 ' + c.assertions + ' · 两版都通过 ' + c.bothPassed + ' · 无法核实 ' + c.inconclusive)),
      !!packet.comparison.otherFailures && '旧版另有 ' + packet.comparison.otherFailures + ' 个用例失败'),
    '标准已关联 ' + checks.filter(c => c.run).length + '/' + checks.length + '\n' +
    checks.map(c => {
      if (!c.via) return c.criterion + '. 缺少依据';
      const label = c.regression ? '原用例重跑通过 ' + c.regression.passed +
        (c.regression.restored ? '，其中本轮恢复 ' + c.regression.restored : '') : proofLabels[c.via];
      return c.criterion + '. ' + label + ' · 测试 ' + c.run;
    }).join('\n'),
    ...packet.tests.map((t, i) => '测试 ' + (i + 1) + ' · ' + (t.command ?? '手动验证') + ' · ' + outcome(round.tests[i]) +
      (t.counts ? ' · ' + countLabel(t.counts) : '')),
    ...packet.failures.map(f => '失败 ' + f.key + ' · ' + (f.disposition ? decisions[f.disposition] : '未处理') +
      (f.missingCases ? ' · ' + f.missingCases + ' 个用例未复测' : '')));
}
export function testHandoff(ticket: TicketView, runner: string) {
  const method = runner === 'node' ? 'node --test' : runner === 'python' ? 'python -B -m unittest discover -v' :
    runner === 'npm' ? 'npm test' : runner === 'maven' ? 'mvn test' : '按标准手动验证';
  return join('请接手测试，只在验证目录核对，不修改代码。运行项目前请确认负责人授权。', verifyBrief(ticket),
    '建议入口 ' + method, '按标准返回测试步骤、实际结果和缺口。需要修改时先交回负责人。');
}
export function referenceNotes(tasks: (TaskPlan & { commit?: string })[], task: TaskPlan) {
  const results = taskInputs(tasks, task).map(({ path, from }) =>
    '- ' + path + '（任务 ' + (from + 1) + ' · ' + (tasks[from].commit ?? '等待完成') + '）');
  return join(!!task.checks?.length && '负责标准 ' + task.checks.join('、') + '（计划分工，仍需验证）',
    !!task.context?.length && '起点只读参考\n- ' + task.context.join('\n- '),
    !!results.length && '本轮只读参考\n' + results.join('\n'));
}
export function developmentHandoff(ticket: TicketView, task: DevelopmentTask) {
  const round = ticket.rounds.at(-1)!;
  return join('请接手任务 ' + task.title, ticket.documents['02-澄清.md'], round.reason && '本轮要求\n' + round.reason,
    '仅在此目录开发 ' + task.directory + '\n起点 ' + (task.start ?? round.parent), '只可修改\n' + task.files.join('\n'),
    referenceNotes(round.tasks, task), task.instructions,
    regressionNotes(ticket.impacts?.filter(s => s.files.some(file => task.files.includes(file)))),
    '保留已有修改，不操作其他工作目录。完成后汇报改动和验证结果，由负责人收集。');
}
export function reviewHandoff(ticket: TicketView, review: Review, index: number) {
  const voting = review.state === 'discussing';
  return join('请担任' + review.panel[index].role + '评审。只读检查，不修改代码。',
    voting ? '逐条核对意见，给出要修复的问题编号和判断依据。' :
      '独立检查需求、实现与断言，给出总结和可复现的问题。用例名匹配不代表断言充分。',
    verifyBrief(ticket),
    voting && join('本轮独立意见', ...review.opinions.map(o => o!.role + ' · ' + o!.summary),
      ...findings(review).map(f => f.id + ' · ' + f.role + ' · ' + f.text),
      ...sharedVotes(review).map((votes, n) => join('第 ' + (n + 1) + ' 次核对', review.guidance[n],
        ...votes.map(v => v!.role + ' · ' + (v!.fix.join('、') || '通过') + ' · ' + v!.reasoning))),
      review.guidance.at(-1) && '本次补充依据\n' + review.guidance.at(-1)));
}
