import { coverage, nextTestAction, type TestRunner } from './studio-checks.js';
import { comparisonState, type MavenComparison } from './studio-comparison.js';
import { developmentBatch } from './studio-inputs.js';
import type { ImpactRef, Publication, RuleImpact } from './studio-specs.js';

export const criteriaLimit = 60;
export const steps = {
  clarify: '需求澄清', develop: '开发', test: '测试', review: '评审', accept: '待交付', done: '已完成',
} as const;
export type Stage = keyof typeof steps;
export const stages = Object.keys(steps) as Stage[];
export type Priority = 'urgent' | 'high' | 'normal' | 'low';
export const priorities: Record<Priority, string> = { urgent: '紧急', high: '高', normal: '普通', low: '低' };
export type Engine = 'codex' | 'pi';
export type Worker = Engine | 'manual';
export const workerNames: Record<Worker, string> = { codex: 'Codex', pi: 'Pi', manual: '手动接手' };
export type Project = {
  id: string; name: string; repo: string; createdAt: string; version: number; example?: boolean;
};
export type Question = { prompt: string; answer: string };
export type Requirement = { goal: string; scope: string; criteria: string[]; questions: Question[] };
export type Revision = Requirement & { revision: number; title: string; reason: string; at: string };
export type TaskPlan = {
  title: string; worker: Worker; files: string[]; instructions: string;
  /** One-based assignments within this requirement revision. Never evidence. */
  checks?: number[];
  /** Read-only files at the start of the round, or from a peer's completed task, respectively. */
  context?: string[]; inputs?: string[];
};
export type DevelopmentTask = TaskPlan & {
  status: 'waiting' | 'running' | 'manual' | 'done' | 'error';
  directory?: string; start?: string; commit?: string; summary?: string; error?: string;
};
export type CaseStatus = 'passed' | 'failed' | 'skipped' | 'todo' | 'expected';
export type TestCase = {
  name: string; status: CaseStatus; suite?: string;
  /** XML suite of a nested Java class. The class in suite remains part of the case identity. */
  outerSuite?: string;
  /** Surefire only. An unclassified failure is insufficient for a version comparison. */
  failureKind?: 'assertion' | 'failure' | 'error';
  /** Exact stack frame of the reported Java test method, for display only. */
  line?: number;
};
export type PriorCheck = { text: string; regression?: { command: string; cases: Pick<TestCase, 'name' | 'suite'>[] } };
export type TestReport = Record<CaseStatus, number> & {
  cases?: TestCase[]; slowest?: { suite: string; durationMs: number };
};
/** An observation during mvn test. Never an independently creditable run. */
export type TestFeedback = Pick<TestReport, 'passed' | 'failed' | 'skipped'> & {
  elapsedMs: number; firstMs?: number; suites: string[]; failure?: TestCase;
};
export type TestResult = {
  target: string; command: string; passed: boolean; output: string; at: string; source: 'runner' | 'manual';
  report?: TestReport; unverified?: boolean;
  durationMs?: number; feedback?: TestFeedback;
  /** Numbered methods found in the starting commit need an explicit pairing. */
  preexisting?: string[];
};
export type FailureResolution = {
  failure: string; decision: 'retest' | 'irrelevant' | 'risk'; reason: string; at: string; target: string; retest?: number;
};
export type Evidence = {
  criterion: number; run: number; at: string; via: 'case' | 'manual' | 'owner'; names?: string[]; reason?: string;
  regression?: true;
};
export type Reviewer = { worker: Worker; role: string };
export type Opinion = Reviewer & { summary: string; findings: string[]; withheld?: true };
export type Vote = Reviewer & { reasoning: string; fix: string[]; withheld?: true };
export type Review = {
  target: string; panel: Reviewer[]; opinions: (Opinion | null)[]; votes: (Vote | null)[][];
  state: 'collecting' | 'discussing' | 'disputed' | 'changes' | 'approved'; guidance: string[];
};
export type Round = {
  number: number; parent: string; reason: string; tasks: DevelopmentTask[];
  /** Commit used to propose or save the assignment, before creating a checkout. */
  planBase?: string;
  /** Full Git tree of a pinned Maven target, including unselected files. */
  tree?: string;
  /** Verify existing files at the project's pinned commit without a patch. */
  baseline?: true;
  /** Files changed by an approved local formatter, with no Agent task. */
  formatted?: string[];
  suggestedRunner?: TestRunner;
  revision?: number; deliveredAt?: string; appliedAt?: string;
  target?: string; directory?: string; files?: string[]; tests: TestResult[]; resolutions?: FailureResolution[]; review?: Review;
  evidence?: Evidence[];
  comparisons?: MavenComparison[];
  publication?: Publication;
  // File states follow the patch files, then the inherited paths. Only
  // the patch files are part of this round's diff and task permissions.
  inheritedFiles?: string[];
  fileStates?: string[];
  impacts?: ImpactRef[];
  priorReviews?: { review: Review; tests: number; version: number }[];
};
export type AgentRun = { executor: Engine; durationMs: number; model?: string; usage?: {
  inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number; estimatedUsd?: number;
} };
export type Activity = {
  run?: AgentRun; version: number; revision?: number; round?: number; stage: Stage; at: string; title: string; detail: string; actor: string;
  step?: { kind: JobKind; durationMs: number; stopped?: true };
};
export type TicketLink = { id: string; number: number; title: string };
export type Flow = {
  base: string; revision: number; startRound: number; runner: TestRunner;
  focusComparison?: true;
  retry?: 'available' | 'used'; repair?: 'available' | 'used'; format?: 'available' | 'used';
};
export type JobKind = 'refine' | 'chooseStart' | 'baseline' | 'plan' | 'develop' | 'collect' | 'integrate' | 'format' | 'test' | 'compare' | 'review' | 'discuss' | 'refresh' | 'apply';
export type Ticket = Requirement & {
  previous?: TicketLink & { target: string; revision: number; checks?: PriorCheck[] }; followUps?: TicketLink[];
  fromDelivery?: boolean;
  suggestions?: TaskPlan[];
  revisions: Revision[]; originalTitle: string; changeReason?: string;
  id: string; projectId: string; number: number; title: string; brief: string; priority: Priority;
  stage: Stage; version: number; createdAt: string; updatedAt: string;
  revision: number; base: string; rounds: Round[]; events: Activity[];
  job?: { id: string; kind: JobKind; startedAt: string; taskIndexes?: number[]; flow?: Flow };
  /** Recovery context only. A new owner request is required after interruption. */
  pausedFlow?: Flow;
  error?: string; errorCode?: string; applied?: boolean; archived?: boolean;
};
export type DocumentMap = Record<string, string>;
export type TicketView = Ticket & { folder: string; documents: DocumentMap; documentError?: string; impacts?: RuleImpact[];
  liveTest?: TestFeedback };
