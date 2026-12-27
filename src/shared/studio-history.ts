import { ticketKey } from './studio-checks.js';
import { currentSpecs, deliveryFiles, type SpecBook } from './studio-specs.js';
import type { TicketSummary } from './studio.js';

type Candidate = Pick<TicketSummary, 'projectId' | 'id' | 'number' | 'stage' | 'archived' | 'title'> & { job?: { id: string } };
export function canReuse(projectId: string, item: Candidate) {
  return item.projectId === projectId && !item.archived && !item.job && item.stage === 'done';
}

const generic = new Set('需求 新增 需要 增加 修复 问题 支持 功能 优化 继续 更新 实现 验证 测试 补充 调整 修改 规则 应该 可以 不能 一个 处理 正确 返回 项目 回归 用例 输入 输出 失败 结果 java test tests add fix the and for new'.split(' '));
const normalize = (s: string) => s.normalize('NFKC').toLowerCase();
function terms(query: string) {
  const words = new Set<string>();
  for (const word of query.match(/s-\d{3,}|[a-z][a-z0-9_]{2,}|\p{Script=Han}{2,}/gu) ?? []) {
    if (/^[a-z]/.test(word)) words.add(word);
    else for (let i = 0; i + 1 < word.length; i++) words.add(word.slice(i, i + 2));
  }
  return [...words].filter(word => !generic.has(word));
}

// Local, deterministic and read-only. A suggestion never becomes a selection.
export function suggestHistory(projectId: string, issues: Candidate[], book: SpecBook, title: string, brief: string) {
  const query = normalize(title + ' ' + brief.slice(0, 320));
  const tokens = terms(query);
  if (!tokens.length) return;
  const current = new Set(currentSpecs(book));
  const latest = new Map(book.history.map(spec => [spec.source.id, spec]));
  let best: { id: string; match: string; score: number; number: number } | undefined;
  for (const item of issues) {
    if (!canReuse(projectId, item)) continue;
    const spec = latest.get(item.id);
    if (spec && !current.has(spec)) continue;
    const key = ticketKey(item.number).toLowerCase();
    if (tokens.includes(key)) return { id: item.id, match: key.toUpperCase() };
    const name = normalize(item.title + ' ' + (spec?.topic ?? ''));
    const details = spec ? normalize([spec.goal, ...spec.checks.map(c => c.text)].join(' ')) : '';
    const files = spec ? deliveryFiles(spec).map(path => normalize(path.split('/').at(-1)!.split('.')[0])) : [];
    const latin = (s: string) => new Set(s.match(/[a-z][a-z0-9_]*/g));
    const heading = latin(name), body = latin(details);
    let score = 0, strongest = 0, match = '';
    for (const word of tokens) {
      const english = /^[a-z]/.test(word);
      const weight = files.includes(word) ? 8 : (english ? heading.has(word) : name.includes(word)) ? 4 :
        (english ? body.has(word) : details.includes(word)) ? 1 : 0;
      if (!weight) continue;
      score += weight;
      if (weight > strongest) {
        strongest = weight;
        match = word;
        if (!english) {
          const rest = query.slice(query.indexOf(word));
          const field = weight === 4 ? name : details;
          while (match.length < 8 && match.length < rest.length && field.includes(rest.slice(0, match.length + 1))) {
            match = rest.slice(0, match.length + 1);
          }
        }
      }
    }
    if (score && (!best || score > best.score || (score === best.score && item.number > best.number))) {
      best = { id: item.id, match, score, number: item.number };
    }
  }
  return best;
}
