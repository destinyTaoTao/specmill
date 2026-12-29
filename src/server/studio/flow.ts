import { coverage, flowRetests, regressionGaps, repairHint, testCommands, testsReady } from '../../shared/studio-checks.js';
import { assertionRepair, formattingRepair } from '../../shared/studio-assignment.js';
import { comparisonPlan, comparisonState } from '../../shared/studio-comparison.js';
import type { Flow, JobKind, Round, Ticket } from '../../shared/studio.js';
import { atStage, field, requireThat, type Input } from './validation.js';
import { newRound } from './rounds.js';

export function approveFlow(issue: Ticket, data: Input): Flow {
  const base = field(data.base, '计划起点', 64);
  const runner = data.runner;
  requireThat(typeof runner === 'string' && Object.hasOwn(testCommands, runner) && data.trusted === true,
    'NEED_TRUST', '连续执行需要明确允许在本机运行选定的测试。', 400);
  requireThat(data.review === true, 'NEED_REVIEWERS', '请确认由 Codex 和 Pi 共同评审。', 400);
  if (data.kind !== 'startFlow') {
    const flow = issue.pausedFlow;
    const first = flow && issue.rounds[flow.startRound - 1];
    requireThat(flow && first && flow.base === base && (!first.parent || first.parent === base) &&
      (flow.retry === 'available') === (data.retryInvalid === true) &&
      (flow.repair === 'available') === (data.repair === true) &&
      (flow.format === 'available') === (data.format === true) &&
      !!flow.focusComparison === (data.focusComparison === true) &&
      flow.runner === runner && flow.revision === issue.revision && first.revision === issue.revision,
      'STALE_FLOW', '请刷新后核对中断时的执行计划。');
    requireThat(data.tasks === undefined, 'PLAN_LOCKED', '续做不能更换分工，请重新分配任务。', 400);
    if (data.kind === 'confirmFlow') confirmRetests(issue, data);
    return flow;
  }
  atStage(issue, 'develop');
  const round = issue.rounds.at(-1)!;
  requireThat(!round.tasks.length, 'PLAN_LOCKED', '请从尚未开始的分工发起连续执行。');
  return { base, revision: issue.revision, startRound: round.number, runner: runner as Flow['runner'],
    focusComparison: data.focusComparison === true && runner === 'maven' ? true : undefined,
    repair: data.repair === true && runner === 'maven' ? 'available' : undefined,
    format: data.format === true && runner === 'maven' ? 'available' : undefined,
    retry: data.retryInvalid === true ? 'available' : undefined };
}

function confirmRetests(issue: Ticket, data: Input) {
  const round = issue.rounds.at(-1)!;
  const pending = flowRetests(issue);
  const keys = data.failures;
  requireThat(round.target && round.target === data.target && round.tests.length === data.run &&
    pending.length && Array.isArray(keys) && keys.length === pending.length && pending.every((f, i) => f.key === keys[i]),
    'WRONG_FAILURE', '待核对的失败或补测已变化，请刷新后重新确认。');
  const at = new Date().toISOString();
  for (const item of pending) (round.resolutions ??= []).push({
    at, failure: item.key, decision: 'retest', target: round.target, retest: item.retest,
    reason: '负责人核对本轮 Maven 补测及原失败记录后确认已解决。',
  });
  requireThat(testsReady(issue), 'NEED_TEST', '请重新核对测试结果。');
  issue.stage = 'review';
}

export function flowSummary(flow: Flow) {
  return ['连续执行至待交付', testCommands[flow.runner], flow.runner === 'maven' && (flow.focusComparison ?
    '当前版完整回归，旧版优先对照相关测试类' : '有新增用例时对照旧版'),
    'Codex 和 Pi 共同评审', flow.retry === 'available' && '无效回复最多重试一次',
    flow.repair === 'available' && '限一次定向返修和复测',
    flow.format === 'available' && '限一次 mvn -o spring-javaformat:apply', '起点 ' + flow.base].filter(Boolean).join(' · ');
}

