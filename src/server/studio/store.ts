import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { attentionFor, nextStep, ticketKey, type AgentRun, type Project, type Review, type Ticket, type TicketSummary, type TicketView } from '../../shared/studio.js';
import { documents, projectNotes } from './documents.js';
import { currentSpecs, ticketImpacts, type ProjectComparison, type SpecBook } from '../../shared/studio-specs.js';
import { publications, ruleDocument } from './specifications.js';
import { directory, documentStamp, regular, writeDocument } from './paths.js';
import { field, requireThat, type Input } from './validation.js';

export function event(issue: Ticket, title: string, detail = '', actor = '我', run?: AgentRun) {
  issue.version++;
  issue.updatedAt = new Date().toISOString();
  issue.events.push({ version: issue.version, revision: issue.revision, round: issue.rounds.at(-1)?.number,
    stage: issue.stage, at: issue.updatedAt, title, detail, actor, run });
}
export function interrupt(issue: Ticket, reason: string, run?: AgentRun) {
  for (const task of issue.rounds.at(-1)?.tasks ?? []) {
    if (task.status === 'running') { task.status = 'error'; task.error = reason; }
  }
  const unfinishedFormat = issue.job?.kind === 'format' && !issue.rounds.at(-1)?.formatted;
  if (issue.job?.flow && !unfinishedFormat && ['develop', 'test', 'review'].includes(issue.stage)) issue.pausedFlow = issue.job.flow;
  delete issue.job;
  issue.error = reason;
  event(issue, '任务已停止', reason, '系统', run);
}
function summary(ticket: Ticket): TicketSummary {
  const { id, projectId, number, title, priority, stage, version, updatedAt, job, error, archived } = ticket;
  const round = stage === 'clarify' || archived ? undefined : ticket.rounds.at(-1);
  const tasks = round?.tasks ?? [];
  const planned = stage === 'develop' && !tasks.length && !!ticket.suggestions?.length;
  const members = round?.review?.panel ?? (planned ? ticket.suggestions! : tasks);
  return {
    id, projectId, number, title, priority, stage, version, updatedAt, job, error, archived, next: nextStep(ticket),
    workers: members.map(member => member.worker), planned, criteriaCount: ticket.criteria.length,
    progress: tasks.length ? tasks.filter(task => task.status === 'done').length + '/' + tasks.length : '',
    last: ticket.events.at(-1)?.title ?? '', attention: attentionFor(ticket),
    specEdition: ticket.rounds.reduce((n, r) => r.publication?.order ?? n, 0) || undefined,
  };
}
// A view is a fresh JSON copy. Keep the server's durable answers private until
// the whole group has submitted, including for CLI clients requesting JSON.
function withholdPartialReview(panel: Review) {
  if (!panel.opinions.every(Boolean)) {
    panel.opinions = panel.opinions.map(item => item && { ...item, summary: '', findings: [], withheld: true });
  }
  const votes = panel.votes.at(-1);
  if (votes && panel.state === 'discussing') {
    panel.votes[panel.votes.length - 1] = votes.map(item => item && { ...item, reasoning: '', fix: [], withheld: true });
  }
}
type Raw = { body: string };
const parse = <T>(row: unknown) => JSON.parse((row as Raw).body) as T;
const historyName = (version: number) => String(version).padStart(4, '0') + '.md';

