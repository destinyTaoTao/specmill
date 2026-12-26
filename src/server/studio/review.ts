import { findings, type Opinion, type Review, type Reviewer, type Ticket, type Vote } from '../../shared/studio.js';
import { newRound } from './rounds.js';
import { agreedItems } from './documents.js';
import { event } from './store.js';
import { field, list, object, requireThat, worker, type Input } from './validation.js';

export function openReview(target: string, value: unknown): Review {
  const roles = new Set<string>();
  const panel = list(value, '评审人', 4, 2).map(input => {
    const item = object(input);
    const role = field(item.role, '评审分工', 80);
    requireThat(!roles.has(role), 'DUPLICATE_ROLE', '每位评审人需要有明确且不同的分工。', 400);
    roles.add(role);
    return { role, worker: worker(item.worker) };
  });
  return { target, panel, opinions: panel.map(() => null), votes: [], state: 'collecting', guidance: [] };
}
export function opinion(member: Reviewer, data: Input): Opinion {
  const summary = field(data.summary, '评审意见', 3000);
  return { ...member, summary, findings: list(data.findings, '评审问题', 8).map(item => field(item, '问题', 1200)) };
}
export function beginDiscussion(review: Review, guidance: string) {
  requireThat(review.opinions.every(Boolean), 'INCOMPLETE_REVIEW', '请等待所有独立评审完成。');
  if (review.state === 'discussing') return;
  requireThat(review.state === 'collecting' || review.state === 'disputed', 'REVIEW_CLOSED', '已形成一致结论。');
  if (review.state === 'disputed') requireThat(guidance, 'NEED_GUIDANCE', '请补充争议点的依据再发起讨论。', 400);
  review.guidance.push(guidance);
  review.votes.push(review.panel.map(() => null));
  review.state = 'discussing';
}
export function vote(member: Reviewer, review: Review, data: Input): Vote {
  const ids = findings(review).map(f => f.id);
  const fix = list(data.fix, '修复清单', 32).map(id => field(id, '问题编号', 6));
  requireThat(new Set(fix).size === fix.length && fix.every(id => ids.includes(id)), 'INVALID_VOTE',
    '修复清单含重复或未知问题。请基于同一份意见清单重试。', 400);
  return { ...member, reasoning: field(data.reasoning, '核对依据', 4000), fix: fix.sort() };
}
export function resolveReview(issue: Ticket) {
  const review = issue.rounds.at(-1)!.review!;
  const votes = review.votes.at(-1);
  if (review.state !== 'discussing' || !votes || !votes.every(Boolean)) return;
  const first = votes[0]!.fix;
  if (!votes.every(member => member!.fix.join(',') === first.join(','))) {
    review.state = 'disputed';
    event(issue, '评审意见有分歧', '尚未就需要修改的问题达成一致。', '评审组');
  } else if (first.length) {
    review.state = 'changes';
    const reason = agreedItems(review).join('\n');
    newRound(issue, reason);
    event(issue, '评审一致要求返修', reason, '评审组');
  } else {
    review.state = 'approved';
    issue.stage = 'accept';
    event(issue, '评审一致通过', review.target, '评审组');
  }
}
export function manualReview(issue: Ticket, data: Input) {
  const review = issue.rounds.at(-1)?.review;
  const index = data.index;
  requireThat(issue.stage === 'review' && review && typeof index === 'number' && review.target === data.target &&
    review.panel[index]?.worker === 'manual', 'WRONG_REVIEW', '请核对评审人和代码版本。');
  const person = review.panel[index];
  if (data.kind === 'opinion') {
    requireThat(review.state === 'collecting' && !review.opinions[index], 'REVIEW_CLOSED', '这份评审意见已经提交。');
    review.opinions[index] = opinion(person, data);
    event(issue, person.role + ' 完成独立评审', review.opinions[index].summary, '手动录入');
  } else {
    const votes = review.votes.at(-1);
    requireThat(review.state === 'discussing' && votes && !votes[index], 'REVIEW_CLOSED', '当前不能提交这份结论。');
    votes[index] = vote(person, review, data);
    if (!votes.every(Boolean)) event(issue, person.role + ' 完成核对', votes[index].reasoning, '手动录入');
    resolveReview(issue);
  }
}
