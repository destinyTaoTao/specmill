import type { FastifyInstance } from 'fastify';
import { isAbsolute } from 'node:path';
import { realpath } from 'node:fs/promises';
import { gitHead, identifyWorkspace, pathKey } from '../workspace/git.js';
import { createTicket, update } from './commands.js';
import { Jobs } from './jobs.js';
import { createExample } from './example.js';
import { pickDirectory } from './picker.js';
import type { StudioOptions } from './agents.js';
import { catalog, compareProject, head, matchesDelivery, Repository } from './git.js';
import type { Ticket } from '../../shared/studio.js';
import { inside } from './paths.js';
import { StudioStore } from './store.js';
import { checkVersion, field, object, requireThat, StudioError, type Input } from './validation.js';

async function validateRepo(dataDir: string, repo: string) {
  if (!repo) return '';
  requireThat(isAbsolute(repo) && !/^[/\\]{2}/.test(repo), 'INVALID_REPO', '请填写本机 Git 项目的绝对路径。', 400);
  try {
    const info = await identifyWorkspace(repo);
    requireThat(pathKey(await realpath(repo)) === info.pathKey &&
      ![info.path, info.commonDir].some(dir => inside(dataDir, dir) || inside(dir, dataDir)),
    'INVALID_REPO', '请选择仓库根目录，并将工作台数据放在仓库之外。', 400);
    requireThat(await gitHead(info.path), 'INVALID_REPO', '仓库需要有一次初始提交。', 400);
    return info.path;
  } catch (error) {
    if (error instanceof StudioError) throw error;
    throw new StudioError('INVALID_REPO', '没有找到 Git 仓库。请检查项目路径和 Git 安装。', 400);
  }
}