export function formatFiles(round: Round) {
  const log = round.tests[0]?.output;
  if (round.tests.length !== 1 || !log?.startsWith('退出码 1\n') || log.includes('…仅保留最后一段输出。') ||
    !/^\[INFO\] BUILD FAILURE\s*$/m.test(log) || log.includes('\n测试超过 ') ||
    log.match(/^\[ERROR\] Failed to execute goal /gm)?.length !== 1) return;
  return formattingRepair(round)?.files;
}

type Step = { kind: JobKind; data?: Input };
// A crash can leave the running marker after the result was committed.
// Probe a copy, since choosing a repair creates a round and spends its allowance.
export function recoverableFlow(issue: Ticket): Flow | undefined {
  const flow = issue.job?.flow;
  if (!flow || !['develop', 'test', 'review'].includes(issue.stage)) return;
  const probe = structuredClone(issue);
  probe.pausedFlow = probe.job!.flow!;
  const next = nextFlowStep(probe, probe.pausedFlow);
  if (typeof next !== 'string' || flowRetests(issue, flow).length) return flow;
}

export function nextFlowStep(issue: Ticket, flow: Flow): Step | string {
  const round = issue.rounds.at(-1)!;
  const resume = !!issue.pausedFlow;
  const { runner } = flow;
  if (issue.stage === 'develop') {
    if (round.tasks.length && round.tasks.every(t => t.status === 'done')) return { kind: 'integrate' };
    if (resume && round.tasks.length && round.tasks.every(t => t.worker !== 'manual')) {
      for (const task of round.tasks) if (task.status === 'error') task.status = 'waiting';
      return { kind: 'develop', data: { base: round.parent || flow.base, resume: true } };
    }
    return '请核对返修要求和分工。';
  }
  if (issue.stage === 'test') {
    if (round.suggestedRunner !== runner) return '测试方式与计划不一致，请检查项目后选择测试方式。';
    if (flow.format === 'available' && formatFiles(round)) return { kind: 'format' };
    if (flow.repair === 'available' && round.target && round.tests.length && !round.tests.at(-1)?.passed &&
      !regressionGaps(issue).some(g => g.missing.length) &&
      (round.number === flow.startRound || (round.formatted && round.number === flow.startRound + 1))) {
      // Formatting has no writer of its own. Keep the exact approved
      // dependency graph, but only consider the newest target and tests.
      const tasks = issue.rounds[flow.startRound - 1].tasks;
      const task = assertionRepair(issue, { ...round, tasks }, round.files ?? []);
      const check = task?.checks?.[0];
      if (task && check && !coverage(issue)[check - 1]?.regression && task.worker !== 'manual' &&
        /(^|\/)src\/main\/java\/.+\.java$/.test(task.files[0]) &&
        tasks.filter(t => t.checks?.includes(check)).length === 2) {
        newRound(issue, repairHint(issue));
        flow.repair = 'used';
        return { kind: 'develop', data: { base: round.target, tasks: [task] } };
      }
    }
    if (flowRetests(issue, flow).length) {
      issue.pausedFlow = flow;
      return '补测已通过，请核对原失败记录。';
    }
    if (round.tests.length) return '请核对本轮测试结果。';
    return { kind: 'test', data: { runner, target: round.target, trusted: true } };
  }
  if (issue.stage === 'review') {
    if (!testsReady(issue) || coverage(issue).some(item => !item.proof)) return '请先核对缺少的测试依据。';
    const { current, pending } = comparisonState(issue);
    if (runner === 'maven' && (!current || (resume && !current.checkout)) && !round.review) {
      const plan = comparisonPlan(issue);
      if (plan.cases.length) return { kind: 'compare', data: { target: round.target, base: issue.base, run: plan.run, trusted: true } };
    }
    if (pending) return '旧版对照有疑点，请先核对结果。';
    if (!round.review) return { kind: 'review', data: { panel: [
      { worker: 'codex', role: '实现正确性' }, { worker: 'pi', role: '边界与测试' },
    ] } };
    if (resume && round.review.state === 'collecting') return { kind: 'review' };
    if (resume && round.review.state === 'discussing') return { kind: 'discuss' };
    return '评审尚未达成一致，请核对意见。';
  }
  return '请核对验收依据并确认交付。';
}
