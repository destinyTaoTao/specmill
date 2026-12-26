import type { Evidence, Question, Ticket, TicketLink } from './studio.js';

export const specActions = { add: '新增规则', replace: '替代原规则', extend: '补充原规则' };
export type SpecAction = keyof typeof specActions;
export type Publication = {
  key: string; root: string; order: number; topic: string; mode: SpecAction; basis?: string; at: string;
};
export type PublishedSpec = Publication & {
  source: TicketLink; revision: number; round: number; target: string; files: string[]; fileStates?: string[];
  goal: string; scope: string; reason: string; questions: Question[];
  checks: { text: string; via: Evidence['via']; run: number }[];
};
export type SpecBook = { edition: number; history: PublishedSpec[] };
export type ProjectComparison = { edition: number; commit?: string; differences: Record<string, string[]> };
export function comparisonLabel(files?: string[]) {
  if (!files) return '原项目提交未核对';
  return files.length ? files.length + ' 个文件有差异' : '交付文件一致';
}
export function currentSpecs(book: SpecBook) {
  const retired = new Set(book.history.filter(s => s.mode === 'replace').map(s => s.basis));
  return book.history.filter(s => !retired.has(s.key)).reverse();
}
export function precedingSpec(book: SpecBook, ticket: Ticket) {
  const own = [...book.history].reverse().find(s => s.source.id === ticket.id && s.round < ticket.rounds.length);
  if (own) return own;
  const prior = ticket.previous;
  return prior && book.history.find(s => s.source.id === prior.id && s.revision === prior.revision && s.target === prior.target);
}
export function ruleChanges(before: string[], after: string[]) {
  return {
    removed: before.filter(text => !after.includes(text)), added: after.filter(text => !before.includes(text)),
    retained: after.filter(text => before.includes(text)),
  };
}
