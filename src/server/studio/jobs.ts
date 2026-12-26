import { randomUUID } from 'node:crypto';
import { coverage, failures, outcome, testsReady } from '../../shared/studio-checks.js';
import { checkTestSelection, recordTest } from './evidence.js';
import { findings, jobNames, needsResponse, sharedVotes, workerNames, type AgentRun, type Engine, type JobKind, type TaskPlan, type Ticket } from '../../shared/studio.js';
import { Agents, developPrompt, discussPrompt, planPrompt, refinePrompt, reviewPrompt, spec, type StudioOptions } from './agents.js';
import { applyEdits, plans, readSources } from './files.js';
import { catalog, Repository } from './git.js';
import { beginDiscussion, openReview, opinion, resolveReview, vote } from './review.js';
import { event, interrupt, StudioStore } from './store.js';
import { testCode, testConfig } from './testing.js';
import { atStage, checkVersion, engine, field, list, messageOf, requirement, requireThat, StudioError, worker, type Input } from './validation.js';

function selectedTask(issue: Ticket, input: Input) {
  const task = typeof input.index === 'number' ? issue.rounds.at(-1)?.tasks[input.index] : undefined;
  requireThat(task, 'INVALID_INPUT', '未找到分配的任务。', 400);
  return task;
}
function validateJob(issue: Ticket, kind: JobKind, data: Input, agents: Agents, source: string) {
  checkVersion(issue, data);
  requireThat(!issue.archived, 'ARCHIVED', '请先恢复需求。');
  requireThat(!issue.job, 'JOB_ACTIVE', '任务正在运行中。');
  const round = issue.rounds.at(-1);
  switch (kind) {
    case 'chooseStart':
      atStage(issue, 'develop');
      requireThat(issue.previous && round && !issue.base && !round.tasks.length,
        'START_LOCKED', '当前不能更换开发起点。');
      requireThat((data.from === 'delivery' && data.base === issue.previous.target) ||
        (data.from === 'project' && typeof data.base === 'string' && !!data.base),
      'WRONG_START', '请核对要继续的版本。');
      break;
    case 'refine':
      atStage(issue, 'clarify');
      agents.check(engine(data.worker));
      if (data.goal !== undefined) Object.assign(issue, requirement(data));
      if (data.title !== undefined) issue.title = field(data.title, '标题', 160);
      break;
    case 'plan':
      atStage(issue, 'develop');
      requireThat(round && source, 'NEED_REPO', '请先关联本机 Git 仓库。');
      requireThat(!round.tasks.length, 'PLAN_LOCKED', '本轮任务已分配。');
      requireThat(data.includePaths === true, 'PATH_CONSENT', '请确认分享项目文件名后再拆分任务。', 400);
      agents.check(engine(data.worker));
      break;
    case 'develop': {
      atStage(issue, 'develop');
      requireThat(round && source, 'NEED_REPO', '请先关联一个本机 Git 仓库。');
      if (!round.tasks.length) {
        round.tasks = plans(data.tasks).map(plan => ({ ...plan, status: 'waiting' }));
        delete issue.suggestions;
      } else {
        requireThat(!data.tasks, 'PLAN_LOCKED', '本轮任务已经分配，请重试失败项或变更需求。');
        if (data.index !== undefined) {
          const task = selectedTask(issue, data);
          requireThat(task.status === 'error' || task.status === 'manual', 'TASK_LOCKED', '此任务已完成。');
          if (data.worker !== undefined) task.worker = worker(data.worker);
          if (data.instructions !== undefined) task.instructions = field(data.instructions, '任务说明', 4000, false);
          task.status = 'waiting';
        }
      }
      let count = 0;
      for (const task of round.tasks) {
        if (task.status === 'waiting' || (task.status === 'error' && data.index === undefined)) {
          agents.check(task.worker);
          task.status = 'running'; delete task.error; count++;
        }
      }
      requireThat(count, 'NO_TASKS', '没有可以执行的任务。');
      break;
    }
    case 'collect': {
      atStage(issue, 'develop');
      const task = selectedTask(issue, data);
      requireThat(task.directory && ['error', 'manual'].includes(task.status), 'TASK_LOCKED', '没有待收集的工作目录。');
      task.status = 'running'; delete task.error;
      break;
    }
    case 'integrate':
      atStage(issue, 'develop');
      requireThat(round?.tasks.length && round.tasks.every(t => t.status === 'done' && t.commit),
        'NOT_COMPLETE', '请先完成所有开发任务。');
      break;
    case 'test':
      atStage(issue, 'test');
      testConfig(data);
      checkTestSelection(issue, data);
      break;
    case 'review': {
      atStage(issue, 'review');
      requireThat(round?.target && testsReady(issue), 'NEED_TEST', '请先通过当前版本的测试并处理失败记录。');
      if (!round.review) round.review = openReview(round.target, data.panel);
      else requireThat(round.review.state === 'collecting' && !data.panel,
        'REVIEW_STARTED', '本轮评审已经开始，请继续核对意见。');
      round.review.panel.forEach((r, i) => { if (needsResponse(round.review!, i)) agents.check(r.worker); });
      break;
    }
    case 'discuss': {
      atStage(issue, 'review');
      requireThat(round?.review, 'NEED_REVIEW', '请先选择评审人。');
      beginDiscussion(round.review, field(data.guidance, '讨论说明', 3000, false));
      break;
    }
    case 'refresh':
      atStage(issue, 'test', 'review', 'accept', 'done');
      requireThat(round?.target && round.target === data.target, 'NO_TARGET', '请刷新并确认要重新检出的代码版本。');
      break;
    case 'apply':
      atStage(issue, 'done');
      requireThat(!issue.applied && round?.target && round.target === data.target && data.confirmed === true,
        'NOT_CONFIRMED', '请确认要应用的交付版本。已应用的改动不能重复执行。');
      break;
  }
  delete issue.error;
  delete issue.errorCode;
  issue.job = { id: randomUUID(), kind, startedAt: new Date().toISOString() };
  event(issue, jobNames[kind]);
}
type Running = { id: string; abort: AbortController; done: Promise<void>; kind: JobKind };
export class Jobs {
  readonly agents: Agents;
  private running = new Map<string, Running>();
  constructor(private db: StudioStore, options: StudioOptions) { this.agents = new Agents(options); }
  async close() {
    for (const job of this.running.values()) if (job.kind !== 'apply') job.abort.abort();
    await Promise.allSettled([...this.running.values()].map(j => j.done));
  }
  prepare(issue: Ticket, input: Input) {
    if (typeof input.kind !== 'string' || !Object.hasOwn(jobNames, input.kind)) return false;
    const kind = input.kind as JobKind;
    const source = this.db.project(issue.projectId).repo;
    if (kind === 'apply') {
      requireThat(!this.db.list().some(other => other.job?.kind === 'apply' && this.db.project(other.projectId).repo === source),
        'APPLY_ACTIVE', '当前仓库正在应用其他改动，请稍后再试。');
    }
    validateJob(issue, kind, input, this.agents, source);
    return true;
  }
  cancel(id: string, jobId: unknown) {
    const active = this.running.get(id);
    requireThat(active && active.id === jobId && active.kind !== 'apply', 'JOB_FINISHED', '任务已结束或正在写入项目，无法中断。');
    active.abort.abort();
  }
  launch(id: string, input: Input) {
    const ticket = this.db.read(id);
    const job = ticket.job!;
    const abort = new AbortController();
    const work = new Work(this.db, this.agents, ticket, input, abort.signal);
    const done = work.start().catch(error => {
      const issue = this.db.read(id);
      if (issue.job?.id !== job.id) return;
      interrupt(issue, abort.signal.aborted ? '已停止。完成的工作已保留，可继续未完成的任务。' : messageOf(error));
      if (!abort.signal.aborted && error instanceof StudioError) issue.errorCode = error.code;
      this.db.save(issue);
      this.db.view(id);
    }).finally(() => { if (this.running.get(id)?.id === job.id) this.running.delete(id); });
    this.running.set(id, { id: job.id, abort, done, kind: job.kind });
    // Disk failures must not produce an unhandled rejection. The durable running
    // marker will be recovered after restart if the last transaction failed.
    void done.catch(() => console.error('SpecMill 任务记录写入失败，请检查磁盘后重启本机服务。'));
  }
}