export const attentionLabels = { blocked: '需要处理', decision: '需要确认', takeover: '等你接手', delivery: '可以交付' };
export type Attention = keyof typeof attentionLabels;
export type TicketSummary = Pick<Ticket, 'id' | 'projectId' | 'number' | 'title' | 'priority' | 'stage' | 'version' |
  'updatedAt' | 'job' | 'error' | 'archived'> & {
    next: string; workers: Worker[]; progress: string; last: string; planned?: boolean; criteriaCount: number; attention?: Attention;
    specEdition?: number;
  };
export type AgentStatus = { codex: boolean; pi: boolean; model?: string };
export type Board = { projects: Project[]; issues: TicketSummary[]; agents: AgentStatus };
export { ticketKey } from './studio-checks.js';
export const jobNames: Record<JobKind, string> = {
  chooseStart: '正在准备开发起点',
  baseline: '正在准备现有代码',
  compare: '正在用旧版验证新测试',
  format: '正在整理 Java 格式',
  refine: '正在梳理需求', plan: '正在拆分任务', develop: '正在开发', collect: '正在收集改动', integrate: '正在合并改动', test: '正在运行测试',
  review: '正在独立评审', discuss: '正在核对彼此意见', refresh: '正在新建验证目录', apply: '正在应用改动',
};
// A revised requirement can have several empty rounds before its first task.
export function canVerifyExisting(ticket: Ticket) {
  return ticket.stage === 'develop' && !ticket.previous && !ticket.base && ticket.rounds.length > 0 &&
    ticket.rounds.every(r => !r.tasks.length && !r.target && !r.parent);
}
export function nextStep(ticket: Ticket) {
  if (ticket.archived) return '已归档';
  if (ticket.job) return jobNames[ticket.job.kind];
  if (canContinueFlow(ticket)) return ticket.stage === 'test' && nextTestAction(ticket) === 'confirm' ? '核对补测' : '继续执行';
  if (ticket.error) return '需要处理';
  const round = ticket.rounds.at(-1);
  switch (ticket.stage) {
    case 'clarify': {
      const n = ticket.questions.filter(q => !q.answer).length;
      return n ? '回答 ' + n + ' 个问题' : ticket.criteria.length ? '确认需求' : '写清验收标准';
    }
    case 'develop':
      if (round?.tasks.some(t => t.status === 'manual')) return '接手开发';
      if (round?.tasks.some(t => t.status === 'error')) return '处理任务失败';
      if (round && developmentBatch(round.tasks).length) return '继续开发';
      if (round?.tasks.length && round.tasks.every(t => t.status === 'done')) return '合并改动';
      return ticket.suggestions?.length ? '核对开发分工' : round?.reason ? '处理返修' : '分配开发任务';
    case 'test': return { run: '运行测试', repair: '返修失败用例', confirm: '核对补测', resolve: '处理测试失败',
      regression: '补齐回归用例' }[nextTestAction(ticket)];
    case 'review': return comparisonState(ticket).pending ? '核对新旧版本' :
      round?.review?.state === 'disputed' ? '解决评审分歧' :
      round?.review?.state === 'discussing' ? '核对评审意见' : round?.review ? '收集评审意见' : '发起并行评审';
    case 'accept': {
      const gaps = coverage(ticket).filter(item => !item.proof).length;
      return gaps ? '核对 ' + gaps + ' 条验收标准' : '确认交付';
    }
    case 'done': return ticket.applied ? '已应用到本地' : '查看交付成果';
  }
}
export function findings(panel: Review) {
  return panel.opinions.flatMap((opinion, index) => opinion?.findings.map((text, i) => ({
    id: String.fromCharCode(65 + index) + (i + 1), text, role: opinion.role,
  })) ?? []);
}
export function agreedItems(review: Review) {
  if (review.state !== 'changes') return [];
  const ids = review.votes.at(-1)?.[0]?.fix ?? [];
  return findings(review).filter(f => ids.includes(f.id)).map(f => f.id + ' ' + f.text);
}
export function needsResponse(review: Review, index: number) {
  if (!review.panel[index]) return false;
  if (review.state === 'collecting') return !review.opinions[index];
  if (review.state === 'discussing') return !review.votes.at(-1)?.[index];
  return false;
}
/** Every participant receives completed ballots only, even after a retry or a manual takeover. */
export function sharedVotes(review: Review) {
  return review.state === 'discussing' ? review.votes.slice(0, -1) : review.votes;
}