export class StudioStore {
  readonly root: string;
  private db: Database.Database;
  private books = new Map<string, SpecBook>();
  private comparisons = new Map<string, ProjectComparison>();
  private renderedRules = new Map<string, { source: string; stamp: string }>();
  private cli: { command: string; args: string };
  constructor(readonly dataDir: string, port: number) {
    const windows = process.platform === 'win32';
    const quote = (s: string) => "'" + s.replaceAll("'", windows ? "''" : "'\\''") + "'";
    const entry = fileURLToPath(new URL('../../../dist-cli/cli/main.js', import.meta.url));
    this.cli = {
      command: existsSync(entry) ? (windows ? '& ' : '') + quote(process.execPath) + ' ' + quote(entry) : 'specmill-cli',
      args: ' --server http://127.0.0.1:' + port + ' --data-dir ' + quote(dataDir),
    };
    this.root = directory(dataDir, 'studio');
    const path = join(this.root, 'studio.sqlite');
    for (const suffix of ['', '-wal', '-shm', '-journal']) regular(path + suffix);
    this.db = new Database(path);
    try {
      requireThat((this.db.pragma('user_version', {simple: true}) as number) <= 1,
        'FUTURE_VERSION', '请使用更新版本的 SpecMill 打开此目录。');
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;' +
        'CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, body TEXT NOT NULL);' +
        'CREATE TABLE IF NOT EXISTS tickets(id TEXT PRIMARY KEY, number INTEGER UNIQUE, project TEXT REFERENCES projects(id), body TEXT NOT NULL, summary TEXT NOT NULL);' +
        'CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY, digest TEXT NOT NULL, resource TEXT NOT NULL);' +
        'CREATE TABLE IF NOT EXISTS snapshots(issue TEXT, version INTEGER, body TEXT NOT NULL, written INTEGER DEFAULT 0, PRIMARY KEY(issue,version));' +
        'PRAGMA user_version=1;');
      for (const item of this.list()) {
        if (item.job) {
          const ticket = this.read(item.id);
          interrupt(ticket, item.job.kind === 'apply' ?
            '写回时服务中断，改动可能已应用。请先核对原项目的未提交文件，再决定是否重试。' :
            '服务曾中断。已保留完成的工作，请检查目录和进度后继续。');
          this.save(ticket);
        }
        if (this.db.prepare('SELECT 1 FROM snapshots WHERE issue=? AND written=0').get(item.id)) this.view(item.id);
      }
    } catch (error) { this.db.close(); throw error; }
  }
  close() { this.db.close(); }

  change(route: string, input: Input, mutate: () => string) {
    const requestId = field(input.requestId, '操作标识', 128);
    const digest = createHash('sha256').update(JSON.stringify([route, input])).digest('hex');
    return this.db.transaction(() => {
      const previous = this.db.prepare('SELECT digest,resource FROM receipts WHERE id=?').get(requestId) as
        { digest: string; resource: string } | undefined;
      if (previous) {
        requireThat(previous.digest === digest, 'REQUEST_ID_CONFLICT', '此操作已用于其他内容。');
        return { id: previous.resource, replay: true };
      }
      const id = mutate();
      this.db.prepare('INSERT INTO receipts VALUES (?,?,?)').run(requestId, digest, id);
      return { id, replay: false };
    })();
  }

  projects() { return this.db.prepare('SELECT body FROM projects ORDER BY rowid').all().map(parse<Project>); }
  project(id: string) {
    const row = this.db.prepare('SELECT body FROM projects WHERE id=?').get(id);
    requireThat(row, 'NOT_FOUND', '没有找到项目。', 404);
    return parse<Project>(row);
  }
  saveProject(name: string, repo: string, existing?: Project, example = false) {
    const project = { id: randomUUID(), createdAt: new Date().toISOString(), ...existing, name, repo,
      version: (existing?.version ?? 0) + 1, example: existing?.example ?? example };
    this.db.prepare('INSERT INTO projects VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body')
      .run(project.id, JSON.stringify(project));
    return project.id;
  }
  nextNumber() { return (this.db.prepare('SELECT COALESCE(MAX(number),0)+1 AS n FROM tickets').get() as {n: number}).n; }
  list() { return this.db.prepare('SELECT summary AS body FROM tickets ORDER BY number DESC').all().map(parse<TicketSummary>); }
  read(id: string) {
    const row = this.db.prepare('SELECT body FROM tickets WHERE id=?').get(id);
    requireThat(row, 'NOT_FOUND', '没有找到需求。', 404);
    return parse<Ticket>(row);
  }
  previousDelivery(issue: Ticket) {
    const ref = issue.previous;
    if (!ref) return;
    const prior = this.read(ref.id);
    const delivered = prior.rounds.find(r => r.target === ref.target && r.revision === ref.revision && r.deliveredAt);
    if (delivered && prior.projectId === issue.projectId) return { prior, delivered };
  }
  save(issue: Ticket) {
    const impacts = ticketImpacts(issue, this.specs(issue.projectId));
    if (issue.rounds.some(r => r.publication)) this.books.delete(issue.projectId);
    this.db.transaction(() => {
      this.db.prepare('INSERT INTO tickets VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body, summary=excluded.summary')
        .run(issue.id, issue.number, issue.projectId, JSON.stringify(issue), JSON.stringify(summary(issue)));
      const md = documents(issue, this.project(issue.projectId), this.cli, impacts);
      this.db.prepare('INSERT INTO snapshots (issue,version,body) VALUES (?,?,?)').run(issue.id, issue.version, md['NEXT.md']);
    })();
    return issue.id;
  }
  snapshot(id: string, version: number) {
    const result = this.db.prepare('SELECT body FROM snapshots WHERE issue=? AND version=?').get(id, version) as Raw | undefined;
    requireThat(result, 'NOT_FOUND', '没有找到该版本的记录。', 404);
    return result.body;
  }
  specs(id: string): SpecBook {
    this.project(id);
    const cached = this.books.get(id);
    if (cached) return cached;
    const sources = this.db.prepare("SELECT body FROM tickets WHERE project=? AND json_extract(summary,'$.specEdition') IS NOT NULL")
      .all(id).map(parse<Ticket>);
    const history = sources.flatMap(publications).sort((a, b) => a.order - b.order);
    const book = { edition: history.length, history };
    this.books.set(id, book);
    return book;
  }
  projectHandoff(id: string, observed?: ProjectComparison, rebuild = false) {
    const project = this.project(id);
    const summaries = this.db.prepare('SELECT summary AS body FROM tickets WHERE project=? ORDER BY number DESC').all(id).map(parse<TicketSummary>);
    const book = this.specs(id);
    if (observed?.edition === book.edition) this.comparisons.set(id, observed);
    const last = this.comparisons.get(id);
    const comparison = last?.edition === book.edition ? last : undefined;
    const markdown = projectNotes(project, summaries, book, comparison);
    const folder = directory(this.dataDir, 'studio', 'documents', project.id);
    if (book.edition) {
      const rules = directory(folder, 'requirements');
      for (const spec of currentSpecs(book)) {
        const file = join(rules, spec.root + '.md');
        const source = spec.key + ':' + (comparison?.commit ?? '');
        const last = this.renderedRules.get(file);
        // Opening project documents and explicit rebuilds always verify
        // contents. A ticket poll can reuse a matching immutable edition.
        if (!observed && !rebuild && last?.source === source && documentStamp(file) === last.stamp) continue;
        this.renderedRules.delete(file);
        writeDocument(file, ruleDocument(book, spec, comparison));
        const stamp = documentStamp(file);
        if (stamp) this.renderedRules.set(file, { source, stamp });
      }
    }
    const path = join(folder, 'PROJECT.md');
    writeDocument(path, markdown);
    return { path, markdown, comparison };
  }
  view(id: string, rebuild = false): TicketView {
    const ticket = this.read(id);
    const project = this.project(ticket.projectId);
    const names = ['studio', 'documents', project.id, ticketKey(ticket.number)];
    const folder = join(this.dataDir, ...names);
    const impacts = ticketImpacts(ticket, this.specs(project.id));
    const md = documents(ticket, project, this.cli, impacts);
    for (const round of ticket.rounds) {
      if (round.review) withholdPartialReview(round.review);
      round.priorReviews?.forEach(old => withholdPartialReview(old.review));
    }
    const result = { ...ticket, folder, documents: md, impacts };
    try {
      const history = directory(this.dataDir, ...names, 'history');
      const pending = this.db.prepare('SELECT version, body FROM snapshots WHERE issue=?' + (rebuild ? '' : ' AND written=0'))
        .iterate(id) as Iterable<{ version: number; body: string }>;
      for (const row of pending) writeDocument(join(history, historyName(row.version)), row.body);
      for (const [file, body] of Object.entries(md)) writeDocument(join(folder, file), body);
      this.projectHandoff(project.id, undefined, rebuild);
      this.db.prepare('UPDATE snapshots SET written=1 WHERE issue=? AND written=0').run(id);
      return result;
    } catch {
      return { ...result, documentError: '记录已保存，Markdown 写入失败。请检查目录权限和磁盘空间后重新生成。' };
    }
  }
}
