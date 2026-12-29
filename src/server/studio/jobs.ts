import { randomUUID } from 'node:crypto';
import { coverage, outcome, testsReady } from '../../shared/studio-checks.js';
import { comparisonState } from '../../shared/studio-comparison.js';
import { batchSummary, developmentBatch, inputsReady, taskInputs } from '../../shared/studio-inputs.js';
import { reviewEvidence } from '../../shared/studio-handoff.js';
import { checkTestSelection, javaMarkers, recordTest } from './evidence.js';
import { comparisonScope, finishComparison, startComparison } from './comparison.js';
import { canVerifyExisting, criteriaLimit, findings, jobNames, needsResponse, sharedVotes, workerNames,
  type AgentRun, type Engine, type JobKind, type Round, type TaskPlan, type TestFeedback, type Ticket } from '../../shared/studio.js';
import { Agents, developPrompt, discussPrompt, planPrompt, refinePrompt, reviewPrompt, spec, type StudioOptions } from './agents.js';
import { applyEdits, paths, planningFiles, plans, readSources } from './files.js';
import { catalog, Repository } from './git.js';
import { beginDiscussion, openReview, opinion, resolveReview, vote } from './review.js';
import { event, interrupt, StudioStore } from './store.js';
import { compareClasses, formatJava, testCode, testConfig } from './testing.js';
import { approveFlow, flowSummary, formatFiles, nextFlowStep } from './flow.js';
import { newRound } from './rounds.js';
import { atStage, checkVersion, engine, field, list, messageOf, requirement, requireThat, StudioError, worker, type Input } from './validation.js';

