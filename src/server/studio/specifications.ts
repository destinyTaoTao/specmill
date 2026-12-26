import { coverage } from '../../shared/studio-checks.js';
import { affectedSpecs, comparisonLabel, currentSpecs, precedingSpec, ruleChanges, specActions, type ProjectComparison,
  type PublishedSpec, type SpecBook } from '../../shared/studio-specs.js';
import { ticketKey, type Round, type Ticket } from '../../shared/studio.js';
import { field, object, requireThat, type Input } from './validation.js';

// Only the publication decision is new state. Content, evidence and code are
// always read from the immutable revision and round that were delivered.
export function publications(ticket: Ticket): PublishedSpec[] {
  return ticket.rounds.flatMap(round => {
    const publication = round.publication;
    if (!publication) return [];
    const frozen = ticket.revisions.find(r => r.revision === round.revision);
    requireThat(frozen && round.deliveredAt && round.target, 'MISSING_SOURCE', '项目规格缺少原始交付记录。');
    const checks = coverage(ticket, round).map(({ text, proof }) => {
      requireThat(proof, 'MISSING_SOURCE', '项目规格缺少原始测试记录。');
      return { text, via: proof.via, run: proof.run, regression: proof.regression };
    });
    return [{
      ...publication, source: { id: ticket.id, number: ticket.number, title: frozen.title },
      revision: frozen.revision, round: round.number, target: round.target, files: round.files ?? [], baseline: round.baseline,
      inheritedFiles: round.inheritedFiles, fileStates: round.fileStates, goal: frozen.goal, scope: frozen.scope,
      reason: frozen.reason, questions: frozen.questions, checks,
    }];
  });
}

export function publish(ticket: Ticket, round: Round, book: SpecBook, data: Input) {
  const request = object(data.spec);
  requireThat(ticket.stage === 'done' && !round.publication && round.target === data.target && round.deliveredAt &&
    round.revision === ticket.revision && coverage(ticket).every(c => c.proof),
  'NOT_PUBLISHABLE', '只能把当前已交付且逐项核对过的版本加入项目规格一次。');
  requireThat(request.edition === book.edition, 'STALE_SPECS', '项目规格已有更新，请刷新后重新核对差异。');
  const mode = request.mode;
  requireThat(mode === 'add' || mode === 'replace' || mode === 'extend', 'INVALID_INPUT', '请选择更新方式。', 400);
  const parent = precedingSpec(book, ticket);
  const basis = currentSpecs(book).find(s => s.key === request.basis);
  requireThat(mode === 'add' ? !parent && request.basis === undefined : basis, 'NOT_CURRENT_SPEC',
    '所选规则已变更，或当前需求有关联版本。请核对最新规则，选择替代或补充。');
  const topic = mode === 'add' ? field(request.topic ?? ticket.title, '规则主题', 160) : basis!.topic;
  requireThat(!/[\r\n]/.test(topic), 'INVALID_INPUT', '规则主题请写在一行。', 400);
  const key = ticketKey(ticket.number) + '-R' + round.number;
  round.publication = {
    key, mode, basis: basis?.key, root: mode === 'replace' ? basis!.root : key,
    topic, at: ticket.updatedAt, order: book.edition + 1,
  };
}

// A replacement explicitly confirms its own diff. Any other overlapping
// rules need a separate decision, including when publication is deferred.
export function confirmImpacts(round: Round, book: SpecBook, data: Input) {
  const impacts = round.baseline ? [] : affectedSpecs(book, round.files ?? []);
  const replaced = round.publication?.mode === 'replace' && round.publication.basis;
  const needed = impacts.filter(s => s.key !== replaced).map(s => s.key);
  const decision = data.impact === undefined ? undefined : object(data.impact);
  if (decision) requireThat(decision.edition === book.edition, 'STALE_SPECS', '项目规格已有更新，请重新核对关联规则。');
  const keys = decision?.keys ?? [];
  requireThat(Array.isArray(keys) && keys.length === needed.length && needed.every(key => keys.includes(key)),
    'IMPACT_REVIEW', '本次改动涉及现行规则，请先核对关联规则。');
  if (impacts.length) round.impacts = impacts.map(({ key, root, topic, files }) => ({ key, root, topic, files }));
}

const checkText = (spec: PublishedSpec) => spec.checks.map(c => c.text);
const sourceLabel = (spec: PublishedSpec) => ticketKey(spec.source.number) + ' · 需求第 ' + spec.revision + ' 版 · 第 ' + spec.round + ' 轮';
export function rulesIndex(book: SpecBook, comparison?: ProjectComparison) {
  const current = currentSpecs(book);
  if (!current.length) return '';
  return ['## 当前有效规则', '负责人确认的交付规则。只核对交付文件在指定提交的内容和模式，不含未提交的改动。',
    comparison?.commit ? '核对原项目提交 ' + comparison.commit : '', ...current.map(s =>
    '### [' + s.topic + '](requirements/' + s.root + '.md) · ' + sourceLabel(s) + '\n\n' +
    comparisonLabel(comparison?.differences[s.key]) + '\n\n' +
    checkText(s).map(text => '- ' + text).join('\n'))].filter(Boolean).join('\n\n');
}
export function ruleDocument(book: SpecBook, current: PublishedSpec, comparison?: ProjectComparison) {
  const versions = book.history.filter(s => s.root === current.root).reverse();
  const differences = comparison?.differences[current.key];
  const folder = '../' + ticketKey(current.source.number);
  const bullet = (values: string[]) => values.map(s => '- ' + s).join('\n');
  const decision = (s: PublishedSpec) => {
    const before = book.history.find(t => t.key === s.basis);
    const changes = ruleChanges(s.mode === 'replace' && before ? checkText(before) : [], checkText(s));
    return ['### ' + s.key + ' · ' + specActions[s.mode] + (s.basis ? ' ' + s.basis : ''),
      s.at + ' · [' + s.source.title + '](../' + ticketKey(s.source.number) + '/07-交付.md)', s.reason, '交付版本 ' + s.target,
      bullet(changes.removed.map(c => '移除　' + c)), bullet(changes.added.map(c => '新增　' + c)),
      bullet(changes.retained.map(c => '保留　' + c)),
    ].filter(Boolean).join('\n\n');
  };
  return ['# ' + current.topic, '## 当前有效规则', current.goal, current.scope, bullet(checkText(current)),
    current.questions.length && '## 已确认的决定',
    bullet(current.questions.map(q => q.prompt + '　' + q.answer)),
    '## 交付依据', '[' + sourceLabel(current) + '](' + folder + '/07-交付.md) · ' + current.at,
    '交付版本 ' + current.target, current.baseline ? '核验已有功能时选择的文件' : '交付时的改动文件', bullet(current.files),
    current.inheritedFiles?.length && '沿用上次交付的文件（不在本次补丁内）', bullet(current.inheritedFiles ?? []),
    comparison?.commit && '核对原项目提交 ' + comparison.commit + '（不含未提交的改动）',
    comparisonLabel(differences), differences && bullet(differences),
    '[测试记录](' + folder + '/04-测试.md) · [评审](' + folder + '/05-评审.md)',
    bullet(current.checks.map((c, i) => '标准 ' + (i + 1) + (c.regression ? ' · 回归通过' : '') + ' · 测试 ' + current.round + '/' + c.run)),
    '## 版本记录', ...versions.map(decision),
  ].filter(Boolean).join('\n\n') + '\n';
}
