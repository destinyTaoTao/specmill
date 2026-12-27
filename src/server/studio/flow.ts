import { coverage, testCommands, testsReady } from '../../shared/studio-checks.js';
import { comparisonPlan, comparisonState } from '../../shared/studio-comparison.js';
import type { Flow, JobKind, Ticket } from '../../shared/studio.js';
import { atStage, field, requireThat, type Input } from './validation.js';

export function approveFlow(issue: Ticket, data: Input): Flow {
  atStage(issue, 'develop');
  const base = field(data.base, '计划起点', 64);
  const runner = data.runner;
  requireThat(typeof runner === 'string' && Object.hasOwn(testCommands, runner) && data.trusted === true,
    'NEED_TRUST', '连续执行需要明确允许在本机运行选定的测试。', 400);
  requireThat(data.review === true, 'NEED_REVIEWERS', '请确认由 Codex 和 Pi 共同评审。', 400);
  const round = issue.rounds.at(-1)!;
  requireThat(!round.tasks.length, 'PLAN_LOCKED', '请从尚未开始的分工发起连续执行。');
  return { base, revision: issue.revision, startRound: round.number, runner: runner as Flow['runner'] };
}

export function flowSummary(flow: Flow) {
  return ['连续执行至待交付', testCommands[flow.runner], flow.runner === 'maven' && '有新增用例时对照旧版',
    'Codex 和 Pi 共同评审', '起点 ' + flow.base].filter(Boolean).join(' · ');
}

type Step = { kind: JobKind; data?: Input };
export function nextFlowStep(issue: Ticket, flow: Flow): Step | string {
  const round = issue.rounds.at(-1)!;
  const { runner } = flow;
  if (issue.stage === 'develop') {
    if (round.tasks.length && round.tasks.every(t => t.status === 'done')) return { kind: 'integrate' };
    return '请核对返修要求和分工。';
  }
  if (issue.stage === 'test') {
    if (round.suggestedRunner !== runner) return '测试方式与计划不一致，请检查项目后选择测试方式。';
    if (round.tests.length) return '请核对本轮测试结果。';
    return { kind: 'test', data: { runner, target: round.target, trusted: true } };
  }
  if (issue.stage === 'review') {
    if (!testsReady(issue) || coverage(issue).some(item => !item.proof)) return '请先核对缺少的测试依据。';
    const { current, pending } = comparisonState(issue);
    if (runner === 'maven' && !current && !round.review) {
      const plan = comparisonPlan(issue);
      if (plan.cases.length) return { kind: 'compare', data: { target: round.target, base: issue.base, run: plan.run, trusted: true } };
    }
    if (pending) return '旧版对照有疑点，请先核对结果。';
    if (!round.review) return { kind: 'review', data: { panel: [
      { worker: 'codex', role: '实现正确性' }, { worker: 'pi', role: '边界与测试' },
    ] } };
    return '评审尚未达成一致，请核对意见。';
  }
  return '请核对验收依据并确认交付。';
}
