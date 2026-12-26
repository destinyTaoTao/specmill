import type { Round, Ticket } from '../../shared/studio.js';

export function newRound(issue: Ticket, reason: string) {
  const last = issue.rounds.at(-1);
  const round: Round = { number: issue.rounds.length + 1, revision: issue.revision, tasks: [], tests: [], reason,
    parent: last?.target || last?.parent || issue.base };
  issue.rounds.push(round);
  issue.stage = 'develop';
  return round;
}
export function confirmRequirement(issue: Ticket) {
  const { revision, title, goal, scope, criteria, questions, changeReason = '' } = issue;
  issue.revisions.push({ revision, title, goal, scope, criteria, questions, reason: changeReason, at: new Date().toISOString() });
  newRound(issue, changeReason);
  delete issue.changeReason;
}
