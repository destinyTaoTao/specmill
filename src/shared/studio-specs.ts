import type { Evidence, Question, Ticket, TicketLink } from './studio.js';

export const specActions = { add: '新增规则', replace: '替代原规则', extend: '补充原规则' };
export type SpecAction = keyof typeof specActions;
export type Publication = {
  key: string; root: string; order: number; topic: string; mode: SpecAction; basis?: string; at: string;
};
export type PublishedSpec = Publication & {
  baseline?: true;
  source: TicketLink; revision: number; round: number; target: string; files: string[];
  inheritedFiles?: string[]; fileStates?: string[];
  goal: string; scope: string; reason: string; questions: Question[];
  checks: ({ text: string } & Pick<Evidence, 'via' | 'run' | 'regression'>)[];
};
export type SpecBook = { edition: number; history: PublishedSpec[] };
export type ImpactRef = Pick<PublishedSpec, 'key' | 'root' | 'topic' | 'files'>;
export type RuleImpact = ImpactRef & Pick<PublishedSpec, 'round' | 'checks'>;
export type ProjectComparison = { edition: number; commit?: string; differences: Record<string, string[]> };
export function deliveryFiles(entry: { files?: string[]; inheritedFiles?: string[] }) {
  return [...entry.files ?? [], ...entry.inheritedFiles ?? []];
}
export function comparisonLabel(files?: string[]) {
  if (!files) return '原项目提交未核对';
  return files.length ? files.length + ' 个文件有差异' : '交付文件一致';
}
export function currentSpecs(book: SpecBook) {
  const retired = new Set(book.history.filter(s => s.mode === 'replace').map(s => s.basis));
  return book.history.filter(s => !retired.has(s.key)).reverse();
}

// A replacement can retain rules whose implementation was not edited in
// that particular delivery. Keep their paths for regression hints only.
export function ruleFiles(book: SpecBook) {
  const byRoot = new Map<string, Set<string>>();
  for (const spec of book.history) {
    const files = byRoot.get(spec.root) ?? new Set<string>();
    for (const file of deliveryFiles(spec)) files.add(file);
    byRoot.set(spec.root, files);
  }
  return byRoot;
}

export function affectedSpecs(book: SpecBook, changed: string[]): RuleImpact[] {
  if (!changed.length || !book.edition) return [];
  const normalize = (file: string) => file.replaceAll('\\', '/').normalize('NFC').toLowerCase();
  const paths = [...new Set(changed.filter(Boolean))].map(file => ({ file, path: normalize(file) }));
  const byRoot = ruleFiles(book);
  return currentSpecs(book).flatMap(({ key, root, topic, checks, round }) => {
    const known = Array.from(byRoot.get(root)!, normalize);
    const files = paths.filter(({ path }) => known.some(name =>
      path === name || path.startsWith(name + '/') || name.startsWith(path + '/'))).map(p => p.file);
    return files.length ? [{ key, root, topic, files, checks, round }] : [];
  });
}

export function ticketImpacts(ticket: Ticket, book: SpecBook) {
  const round = ticket.rounds.at(-1);
  if (!round || round.baseline || ticket.archived || ticket.stage === 'clarify' || ticket.stage === 'done') return [];
  const plans = round.tasks.length ? round.tasks : ticket.suggestions;
  return affectedSpecs(book, round.files ?? plans?.flatMap(task => task.files) ?? []);
}

export function regressionNotes(impacts?: RuleImpact[]) {
  if (!impacts?.length) return '';
  return ['可能影响的现行规则（按文件匹配，请核对是否需要回归）', ...impacts.map(s =>
    s.key + ' · ' + s.topic + ' · ' + s.files.join('、') + '\n' +
    s.checks.map(c => '- ' + c.text + '（原测试 ' + s.round + '/' + c.run + '）').join('\n'))].join('\n\n');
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