function selectedTask(issue: Ticket, input: Input) {
  const index = input.index;
  requireThat(typeof index === 'number', 'INVALID_INPUT', '请选择任务。', 400);
  const task = issue.rounds.at(-1)?.tasks[index];
  requireThat(task, 'INVALID_INPUT', '未找到分配的任务。', 400);
  return { task, index };
}
type Operation = Pick<NonNullable<Ticket['job']>, 'id' | 'flow'>;
function validateJob(issue: Ticket, kind: JobKind, data: Input, agents: Agents, source: string, operation?: Operation) {
  checkVersion(issue, data);
  requireThat(!issue.archived, 'ARCHIVED', '请先恢复需求。');
  requireThat(!issue.job, 'JOB_ACTIVE', '任务正在运行中。');
  const round = issue.rounds.at(-1);
  let taskIndexes: number[] | undefined;
  switch (kind) {
    case 'baseline': {
      atStage(issue, 'develop');
      requireThat(source && canVerifyExisting(issue),
        'BASELINE_LOCKED', '只能在新需求首次开发前核验已关联仓库中的功能。');
      field(data.base, '项目提交', 64);
      const files = paths(data.files, 1);
      requireThat(new Set(files).size === files.length, 'DUPLICATE_FILE', '请移除重复的文件。', 400);
      break;
    }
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
      requireThat(issue.criteria.length < criteriaLimit, 'CRITERIA_FULL',
        '已达 ' + criteriaLimit + ' 条验收标准，请先整理或拆分需求。', 400);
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
      requireThat(data.resume === undefined || (data.resume === true && data.index === undefined),
        'INVALID_INPUT', '请选择继续开发或只执行一项任务。', 400);
      if (!round.tasks.length) {
        requireThat(data.index === undefined && !data.resume, 'NO_TASKS', '请先确认开发分工。');
        round.tasks = plans(data.tasks, issue.criteria.length).map(plan => ({ ...plan, status: 'waiting' }));
        delete issue.suggestions;
      } else {
        requireThat(!data.tasks, 'PLAN_LOCKED', '本轮任务已经分配，请重试失败项或变更需求。');
        if (data.index !== undefined) {
          const { task, index } = selectedTask(issue, data);
          requireThat((task.status === 'error' || task.status === 'manual' || task.status === 'waiting') &&
            inputsReady(round.tasks, task), 'TASK_LOCKED', '此任务已完成或仍在等待参考文件。');
          if (data.worker !== undefined) task.worker = worker(data.worker);
          if (data.instructions !== undefined) task.instructions = field(data.instructions, '任务说明', 4000, false);
          agents.check(task.worker);
          task.status = 'running';
          taskIndexes = [index];
          delete task.error;
          break;
        }
        if (data.resume !== true) {
          requireThat(!round.tasks.some(t => t.inputs?.length), 'NEED_RESUME', '请明确选择继续本轮任务或重试一项。');
          for (const task of round.tasks) if (task.status === 'error') task.status = 'waiting';
        }
      }
      taskIndexes = developmentBatch(round.tasks);
      requireThat(taskIndexes.length, 'NO_TASKS', '没有就绪的任务，请先完成或收集前面的改动。');
      for (const index of taskIndexes) {
        const task = round.tasks[index];
        agents.check(task.worker);
        if (inputsReady(round.tasks, task)) {
          task.status = 'running';
          delete task.error;
        }
      }
      break;
    }
    case 'collect': {
      atStage(issue, 'develop');
      const { task, index } = selectedTask(issue, data);
      requireThat(task.directory && ['error', 'manual'].includes(task.status), 'TASK_LOCKED', '没有待收集的工作目录。');
      taskIndexes = [index];
      task.status = 'running'; delete task.error;
      break;
    }
    case 'integrate':
      atStage(issue, 'develop');
      requireThat(round?.tasks.length && round.tasks.every(t => t.status === 'done' && t.commit),
        'NOT_COMPLETE', '请先完成所有开发任务。');
      break;
    case 'format': {
      atStage(issue, 'test');
      const flow = operation?.flow;
      requireThat(flow?.format === 'available' && flow.runner === 'maven' && round && formatFiles(round),
        'FORMAT_NOT_ALLOWED', '只能在授权的连续执行中整理本轮格式。');
      flow.format = 'used';
      break;
    }
    case 'test':
      atStage(issue, 'test');
      testConfig(data);
      checkTestSelection(issue, data);
      break;
    case 'compare':
      atStage(issue, 'review');
      requireThat(testsReady(issue), 'NEED_TEST', '请先通过当前版本的测试。');
      startComparison(issue, data);
      break;
    case 'review': {
      atStage(issue, 'review');
      requireThat(!comparisonState(issue).pending, 'NEED_COMPARISON', '请先核对新旧版本的测试结果。');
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
      requireThat(!round?.baseline, 'NO_CHANGES', '核验已有功能没有代码改动，无需应用。');
      requireThat(!issue.applied && round?.target && round.target === data.target && data.confirmed === true,
        'NOT_CONFIRMED', '请确认要应用的交付版本。已应用的改动不能重复执行。');
      break;
  }
  delete issue.error;
  delete issue.errorCode;
  delete issue.pausedFlow;
  issue.job = { id: operation?.id ?? randomUUID(), kind, startedAt: new Date().toISOString(), taskIndexes, flow: operation?.flow };
  const batch = taskIndexes && kind === 'develop' ? batchSummary(round!.tasks, taskIndexes) : '';
  const title = data.kind === 'startFlow' ? '开始连续执行' : data.kind === 'confirmFlow' ? '确认补测并继续' :
    data.kind === 'resumeFlow' ? '继续执行' : undefined;
  const start = title && operation?.flow;
  event(issue, title ?? (operation && kind === 'develop' ? '自动返修实现' : jobNames[kind]),
    start ? flowSummary(start) + '\n' + (batch || jobNames[kind]) : batch,
    operation && !start ? '系统' : '我');
}
type Running = { id: string; abort: AbortController; done: Promise<void>; kind: JobKind; feedback: () => TestFeedback | undefined };
export class Jobs {
  readonly agents: Agents;
  private running = new Map<string, Running>();
  constructor(private db: StudioStore, private options: StudioOptions) { this.agents = new Agents(options); }
  liveTest(issue: Ticket) {
    const active = this.running.get(issue.id);
    if (active && !active.abort.signal.aborted && issue.job?.kind === 'test' && active.id === issue.job.id) return active.feedback();
  }
  async close() {
    for (const job of this.running.values()) if (job.kind !== 'apply') job.abort.abort();
    await Promise.allSettled([...this.running.values()].map(j => j.done));
  }
  prepare(issue: Ticket, input: Input) {
    const source = this.db.project(issue.projectId).repo;
    if (input.kind === 'startFlow' || input.kind === 'resumeFlow' || input.kind === 'confirmFlow') {
      checkVersion(issue, input);
      const flow = approveFlow(issue, input);
      this.agents.check('codex');
      this.agents.check('pi');
      const step = input.kind !== 'startFlow' ? nextFlowStep(issue, flow)
        : { kind: 'develop' as const, data: { base: flow.base, tasks: input.tasks } };
      if (typeof step === 'string') throw new StudioError('FLOW_PAUSED', step);
      const data = { ...step.data, kind: input.kind, expectedVersion: issue.version };
      validateJob(issue, step.kind, data, this.agents, source, { id: randomUUID(), flow });
      requireThat(issue.rounds.at(-1)!.tasks.every(t => t.worker !== 'manual'),
        'MANUAL_TASK', '有手动分工，请分步执行。', 400);
      return data;
    }
    if (typeof input.kind !== 'string' || !Object.hasOwn(jobNames, input.kind)) return;
    const kind = input.kind as JobKind;
    if (kind === 'apply') {
      requireThat(!this.db.list().some(other => other.job?.kind === 'apply' && this.db.project(other.projectId).repo === source),
        'APPLY_ACTIVE', '当前仓库正在应用其他改动，请稍后再试。');
    }
    validateJob(issue, kind, input, this.agents, source);
    return input;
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
    const step = (issue: Ticket, data: Input) => new Work(this.db, this.agents, issue, data, abort.signal, this.options.beforeMaven);
    let work = step(ticket, input);
    const execute = async () => {
      for (;;) {
        await work.start();
        if (!job.flow) return;
        abort.signal.throwIfAborted();
        // Keep the same operation and cancellation handle across steps. A
        // step commits its results before we consult the latest saved state.
        const issue = this.db.read(id);
        requireThat(issue.job?.id === job.id && issue.job.flow, 'OBSOLETE_JOB', '连续执行已结束。');
        const flow = issue.job.flow;
        const next = nextFlowStep(issue, flow);
        delete issue.job;
        if (typeof next === 'string') {
          event(issue, issue.stage === 'accept' ? '连续执行完成' : '连续执行暂停', next, '系统');
        } else {
          const data = { ...next.data, expectedVersion: issue.version };
          validateJob(issue, next.kind, data, this.agents, this.db.project(issue.projectId).repo, { id: job.id, flow });
          work = step(issue, data);
        }
        this.db.save(issue);
        this.db.view(id);
        if (!issue.job) return;
      }
    };
    const done = execute().catch(error => {
      const issue = this.db.read(id);
      if (issue.job?.id !== job.id) return;
      interrupt(issue, abort.signal.aborted ? '已停止。完成的工作已保留，可继续未完成的任务。' : messageOf(error), work.draftReceipt);
      work.measure(issue, true);
      if (!abort.signal.aborted && error instanceof StudioError) issue.errorCode = error.code;
      this.db.save(issue);
      this.db.view(id);
    }).finally(() => { if (this.running.get(id)?.id === job.id) this.running.delete(id); });
    this.running.set(id, { id: job.id, abort, done, kind: job.kind, feedback: () => work.feedback });
    // Disk failures must not produce an unhandled rejection. The durable running
    // marker will be recovered after restart if the last transaction failed.
    void done.catch(() => console.error('SpecMill 任务记录写入失败，请检查磁盘后重启本机服务。'));
  }
}