class Work {
  private source: string;
  private repo!: Repository;
  constructor(private db: StudioStore, private agents: Agents, private initial: Ticket,
    private input: Input, private signal: AbortSignal) {
    this.source = db.project(initial.projectId).repo;
  }
  private read() {
    this.signal.throwIfAborted();
    const issue = this.db.read(this.initial.id);
    requireThat(issue.job?.id === this.initial.job!.id, 'OBSOLETE_JOB', '任务已经结束。');
    return issue;
  }
  private save(mutate: (issue: Ticket) => void, finish = false) {
    const issue = this.read();
    mutate(issue);
    if (finish) delete issue.job;
    this.db.save(issue);
    this.db.view(issue.id);
  }
  async start() {
    const kind = this.initial.job!.kind;
    if (kind === 'refine') return this.refine(engine(this.input.worker));
    this.repo = new Repository(this.db.dataDir, this.initial);
    const round = this.initial.rounds.at(-1)!;
    if (kind === 'chooseStart') {
      const fromDelivery = this.input.from === 'delivery';
      const base = await this.repo.prepare(this.source, { ...this.initial, fromDelivery }, this.signal, this.input.base);
      this.save(issue => {
        issue.fromDelivery = fromDelivery;
        issue.base = base;
        issue.rounds.at(-1)!.parent = base;
        event(issue, issue.fromDelivery ? '从上次交付继续' : '从原项目提交开始', base, 'Git');
      }, true);
      return;
    }
    if (kind === 'plan') return this.plan(engine(this.input.worker));
    if (kind === 'develop' || kind === 'collect') return this.develop(kind === 'collect');
    if (kind === 'integrate') {
      const result = await this.repo.integrate(this.initial, this.signal);
      this.save(issue => {
        Object.assign(issue.rounds.at(-1)!, result);
        issue.stage = 'test';
        event(issue, '合并完成，等待测试', result.target, 'Git');
      }, true);
    } else if (kind === 'refresh') {
      const directory = await this.repo.worktree(round.target!, 'verify' + round.number, this.signal);
      await this.repo.checkTarget({ ...round, directory });
      this.save(issue => {
        issue.rounds.at(-1)!.directory = directory;
        event(issue, '已从同一提交新建验证目录', '原目录保留在 ' + round.directory + '\n新目录 ' + directory, 'Git');
      }, true);
    } else if (kind === 'apply') {
      await this.repo.apply(this.initial, this.source);
      this.save(issue => {
        issue.applied = true;
        event(issue, '改动已应用到本机项目', '保留为未提交的修改。' + this.source, 'Git');
        issue.rounds.at(-1)!.appliedAt = issue.updatedAt;
      }, true);
    } else if (kind === 'test') {
      await this.repo.checkTarget(round);
      const result = await testCode(round.directory!, round.target!, this.input, this.signal);
      await this.repo.checkTarget(round);
      this.save(issue => {
        recordTest(issue, result, this.input);
        if (testsReady(issue)) issue.stage = 'review';
        event(issue, '测试' + outcome(result), result.command, result.source === 'manual' ? '手动录入' : '本机测试');
      }, true);
    } else await this.review();
  }
  private async refine(worker: Engine) {
    const ticket = this.initial;
    const files = this.source && this.input.includePaths === true ? (await catalog(this.source)).paths.slice(0, 400) : [];
    const data = await this.agents.run('refine', worker, this.db.root, refinePrompt, { spec: spec(ticket), files }, this.signal);
    const criteria = list(data.criteria, '验收标准', 12, 1).map(item => field(item, '验收标准', 1000));
    const questions = list(data.questions, '问题', 8).map(q => field(q, '问题', 1000));
    let suggestions: TaskPlan[] = [];
    let rejected = '';
    if (Array.isArray(data.tasks) && data.tasks.length) {
      try { suggestions = plans(data.tasks); }
      catch (error) {
        if (!(error instanceof StudioError)) throw error;
        rejected = '\n未采用附带的分工建议。' + error.message;
      }
    }
    this.save(issue => {
      issue.goal = field(data.goal, '目标'); issue.scope = field(data.scope, '范围', 6000, false);
      issue.criteria = [...new Set([...issue.criteria, ...criteria])].slice(0, 30);
      for (const prompt of questions) {
        if (issue.questions.length < 20 && !issue.questions.some(q => q.prompt === prompt)) issue.questions.push({ prompt, answer: '' });
      }
      issue.suggestions = suggestions;
      event(issue, '提出需求草案，等待你确认', issue.goal + rejected, workerNames[worker], data.evidence);
    }, true);
  }
  private async plan(worker: Engine) {
    const round = this.initial.rounds.at(-1)!;
    const { paths } = round.parent ? await this.repo.files(round.parent) : await catalog(this.source);
    const data = await this.agents.run('plan', worker, this.db.root, planPrompt, {
      spec: spec(this.initial), requiredFixes: round.reason, files: paths.slice(0, 600), available: this.agents.status(),
    }, this.signal);
    const tasks = plans(data.tasks);
    this.save(issue => {
      issue.suggestions = tasks;
      event(issue, '提出开发分工', tasks.map(t => t.title).join('、'), workerNames[worker], data.evidence);
    }, true);
  }
  private async parallel<T>(items: T[], run: (item: T, index: number) => Promise<void>) {
    const results = await Promise.allSettled(items.map(run));
    const error = results.find(r => r.status === 'rejected');
    if (error?.status === 'rejected') throw error.reason;
  }
  private async develop(collect: boolean) {
    const round = this.initial.rounds.at(-1)!;
    const base = await this.repo.prepare(this.source, this.initial, this.signal, this.input.base);
    if (!this.initial.base) {
      this.save(issue => {
        issue.base = base;
        issue.rounds.at(-1)!.parent = base;
        event(issue, '创建独立代码副本', base, 'Git');
      });
    }
    const parent = round.parent || base;
    await this.parallel(round.tasks, async (task, i) => {
      if (task.status !== 'running') return;
      const label = workerNames[task.worker];
      try {
        await this.repo.assertFiles(parent, task.files, task.context);
        const external = task.worker === 'manual';
        const dir = (collect || external) && task.directory ? task.directory :
          await this.repo.worktree(parent, 'r' + round.number + 't' + (i + 1), this.signal);
        await this.repo.verify(dir);
        if (!collect) {
          this.save(issue => {
            const row = issue.rounds.at(-1)!.tasks[i];
            row.directory = dir;
            if (external) row.status = 'manual';
            event(issue, task.title + (external ? ' 等待接手' : ' 开始开发'), dir, label);
          });
          if (task.worker === 'manual') return;
        }
        let summary = '已从独立工作目录收集改动';
        let run: AgentRun | undefined;
        if (!collect && task.worker !== 'manual') {
          const files = readSources(dir, task);
          const response = await this.agents.run('develop', task.worker, dir, developPrompt, {
            spec: spec(this.initial), title: task.title, instructions: task.instructions, requiredFixes: round.reason, files,
            parallelTasks: round.tasks.filter((_, index) => i !== index).map(t => ({ title: t.title, files: t.files })),
          }, this.signal);
          summary = field(response.summary, '开发说明', 3000);
          run = response.evidence;
          this.read();
          applyEdits(dir, files, response.edits);
        }
        this.read();
        const commit = await this.repo.collect(dir, parent, task.files, task.title);
        this.save(issue => {
          Object.assign(issue.rounds.at(-1)!.tasks[i], { status: 'done', summary, commit });
          event(issue, task.title + ' 已完成', summary, collect ? '手动收集' : label, run);
        });
      } catch (error) {
        this.save(issue => {
          Object.assign(issue.rounds.at(-1)!.tasks[i], { status: 'error', error: messageOf(error) });
          event(issue, task.title + ' 未完成', messageOf(error), label);
        });
        throw error;
      }
    });
    this.save(issue => {
      const pending = issue.rounds.at(-1)!.tasks.some(t => t.status === 'manual');
      event(issue, pending ? '独立目录已就绪，等待接手' : '开发任务均已完成', '', '系统');
    }, true);
  }

