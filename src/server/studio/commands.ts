import { randomUUID } from 'node:crypto';
import { needsResponse, priorities, ticketKey, workerNames, type Ticket } from '../../shared/studio.js';
import { coverage, decisions, pendingFailures, testsReady } from '../../shared/studio-checks.js';
import { comparisonState } from '../../shared/studio-comparison.js';
import { resolveComparison } from './comparison.js';
import { linkEvidence, priorChecks } from './evidence.js';
import { confirmImpacts, publish } from './specifications.js';
import { confirmRequirement, newRound } from './rounds.js';
import { plans } from './files.js';
import { event, StudioStore } from './store.js';
import { manualReview } from './review.js';
import { atStage, checkVersion, field, priority, requirement, requireThat, StudioError, type Input } from './validation.js';

export function createTicket(store: StudioStore, projectId: string, data: Input, seed = false) {
  const project = store.project(projectId);
  const title = field(data.title, '标题', 160);
  const brief = field(data.brief, '需求描述', 12000, false);
  const issue: Ticket = {
    id: randomUUID(), number: store.nextNumber(), projectId, title, brief, priority: priority(data.priority),
    goal: title, scope: '', questions: [], criteria: [], stage: 'clarify', revision: 1, version: 0, base: '',
    createdAt: new Date().toISOString(), updatedAt: '', rounds: [], events: [], revisions: [], originalTitle: title,
  };
  if (data.fromIssue !== undefined) {
    const previous = store.read(field(data.fromIssue, '关联需求', 64));
    const target = previous.rounds.at(-1)?.target;
    requireThat(previous.projectId === projectId && previous.stage === 'done' && !previous.archived && !previous.job && target,
      'NOT_DELIVERED', '只能基于同一项目中已交付且未归档的需求发起变更。');
    checkVersion(previous, data);
    issue.previous = { id: previous.id, number: previous.number, title: previous.title, target, revision: previous.revision,
      checks: priorChecks(previous) };
    issue.criteria = previous.criteria;
    issue.scope = previous.scope;
    (previous.followUps ??= []).push({ id: issue.id, number: issue.number, title });
    event(previous, '提出后续变更', ticketKey(issue.number) + ' ' + title);
    store.save(previous);
    event(issue, '基于已交付需求提出变更', ticketKey(previous.number) + ' ' + previous.title);
  } else event(issue, '提出需求', brief || title, project.example && seed ? '示例' : '我');
  return store.save(issue);
}
export function update(issue: Ticket, data: Input, store: StudioStore, fromCli = false) {
  const kind = fromCli ? 'note' : field(data.kind, '操作', 30);
  checkVersion(issue, data);
  requireThat(!issue.archived || kind === 'restore', 'ARCHIVED', '请先恢复这条归档需求。');
  requireThat(!issue.job || kind === 'note', 'JOB_ACTIVE', '已有任务运行中，可先停止再修改。');
  if (kind === 'note') {
    event(issue, '补充进展', field(data.message, '进展'), fromCli ? '外部 Agent' : '我');
    return;
  }
  if (kind !== 'priority') delete issue.pausedFlow;
  if (!['priority', 'archive', 'restore'].includes(kind)) {
    delete issue.error;
    delete issue.errorCode;
  }
  switch (kind) {
    case 'edit':
      atStage(issue, 'clarify');
      Object.assign(issue, requirement(data));
      if (data.title !== undefined) issue.title = field(data.title, '标题', 160);
      event(issue, '更新需求和澄清记录', issue.goal);
      break;
    case 'confirm': {
      atStage(issue, 'clarify');
      if (data.goal !== undefined) Object.assign(issue, requirement(data));
      if (data.title !== undefined) issue.title = field(data.title, '标题', 160);
      requireThat(!issue.questions.some(q => !q.answer), 'OPEN_QUESTIONS', '请先回答或移除未解决的问题。');
      requireThat(issue.goal && issue.criteria.length, 'INCOMPLETE', '请填写目标和至少一条验收标准。');
      requireThat(!issue.previous?.checks?.some(check => check.regression && issue.criteria.filter(c => c === check.text).length > 1),
        'DUPLICATE_REGRESSION', '同一条回归标准只保留一次，请合并重复项。', 400);
      confirmRequirement(issue);
      event(issue, '确认第 ' + issue.revision + ' 版需求', issue.criteria.join('\n'));
      break;
    }
    case 'revise':
      atStage(issue, 'develop', 'test', 'review', 'accept', 'done');
      requireThat(!issue.applied, 'ALREADY_APPLIED', '已应用到项目，请从最新代码另建一条需求。');
      issue.stage = 'clarify'; issue.revision++;
      delete issue.suggestions;
      issue.changeReason = field(data.reason, '变更原因');
      event(issue, '重新梳理需求', issue.changeReason);
      break;
    case 'savePlan':
      atStage(issue, 'develop');
      requireThat(!issue.rounds.at(-1)?.tasks.length, 'PLAN_LOCKED', '已启动开发，不能覆盖本轮任务。');
      issue.suggestions = plans(data.tasks, issue.criteria.length);
      if (data.base !== undefined) issue.rounds.at(-1)!.planBase = field(data.base, '分工起点', 64);
      event(issue, '保存开发分工', issue.suggestions.map(t => t.title).join('、'));
      break;
    case 'replan': {
      atStage(issue, 'develop');
      const current = issue.rounds.at(-1);
      requireThat(current?.tasks.length && !current.target, 'NO_TASKS', '当前分工还可以直接编辑。');
      const reason = field(data.reason, '调整原因', 2000);
      issue.suggestions = plans(current.tasks, issue.criteria.length);
      newRound(issue, current.reason);
      event(issue, '重新分配开发任务', reason);
      break;
    }
    case 'return': {
      atStage(issue, 'test', 'review', 'accept');
      const reason = field(data.reason, '退回原因');
      newRound(issue, reason);
      event(issue, '退回开发', reason);
      break;
    }
    case 'takeover': {
      atStage(issue, 'review');
      const review = issue.rounds.at(-1)?.review;
      const index = data.index;
      requireThat(review && review.target === data.target && typeof index === 'number' && needsResponse(review, index) &&
        review.panel[index].worker !== 'manual', 'WRONG_REVIEW', '只能接手当前尚未完成的评审任务。');
      const member = review.panel[index];
      event(issue, member.role + ' 改为手动接手', '原执行者 ' + workerNames[member.worker] + '，已提交的意见和核对记录保留。');
      member.worker = 'manual';
      break;
    }
    case 'opinion':
    case 'vote': manualReview(issue, data); break;
    case 'resolveFailure': {
      atStage(issue, 'test');
      const round = issue.rounds.at(-1)!;
      const target = round.target;
      const pending = pendingFailures(issue).find(f => f.key === data.failure);
      requireThat(target && target === data.target && pending, 'WRONG_FAILURE', '请刷新并核对待处理的失败和代码版本。');
      const decision = data.decision;
      requireThat(decision === 'retest' || decision === 'irrelevant' || decision === 'risk',
        'INVALID_INPUT', '请选择处理方式。', 400);
      const reason = field(data.reason, '处理依据', 1000);
      const retest = decision === 'retest' ? pending.retest : undefined;
      requireThat(decision !== 'retest' || retest, 'NO_RETEST', '请用原测试方式在本轮重新验证并通过。');
      (round.resolutions ??= []).push({ failure: pending.key, decision, reason, target, retest, at: new Date().toISOString() });
      if (testsReady(issue)) issue.stage = 'review';
      event(issue, '失败 ' + pending.key + ' · ' + decisions[decision], reason);
      break;
    }
    case 'resolveComparison':
      atStage(issue, 'review');
      event(issue, '保留对照疑点并继续评审', resolveComparison(issue, data));
      break;
    case 'linkEvidence': {
      atStage(issue, 'review', 'accept');
      const ids = linkEvidence(issue, issue.rounds.at(-1)!, data);
      event(issue, '核对测试依据', '第 ' + data.run + ' 次测试 · 标准 ' + ids.join('、'));
      break;
    }
    case 'supplement': {
      atStage(issue, 'review', 'accept');
      const round = issue.rounds.at(-1)!;
      requireThat(round.target && round.target === data.target, 'WRONG_TARGET', '请核对补测的代码版本。');
      if (round.review) {
        (round.priorReviews ??= []).push({ review: round.review, tests: round.tests.length, version: issue.version });
        delete round.review;
      }
      issue.stage = 'test';
      event(issue, '返回测试', '保留原测试与评审记录，补测后需重新评审。');
      break;
    }
    case 'accept': {
      atStage(issue, 'accept');
      const round = issue.rounds.at(-1)!;
      requireThat(round.target && round.target === data.target && round.review?.target === round.target &&
        round.review.state === 'approved' && testsReady(issue) && !comparisonState(issue).pending,
      'NO_CONSENSUS', '请完成同一版本的测试和一致评审后再确认交付。');
      requireThat(round.revision === issue.revision && issue.criteria.length && coverage(issue).every(row => row.proof),
        'MISSING_EVIDENCE', '仍有验收标准没有测试依据。请核对已有结果或补充测试。');
      issue.stage = 'done';
      event(issue, '确认交付', round.target);
      round.deliveredAt = issue.updatedAt;
      const book = store.specs(issue.projectId);
      if (data.spec !== undefined) publish(issue, round, book, data);
      confirmImpacts(round, book, data);
      break;
    }
    case 'publish': {
      atStage(issue, 'done');
      const round = issue.rounds.at(-1)!;
      event(issue, '确认项目规格', round.target);
      publish(issue, round, store.specs(issue.projectId), data);
      break;
    }
    case 'priority':
      issue.priority = priority(data.priority);
      event(issue, '调整优先级', priorities[issue.priority]);
      break;
    case 'archive': issue.archived = true; event(issue, '归档需求'); break;
    case 'restore': issue.archived = false; event(issue, '恢复需求'); break;
    default: throw new StudioError('INVALID_INPUT', '未知操作。', 400);
  }
}