class Work {
  private readonly started = performance.now();
  private measured = false;
  // In-memory only. A flow retains the job ID but replaces Work at every step.
  feedback?: TestFeedback;
  // Even a rejected draft or plan can incur costs. Only trust the CLI receipt.
  draftReceipt?: AgentRun;
  private source: string;
  private repo!: Repository;
  constructor(private db: StudioStore, private agents: Agents, private initial: Ticket,
    private input: Input, private signal: AbortSignal, private beforeMaven: StudioOptions['beforeMaven']) {
    this.source = db.project(initial.projectId).repo;
  }
  private read() {
    this.signal.throwIfAborted();
    const issue = this.db.read(this.initial.id);
    requireThat(issue.job?.id === this.initial.job!.id, 'OBSOLETE_JOB', '任务已经结束。');
    return issue;
  }
  measure(issue: Ticket, stopped = false) {
    if (this.measured) return;
    issue.events.at(-1)!.step = { kind: this.initial.job!.kind, durationMs: Math.round(performance.now() - this.started),
      ...(stopped && { stopped: true }) };
  }
  private save(mutate: (issue: Ticket) => void, finish = false) {
    const issue = this.read();
    mutate(issue);
    if (finish) this.measure(issue);
    if (finish && !issue.job!.flow) delete issue.job;
    this.db.save(issue);
    if (finish) this.measured = true;
    this.db.view(issue.id);
  }
  async start() {
    const kind = this.initial.job!.kind;
    if (kind === 'refine') return this.refine(engine(this.input.worker));
    this.repo = new Repository(this.db.dataDir, this.initial);
    const round = this.initial.rounds.at(-1)!;
    if (kind === 'baseline') {
      const files = paths(this.input.files, 1);
      const base = await this.repo.prepare(this.source, this.initial, this.signal, this.input.base, files);
      const result = await this.repo.baseline(base, files, this.signal);
      this.save(issue => {
        issue.base = base;
        Object.assign(issue.rounds.at(-1)!, result, { parent: base, baseline: true });
        delete issue.suggestions;
        issue.stage = 'test';
        event(issue, '核验已有功能，等待测试', [base, ...result.files].join('\n'), 'Git');
      }, true);
      return;
    }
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
      const retain = this.initial.previous && this.initial.fromDelivery !== false;
      const prior = retain ? this.db.previousDelivery(this.initial)?.delivered : undefined;
      requireThat(!retain || prior?.files?.length, 'MISSING_SOURCE', '无法核对上次交付的文件，请检查原交付记录。');
      const result = await this.repo.integrate(this.initial, this.signal, prior);
      this.save(issue => {
        Object.assign(issue.rounds.at(-1)!, result);
        issue.stage = 'test';
        event(issue, '合并完成，等待测试', result.target, 'Git');
      }, true);
    } else if (kind === 'format') {
      const files = formatFiles(round)!;
      await this.repo.checkTarget(round);
      const dir = await this.repo.worktree(round.target!, 'format', this.signal);
      await this.repo.checkTarget({ directory: dir, target: round.target });
      await this.beforeMaven?.(dir, 'format');
      await formatJava(dir, this.signal);
      const result = await this.repo.collectFormatting(this.initial, dir, files, this.signal);
      this.save(issue => {
        Object.assign(newRound(issue, '修复 Spring Java Format 检查失败'), result);
        issue.stage = 'test';
        event(issue, '已核对 Java 格式，等待复测', [result.target, ...result.formatted].join('\n'), 'Maven');
      }, true);
    } else if (kind === 'refresh') {
      await this.freshCheckout(round);
    } else if (kind === 'apply') {
      await this.repo.apply(this.initial, this.source);
      this.save(issue => {
        issue.applied = true;
        event(issue, '改动已应用到本机项目', '保留为未提交的修改。' + this.source, 'Git');
        issue.rounds.at(-1)!.appliedAt = issue.updatedAt;
      }, true);
    } else if (kind === 'test') {
      await this.repo.checkTarget(round);
      const fresh = (this.input.runner === 'maven' && await this.repo.hasMavenOutput(round.directory!, this.signal)) ||
        this.input.kind === 'resumeFlow';
      const checkout = fresh ? await this.freshCheckout(round) : round;
      if (this.input.runner === 'maven') await this.beforeMaven?.(checkout.directory!, 'test');
      const result = await testCode(checkout.directory!, checkout.target!, this.input, this.signal, {
        files: round.baseline ? [] : round.files ?? [], update: value => { this.feedback = value; },
      });
      await this.repo.checkTarget(checkout);
      if (this.input.runner === 'maven' && !round.baseline && (result.passed || result.report?.failed)) {
        const prefixes = javaMarkers(this.initial);
        const names = result.report?.cases?.map(c => c.name).filter(name => prefixes.some(p => name.startsWith(p))) ?? [];
        const existing = await this.repo.existingMethods(this.initial.base, [...new Set(names)], this.signal);
        if (existing.length) result.preexisting = existing;
      }
      this.save(issue => {
        recordTest(issue, result, this.input);
        if (testsReady(issue)) issue.stage = 'review';
        event(issue, '测试' + outcome(result), result.command, result.source === 'manual' ? '手动录入' : '本机测试');
      }, true);
    } else if (kind === 'compare') {
      await this.repo.checkTarget(round);
      const checkout = await this.repo.comparisonCheckout(this.initial.base, round.target!, this.signal);
      if (this.beforeMaven) {
        await this.repo.checkTarget(checkout);
        await this.beforeMaven(checkout.directory, 'compare');
      }
      const prior = this.initial.job!.flow?.focusComparison ? this.db.previousDelivery(this.initial)?.delivered : undefined;
      const scope = comparisonScope(this.initial, prior, checkout.baseTree);
      const result = scope ? await compareClasses(checkout.directory, checkout.target, scope.suites, this.signal) :
        await testCode(checkout.directory, checkout.target, { runner: 'maven', trusted: true }, this.signal);
      await this.repo.checkTarget(checkout);
      await this.repo.checkTarget(round);
      this.save(issue => {
        const attempt = issue.rounds.at(-1)!.comparisons!.at(-1)!;
        finishComparison(attempt, result, scope);
        event(issue, '已用旧版验证新测试', attempt.base + ' → ' + attempt.target, '本机测试');
      }, true);
    } else await this.review();
  }
  private async freshCheckout(round: Round) {
    const manual = this.initial.job!.kind === 'refresh';
    const directory = await this.repo.worktree(round.target!, 'verify' + round.number, this.signal);
    const checkout = { ...round, directory };
    await this.repo.checkTarget(checkout);
    this.save(issue => {
      issue.rounds.at(-1)!.directory = directory;
      const title = manual ? '已从同一提交新建验证目录' : this.input.kind === 'resumeFlow' ?
        '测试中断，从同一提交新建验证目录' : '检测到 Maven 构建产物，已从同一提交新建验证目录';
      event(issue, title, '原目录保留在 ' + round.directory + '\n新目录 ' + directory, 'Git');
    }, manual);
    return checkout;
  }
  private async refine(worker: Engine) {
    const ticket = this.initial;
    const files = this.source && this.input.includePaths === true ? (await catalog(this.source)).paths.slice(0, 400) : [];
    const data = await this.agents.run('refine', worker, this.db.root, refinePrompt,
      { spec: spec(ticket), files, remainingCriteria: criteriaLimit - ticket.criteria.length },
      this.signal, receipt => { this.draftReceipt = receipt; });
    const criteria = list(data.criteria, '验收标准', 12, 1).map(item => field(item, '验收标准', 1000));
    const combined = [...ticket.criteria, ...new Set(criteria.filter(item => !ticket.criteria.includes(item)))];
    requireThat(combined.length <= criteriaLimit, 'CRITERIA_FULL',
      '合计超过 ' + criteriaLimit + ' 条验收标准，已保留原稿。请合并相近标准或拆分需求。');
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
      issue.criteria = combined;
      for (const prompt of questions) {
        if (issue.questions.length < 20 && !issue.questions.some(q => q.prompt === prompt)) issue.questions.push({ prompt, answer: '' });
      }
      issue.suggestions = suggestions;
      event(issue, '提出需求草案，等待你确认', issue.goal + rejected, workerNames[worker], data.evidence);
    }, true);
  }
  private async plan(worker: Engine) {
    const round = this.initial.rounds.at(-1)!;
    const { paths, base, limited } = round.parent ? await this.repo.files(round.parent) : await catalog(this.source);
    requireThat(this.input.base === undefined || this.input.base === base, 'BASE_MOVED',
      '开发起点已变化。未发送文件名，请刷新后重新拆分。');
    const confirmed = spec(this.initial);
    const newCriteria = coverage(this.initial).filter(row => !row.regression).map(row => row.criterion);
    const files = planningFiles(paths, [confirmed.title, confirmed.brief, confirmed.goal, confirmed.scope,
      ...confirmed.criteria, ...confirmed.questions.map(q => q.answer), round.reason].join('\n'));
    const data = await this.agents.run('plan', worker, this.db.root, planPrompt, {
      spec: confirmed, requiredFixes: round.reason, files, available: this.agents.status(), newCriteria,
    }, this.signal, receipt => { this.draftReceipt = receipt; });
    const tasks = plans(data.tasks, this.initial.criteria.length, 'planner');
    for (const task of tasks) {
      // Models sometimes assign every retained check to an implementation.
      // Filter the initial suggestion only. Repairs and owner edits may need them.
      if (!round.reason && task.checks) {
        task.checks = task.checks.filter(n => newCriteria.includes(n));
        if (!task.checks.length) delete task.checks;
      }
      const missing = !limited && task.context?.find(path => !paths.includes(path));
      if (missing) throw new StudioError('MISSING_REFERENCE', '计划中的只读文件不存在，请调整分工或重试。' + missing);
    }
    this.save(issue => {
      issue.suggestions = tasks;
      issue.rounds.at(-1)!.planBase = base;
      event(issue, '提出开发分工', tasks.map(t => t.title).join('、'), workerNames[worker], data.evidence);
    }, true);
  }
  private async settle(work: Iterable<Promise<void>>) {
    const results = await Promise.allSettled(work);
    const error = results.find(r => r.status === 'rejected');
    if (error?.status === 'rejected') throw error.reason;
  }
  private async develop(collect: boolean) {
    const round = this.initial.rounds.at(-1)!;
    const base = await this.repo.prepare(this.source, this.initial, this.signal, this.input.base ?? round.planBase);
    if (!this.initial.base) {
      this.save(issue => {
        issue.base = base;
        issue.rounds.at(-1)!.parent = base;
        event(issue, '创建独立代码副本', base, 'Git');
      });
    }
    // Collecting and retrying authorize exactly one task. A fresh batch can
    // start a consumer as soon as its own producers have saved their commits.
    const batch = this.initial.job!.taskIndexes!;
    if (this.input.kind === 'resumeFlow') {
      // A reply may have reached disk before a crash, or the owner might have
      // taken over. Inspect every interrupted directory before any paid call.
      for (const index of batch) {
        const { directory, start } = round.tasks[index];
        if (directory) await this.repo.checkTarget({ directory, target: start ?? round.parent });
      }
    }
    const running = new Map<number, Promise<void>>();
    for (const index of batch) {
      const upstream = taskInputs(round.tasks, round.tasks[index]).map(ref => running.get(ref.from));
      running.set(index, Promise.all(upstream).then(() => this.developTask(index, collect)));
    }
    await this.settle(running.values());
    this.save(issue => {
      const tasks = issue.rounds.at(-1)!.tasks;
      const next = tasks.every(t => t.status === 'done') ? '开发任务均已完成' :
        developmentBatch(tasks).length ? '后续任务已就绪，等待确认继续' :
        tasks.some(t => t.status === 'error') ? '仍有任务需要处理' : '独立目录已就绪，等待接手';
      event(issue, next, '', '系统');
    }, true);
  }

  // One shared allowance per flow, even with parallel workers. A rejected
  // structured response is different from a timeout with an unknown outcome.
  private async checkedReply<T>(purpose: 'develop' | 'review' | 'discuss', worker: Engine, directory: string,
    target: string, instruction: string, data: unknown, validate: (reply: Input) => T) {
    let prompt = instruction;
    for (;;) {
      let run: AgentRun | undefined;
      try {
        const reply = await this.agents.run(purpose, worker, directory, prompt, data, this.signal, r => { run = r; });
        this.read();
        return { value: validate(reply), run };
      } catch (error) {
        this.signal.throwIfAborted();
        const invalid = error instanceof StudioError && ['BAD_AGENT_REPLY', 'BAD_EDIT', 'INVALID_VOTE', 'INVALID_INPUT'].includes(error.code);
        let failure = error;
        if (invalid && this.read().job!.flow?.retry === 'available') {
          try { await this.repo.checkTarget({ directory, target }); }
          catch (changed) { failure = changed; }
        }
        // A peer may have consumed the allowance during the Git check.
        const retry = invalid && failure === error && this.read().job!.flow?.retry === 'available';
        if (run || retry) this.save(issue => {
          if (retry) issue.job!.flow!.retry = 'used';
          event(issue, retry ? '回复无效，自动重试一次' : '本次回复未采用', messageOf(error), workerNames[worker], run);
        });
        if (!retry) throw failure;
        prompt = instruction + '\nThe previous reply failed validation (' + error.code +
          '). Recheck the required JSON form, unique edit locations and allowed IDs. Return one corrected object.';
      }
    }
  }

  private async developTask(index: number, collect: boolean) {
    const round = this.read().rounds.at(-1)!;
    const task = round.tasks[index];
    const label = workerNames[task.worker];
    let run: AgentRun | undefined;
    try {
      if (task.status === 'waiting') this.save(issue => {
        issue.rounds.at(-1)!.tasks[index].status = 'running';
        event(issue, task.title + ' 的参考文件已就绪', '', '系统');
      });
      const external = task.worker === 'manual';
      const existing = (collect || external) && task.directory;
      const { directory, start } = existing ? { directory: existing, start: task.start ?? round.parent } :
        await this.repo.taskDirectory(round, index, this.signal);
      if (existing) await this.repo.verify(directory);
      if (!collect) {
        this.save(issue => {
          const row = issue.rounds.at(-1)!.tasks[index];
          Object.assign(row, { directory, start });
          if (external) row.status = 'manual';
          event(issue, task.title + (external ? ' 等待接手' : ' 开始开发'), directory, label);
        });
        if (task.worker === 'manual') return;
      }
      let summary = '已从独立工作目录收集改动';
      if (!collect && task.worker !== 'manual') {
        const files = readSources(directory, task);
        const response = await this.checkedReply('develop', task.worker, directory, start, developPrompt, {
          spec: spec(this.initial), title: task.title, instructions: task.instructions, requiredFixes: round.reason, files,
          inputs: task.inputs, checks: task.checks,
          parallelTasks: round.tasks.filter((_, i) => i !== index).map(t => ({ title: t.title, files: t.files })),
        }, reply => {
          const message = field(reply.summary, '开发说明', 3000);
          applyEdits(directory, files, reply.edits);
          return message;
        });
        summary = response.value;
        run = response.run;
      }
      this.read();
      const commit = await this.repo.collect(directory, start, task.files, task.title);
      this.save(issue => {
        Object.assign(issue.rounds.at(-1)!.tasks[index], { status: 'done', summary, commit });
        event(issue, task.title + ' 已完成', summary, collect ? '手动收集' : label, run);
      });
    } catch (error) {
      this.save(issue => {
        Object.assign(issue.rounds.at(-1)!.tasks[index], { status: 'error', error: messageOf(error) });
        event(issue, task.title + ' 未完成', messageOf(error), label, run);
      });
      throw error;
    }
  }

  private async review() {
    const round = this.initial.rounds.at(-1)!;
    const review = round.review!;
    await this.repo.checkTarget(round);
    const material = round.baseline ? { existingFiles: await this.repo.baselineSources(review.target, round.files!) }
      : { diff: await this.repo.diff(this.initial, review.target) };
    const data = { spec: spec(this.initial), target: review.target, ...material, requiredFixes: round.reason,
      ...reviewEvidence(this.initial) };
    if (review.state === 'collecting') {
      await this.settle(review.panel.map(async (member, i) => {
        if (member.worker === 'manual' || review.opinions[i]) return;
        const { value: report, run } = await this.checkedReply('review', member.worker, round.directory!, review.target,
          reviewPrompt, { ...data, role: member.role }, reply => opinion(member, reply));
        this.save(issue => {
          issue.rounds.at(-1)!.review!.opinions[i] = report;
          event(issue, member.role + ' 完成独立评审', '', workerNames[member.worker], run);
        });
      }));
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
    await this.settle(shared.panel.map(async (member, i) => {
      if (member.worker === 'manual' || shared.votes.at(-1)![i]) return;
      const { value: decision, run } = await this.checkedReply('discuss', member.worker, round.directory!, review.target,
        discussPrompt, { ...packet, role: member.role }, reply => vote(member, shared, reply));
      this.save(issue => {
        issue.rounds.at(-1)!.review!.votes.at(-1)![i] = decision;
        event(issue, member.role + ' 完成意见核对', '', workerNames[member.worker], run);
      });
    }));
    await this.repo.checkTarget(round);
    this.save(issue => {
      if (issue.rounds.at(-1)!.review!.votes.at(-1)!.every(Boolean)) resolveReview(issue);
      else event(issue, '等待手动核对评审意见', '', '评审组');
    }, true);
  }
}