  private async review() {
    const round = this.initial.rounds.at(-1)!;
    const review = round.review!;
    await this.repo.checkTarget(round);
    const test = round.tests.at(-1)!;
    const diff = await this.repo.diff(this.initial, review.target);
    // Never upload arbitrary terminal output or a manually entered command.
    const data = { spec: spec(this.initial), target: review.target, diff, requiredFixes: round.reason,
      criteriaEvidence: coverage(this.initial).map(({ criterion, proof }) => ({
        criterion, via: proof?.via ?? 'unlinked', run: proof?.run,
      })),
      tests: round.tests.map(t => ({ source: t.source, passed: t.passed, target: t.target,
        command: t.source === 'runner' ? t.command : undefined,
        counts: t.report && { ...t.report, cases: undefined } })),
      failures: failures(this.initial).map(({ key, test, resolution }) => ({
        key, source: test.source, target: test.target, command: test.source === 'runner' ? test.command : undefined,
        disposition: resolution?.decision, retestedAtTarget: resolution?.retest ? resolution.target : undefined,
      })),
      test: { source: test.source, command: test.source === 'runner' ? test.command : undefined, passed: test.passed,
        target: test.target, at: test.at } };
    if (review.state === 'collecting') {
      await this.parallel(review.panel, async (member, i) => {
        if (member.worker === 'manual' || review.opinions[i]) return;
        const result = await this.agents.run('review', member.worker, round.directory!, reviewPrompt,
          { ...data, role: member.role }, this.signal);
        const report = opinion(member, result);
        this.save(issue => {
          issue.rounds.at(-1)!.review!.opinions[i] = report;
          event(issue, member.role + ' 完成独立评审', '', workerNames[member.worker], result.evidence);
        });
      });
      if (!this.read().rounds.at(-1)!.review!.opinions.every(Boolean)) {
        this.save(issue => event(issue, '等待手动提交独立评审', '', '评审组'), true);
        return;
      }
      this.save(issue => {
        beginDiscussion(issue.rounds.at(-1)!.review!, '');
        issue.job!.kind = 'discuss';
        event(issue, '已共享所有评审意见，开始相互核对', '', '评审组');
      });
    }
    const shared = this.read().rounds.at(-1)!.review!;
    // A barrier separates the two waves. No one sees a partial set of peer
    // opinions, or another participant's vote from the same discussion.
    const packet = { ...data, opinions: shared.opinions, findings: findings(shared), previousVotes: sharedVotes(shared),
      guidance: shared.guidance };
    await this.parallel(shared.panel, async (member, i) => {
      if (member.worker === 'manual' || shared.votes.at(-1)![i]) return;
      const response = await this.agents.run('discuss', member.worker, round.directory!, discussPrompt,
        { ...packet, role: member.role }, this.signal);
      const decision = vote(member, shared, response);
      this.save(issue => {
        issue.rounds.at(-1)!.review!.votes.at(-1)![i] = decision;
        event(issue, member.role + ' 完成意见核对', '', workerNames[member.worker], response.evidence);
      });
    });
    await this.repo.checkTarget(round);
    this.save(issue => {
      if (issue.rounds.at(-1)!.review!.votes.at(-1)!.every(Boolean)) resolveReview(issue);
      else event(issue, '等待手动核对评审意见', '', '评审组');
    }, true);
  }
}