export function canContinueFlow(ticket: Ticket) {
  return !!ticket.pausedFlow && !ticket.job && !['DIRTY', 'INVALID_WORKTREE', 'BASE_MOVED'].includes(ticket.errorCode ?? '');
}
export function attentionFor(ticket: Ticket): Attention | undefined {
  if (ticket.archived || ticket.job) return;
  const round = ticket.rounds.at(-1);
  if (ticket.error) return 'blocked';
  switch (ticket.stage) {
    case 'clarify': return ticket.questions.some(q => !q.answer) || ticket.criteria.length ? 'decision' : undefined;
    case 'develop':
      if (round?.tasks.some(t => t.status === 'error') || (round?.reason && !round.tasks.length)) return 'blocked';
      if (round?.tasks.some(t => t.status === 'manual')) return 'takeover';
      if (round && developmentBatch(round.tasks).length) return 'decision';
      break;
    case 'test': {
      const next = nextTestAction(ticket);
      return next === 'run' ? undefined : next === 'confirm' ? 'decision' : 'blocked';
    }
    case 'review': {
      if (comparisonState(ticket).pending) return 'blocked';
      const panel = round?.review;
      if (!panel) return;
      if (panel.state === 'disputed') return 'blocked';
      if (panel.panel.some((p, i) => p.worker === 'manual' && needsResponse(panel, i))) return 'takeover';
      if (panel.state === 'collecting' && panel.opinions.every(Boolean)) return 'decision';
      break;
    }
    case 'accept': return coverage(ticket).every(row => row.proof) ? 'delivery' : 'blocked';
  }
}