type Params = { Params: { id: string } };
const api = '/api/v1/studio';
export function registerStudio(app: FastifyInstance, dir: string, port: number, options: StudioOptions = {}) {
  let active: StudioStore | undefined;
  const db = () => active ??= new StudioStore(dir, port);
  let running: Jobs | undefined;
  const jobs = () => running ??= new Jobs(db(), options);
  async function continuation(issue: Ticket, source: string, commit: string) {
    const previous = issue.previous;
    if (!previous || issue.base) return;
    const sourceRound = db().previousDelivery(issue);
    if (!sourceRound) return 'unavailable';
    const { prior, delivered } = sourceRound;
    try {
      const repo = new Repository(dir, prior);
      return await matchesDelivery(source, commit, repo.repo, delivered) ? 'included' : 'different';
    } catch (error) {
      if (error instanceof StudioError) return 'unavailable';
      throw error;
    }
  }
  let creating: ReturnType<typeof createExample> | undefined;
  let choosing = false;
  app.post(api + '/example', async request => {
    const input = object(request.body);
    field(input.requestId, '操作标识', 128);
    return creating ??= createExample(db(), input).finally(() => { creating = undefined; });
  });
  app.post(api + '/pick-directory', async () => {
    requireThat(!choosing, 'PICKER_ACTIVE', '请在已打开的窗口中选择目录。');
    choosing = true;
    try { return await pickDirectory(); } finally { choosing = false; }
  });
  // A client can leave the page while Git is still reading the tree. Finish
  // the resulting document write before closing the SQLite connection.
  const handoffs = new Map<string, Promise<ReturnType<StudioStore['projectHandoff']>>>();
  app.addHook('onClose', async () => {
    await running?.close();
    await Promise.allSettled(handoffs.values());
    active?.close();
  });
  app.get(api, async () => ({ projects: db().projects(), issues: db().list(), agents: jobs().agents.status() }));
  app.get<Params>(api + '/projects/:id/handoff', async request => {
    const project = db().project(request.params.id);
    const book = db().specs(project.id);
    const key = project.id + ':' + book.edition;
    let pending = handoffs.get(key);
    if (!pending) {
      pending = compareProject(project.repo, book)
        .then(comparison => db().projectHandoff(project.id, comparison))
        .finally(() => handoffs.delete(key));
      handoffs.set(key, pending);
    }
    return pending;
  });
  app.get<Params>(api + '/projects/:id/specs', async request => db().specs(request.params.id));
  app.get<Params>(api + '/projects/:id/files', async request => {
    const project = db().project(request.params.id);
    requireThat(project.repo, 'NEED_REPO', '请先关联本机仓库。');
    return catalog(project.repo);
  });
  app.get<Params>(api + '/issues/:id/files', async request => {
    const issue = db().read(request.params.id);
    const project = db().project(issue.projectId);
    requireThat(project.repo, 'NEED_REPO', '请先关联本机仓库。');
    const parent = issue.rounds.at(-1)?.parent;
    if (parent) return new Repository(dir, issue).files(parent, true);
    const files = await catalog(project.repo, undefined, true);
    return { ...files, continuation: await continuation(issue, project.repo, files.base) };
  });
  app.get<{Params: { id: string }; Querystring: { round?: string }}>(api + '/issues/:id/diff', async request => {
    const issue = db().read(request.params.id);
    const round = request.query.round ? issue.rounds[Number(request.query.round) - 1] : issue.rounds.at(-1);
    requireThat(round?.target, 'NEED_TARGET', '请先合并开发任务。');
    const repo = new Repository(dir, issue);
    const diff = round.baseline ? '' : await repo.diff(issue, round.target);
    return { diff, target: round.target, base: issue.base, files: round.files };
  });
  app.post(api + '/projects', async (request, reply) => {
    const body = object(request.body);
    const name = field(body.name, '项目名', 100);
    const repo = await validateRepo(dir, field(body.repo, '仓库路径', 1000, false));
    const result = db().change('project', body, () => db().saveProject(name, repo));
    return reply.code(201).send(db().project(result.id));
  });
  app.post<Params>(api + '/projects/:id', async request => {
    const input = object(request.body);
    const id = request.params.id;
    const repo = await validateRepo(dir, field(input.repo, '仓库路径', 1000));
    db().change('project/' + id, input, () => {
      const project = db().project(id);
      checkVersion(project, input);
      requireThat(!project.repo || project.repo === repo, 'REPO_BOUND', '已关联仓库，其他仓库请新建项目。');
      return db().saveProject(project.name, repo, project);
    });
    return db().project(id);
  });
  app.post<Params>(api + '/projects/:id/issues', async (request, reply) => {
    const input = object(request.body);
    const project = request.params.id;
    const result = db().change('new/' + project, input, () => createTicket(db(), project, input));
    if (typeof input.fromIssue === 'string') db().view(input.fromIssue);
    return reply.code(201).send(db().view(result.id));
  });
  app.get<Params>(api + '/issues/:id', async request => {
    const issue = db().view(request.params.id);
    return { ...issue, liveTest: running?.liveTest(issue) };
  });
  app.get<{Params: {id: string; version: string}}>(api + '/issues/:id/history/:version',
    async request => ({ markdown: db().snapshot(request.params.id, Number(request.params.version)) }));
  for (const suffix of ['', '/notes']) {
    app.post<Params>(api + '/issues/:id' + suffix, async request => {
      const input = object(request.body);
      const id = request.params.id;
      if (!suffix && input.kind === 'rebuild') return db().view(id, true);
      if (!suffix && input.kind === 'cancel') {
        const result = db().change('cancel/' + id, input, () => {
          requireThat(db().read(id).job?.id === input.jobId && input.jobId, 'JOB_FINISHED', '任务已经结束。');
          return id;
        });
        if (!result.replay) jobs().cancel(id, input.jobId);
        return db().view(id);
      }
      if (!suffix && ['accept', 'opinion', 'vote', 'resolveFailure', 'confirmFlow', 'resolveComparison', 'linkEvidence', 'supplement'].includes(String(input.kind))) {
        // Perform filesystem work before entering the synchronous transaction.
        // The mutation below rechecks the version. An exact replay uses its receipt.
        const current = db().read(id);
        const round = current.rounds.at(-1);
        const stage = input.kind === 'accept' ? 'accept' : input.kind === 'resolveFailure' || input.kind === 'confirmFlow' ? 'test' :
          input.kind === 'linkEvidence' || input.kind === 'supplement' ? current.stage : 'review';
        if (round?.target && current.version === input.expectedVersion && !current.job &&
            !current.archived && current.stage === stage) {
          await new Repository(dir, current).checkTarget(round);
        }
      }
      let verifiedStart: string | undefined;
      let stalePlan = false;
      const starting = input.kind === 'develop' || input.kind === 'startFlow';
      if (!suffix && (starting || input.kind === 'plan' || input.kind === 'savePlan')) {
        const current = db().read(id);
        const round = current.rounds.at(-1);
        if (current.version === input.expectedVersion && current.stage === 'develop' && round && !round.tasks.length) {
          const source = db().project(current.projectId).repo;
          const follow = current.previous && !current.base && input.kind !== 'savePlan';
          const checkPlan = (input.kind === 'savePlan' && input.base !== undefined) ||
            (starting && (input.base !== undefined || round.planBase));
          if (follow || checkPlan) {
            const commit = round.parent || (source && await head(source));
            if (follow && await continuation(current, source, commit) === 'included') verifiedStart = commit;
            // Do not lock editable tasks on a known stale preview. prepare()
            // still checks the selected commit when opening the private clone.
            stalePlan = !!checkPlan && (!commit || (input.base !== undefined && input.base !== commit) ||
              (starting && !!round.planBase && round.planBase !== commit));
          }
        }
      }
      let launch: Input | undefined;
      db().change('issue/' + id + suffix, input, () => {
        const issue = db().read(id);
        if (!suffix && (starting || input.kind === 'plan') &&
            issue.previous && !issue.base && issue.version === input.expectedVersion) {
          requireThat(verifiedStart && verifiedStart === input.base, 'CHOOSE_START',
            '请先核对上次交付与项目提交，然后选择开发起点。');
        }
        requireThat(!stalePlan, 'BASE_MOVED', '开发起点已变化。请刷新后核对新提交，再保存分工或重新拆分。');
        if (!suffix) launch = jobs().prepare(issue, input);
        if (!launch) update(issue, input, db(), !!suffix);
        return db().save(issue);
      });
      if (launch) jobs().launch(id, launch);
      return db().view(id);
    });
  }
}
