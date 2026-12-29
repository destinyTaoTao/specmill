import { agreedItems, findings, nextStep, priorities, sharedVotes, steps, ticketKey, workerNames,
  type DocumentMap, type Project, type Round, type Ticket, type TicketLink, type TicketSummary } from '../../shared/studio.js';
import { caseLabel, countLabel, coverage, decisions, outcome, pendingFailures, proofLabels, recommendedTest, testCommands } from '../../shared/studio-checks.js';
import { referenceNotes } from '../../shared/studio-handoff.js';
import { duration, failureLocation } from '../../shared/studio-diagnostics.js';
import { comparisonLabels, comparisonComplete } from '../../shared/studio-comparison.js';
import { developmentBatch, inputsReady } from '../../shared/studio-inputs.js';
import { javaMarkers, testMarkers } from './evidence.js';
import { rulesIndex } from './specifications.js';
import { regressionNotes, specActions, type ProjectComparison, type RuleImpact, type SpecBook } from '../../shared/studio-specs.js';

const bullets = (lines: string[]) => lines.map(line => '- ' + line).join('\n');
const status = { running: '执行中', manual: '待接手', done: '已完成', waiting: '未开始', error: '中断' };
const states = { collecting: '独立评审中', discussing: '相互核对中', disputed: '存在分歧', changes: '一致要求返修', approved: '一致通过' };
const join = (...lines: (string | false | undefined)[]) => lines.filter(Boolean).join('\n\n');
const heading = (round: Round) => '## 第 ' + round.number + ' 轮' + (round.revision ? ' · 需求第 ' + round.revision + ' 版' : '');

function development(round: Round, active: boolean) {
  return join(heading(round), !active && '开发记录仅供查阅，请通过 NEXT.md 确认当前可操作的目录。',
    round.reason && '返修原因或需求变更\n\n' + round.reason,
    round.formatted && 'Spring Java Format · 仅整理空白\n' + bullets(round.formatted),
    round.parent && '起点 ' + round.parent, ...round.tasks.map((task, i) => join(
      '### ' + (i + 1) + '. ' + task.title + ' · ' + workerNames[task.worker] + ' · ' +
        (task.status === 'waiting' && !inputsReady(round.tasks, task) ? '等待本轮参考文件' : status[task.status]),
      task.instructions, (active && task.status === 'manual' ? '仅可修改\n' : '分配文件\n') + bullets(task.files),
      referenceNotes(round.tasks, task),
      task.start && task.start !== round.parent && '任务起点 ' + task.start,
      task.directory && '工作目录 ' + task.directory,
      task.summary, task.commit && '提交 ' + task.commit, task.error && '需处理 ' + task.error)),
    round.target && '集成版本 ' + round.target, round.directory && '集成目录 ' + round.directory);
}
function comparisons(round: Round, latestOnly: boolean) {
  const attempts = round.comparisons ?? [];
  return join(...attempts.map((attempt, i) => {
    const latest = i === attempts.length - 1 && attempt.through === round.tests.length;
    if (latestOnly && !latest) return '';
    const limit = latestOnly ? 5 : 100;
    const label = attempt.decision ? '已说明局限' : comparisonComplete(attempt) ? '已观察到差异' : '待核对';
    return join('### 新旧版本对照 · ' + (latest ? label : '历史记录 · ' + label) + ' · ' + attempt.at,
      '需求起点 ' + attempt.base, '当前提交 ' + attempt.target + (attempt.run ? ' · Maven 测试 ' + attempt.run : ''),
      attempt.checkout && '旧版代码与本次测试 ' + attempt.checkout, attempt.totals && '旧版 ' + countLabel(attempt.totals),
      attempt.suites && '旧版仅对照相关测试类 · ' + attempt.suites.join('、'),
      attempt.scopeMismatch && '两版测试范围或跳过状态不一致。',
      attempt.durationMs !== undefined && '旧版测试用时 ' + duration(attempt.durationMs),
      ...attempt.cases.slice(0, limit).map(c => '    标准 ' + c.criterion + ' · ' + comparisonLabels[c.status] + ' · ' + caseLabel(c)),
      attempt.cases.length > limit && '其余 ' + (attempt.cases.length - limit) + ' 项请在工作台查看。',
      ...attempt.criteria.filter(id => !attempt.cases.some(c => c.criterion === id)).map(id => '标准 ' + id + ' 缺少可对照的用例'),
      !!attempt.otherFailures && '旧版另有 ' + attempt.otherFailures + ' 个用例失败',
      attempt.decision && '继续评审的原因 · ' + attempt.decision.at + '\n\n' + attempt.decision.reason);
  }));
}

function tests(ticket: Ticket, round: Round, latestOnly = false) {
  return join(heading(round), ...round.tests.map((test, i) => {
    if (latestOnly && i !== round.tests.length - 1) return '';
    const output = latestOnly && test.output.length > 4800 ? '…完整输出见 04-测试.md\n' + test.output.slice(-4800) : test.output;
    return join(
      '### ' + outcome(test) + ' · ' + round.number + '/' + (i + 1) + ' · ' +
        (test.source === 'runner' ? '本机运行' : '人工记录') + ' · ' + test.at,
      '测试版本 ' + test.target, test.command, test.report && countLabel(test.report),
      test.durationMs !== undefined && '命令与报告用时 ' + duration(test.durationMs),
      test.feedback && '首批相关用例 · ' + duration(test.feedback.firstMs ?? test.feedback.elapsedMs) +
        (test.feedback.firstMs === undefined ? '' : ' · 更新于 ' + duration(test.feedback.elapsedMs)) + ' · ' + test.feedback.suites.join('、'),
      test.report?.slowest && '最慢测试类 · ' + test.report.slowest.suite + ' · ' + duration(test.report.slowest.durationMs),
      ...(test.report?.cases ?? []).filter(c => c.suite && c.status === 'failed').slice(0, 10)
        .map(c => ['    失败用例 ' + caseLabel(c), failureLocation(ticket, test, c)].filter(Boolean).join(' · ')),
      output.split('\n').map(l => '    ' + l).join('\n'));
  }), comparisons(round, latestOnly), ...(round.resolutions ?? []).map(r => join('### 失败 ' + r.failure + ' · ' + decisions[r.decision],
    '确认版本 ' + r.target + ' · ' + r.at, !!r.retest && '补测 ' + round.number + '/' + r.retest, r.reason)));
}
function evidence(ticket: Ticket, round: Round) {
  const rows = coverage(ticket, round);
  return join('### 验收标准 · 已关联 ' + rows.filter(r => r.proof).length + '/' + rows.length,
    bullets(rows.map(({ text, criterion, proof }) => {
      if (!proof) return criterion + '. ' + text + ' · 待补充测试依据';
      return criterion + '. ' + text + ' · ' + (proof.regression ? '本轮回归通过' : proofLabels[proof.via]) + ' · 测试 ' + round.number + '/' + proof.run +
        (proof.names ? ' · ' + proof.names.slice(0, 5).join('、') + (proof.names.length > 5 ? ' 等 ' + proof.names.length + ' 项' : '') : '') +
        (proof.reason ? ' · ' + proof.reason : '');
    })));
}
function reviews(round: Round) {
  const panel = round.review;
  if (!panel) return '';
  const ready = panel.opinions.every(Boolean);
  return join(heading(round) + ' · ' + states[panel.state], '评审版本 ' + panel.target,
    ...panel.panel.map(({ role, worker }, i) => {
      const opinion = panel.opinions[i];
      return join('### ' + role + ' · ' + workerNames[opinion?.worker ?? worker],
        !opinion ? '等待独立评审' : ready ? opinion.summary : '已提交，收齐后公布。',
        ready && bullets(findings(panel).filter(f => f.role === role).map(f => f.id + ' ' + f.text)));
    }),
    ...sharedVotes(panel).map((votes, i) => join('### 第 ' + (i + 1) + ' 次核对',
      panel.guidance[i], ...votes.map((vote, j) => vote ?
        '- ' + vote.role + ' · ' + workerNames[vote.worker] + ' · ' + (vote.fix.length ? '修复 ' + vote.fix.join('、') : '通过') + '\n  ' + vote.reasoning :
        '- 等待 ' + panel.panel[j].role))),
    panel.state === 'discussing' && join('### 第 ' + panel.votes.length + ' 次核对', panel.guidance.at(-1), '收齐本轮结论后公布。'),
    panel.state === 'changes' && '### 确认需要修复\n\n' + bullets(agreedItems(panel)));
}

export function projectNotes(project: Project, items: TicketSummary[], book: SpecBook, comparison?: ProjectComparison) {
  const rows = items.map(i => {
    const key = ticketKey(i.number);
    return '- [' + key + '](' + key + '/NEXT.md) ' + i.title + ' · ' + steps[i.stage] + ' · ' + i.next;
  });
  return join('# ' + project.name + ' · 需求与进度', project.repo, '## 项目交接',
    '先打开对应需求的 NEXT.md，核对最新目标、验收标准与工作目录。已确认的需求版本和变更原因保存在 01-需求.md。',
    rulesIndex(book, comparison), '## 需求记录', rows.join('\n') || '暂时没有需求。') + '\n';
}
export function documents(ticket: Ticket, project: Project, cli: { command: string; args: string }, impacts?: RuleImpact[]): DocumentMap {
  const title = '# ' + ticketKey(ticket.number) + ' ' + ticket.title;
  const current = ticket.rounds.at(-1);
  const summary = project.name + ' · ' + priorities[ticket.priority] + '优先级 · 需求第 ' + ticket.revision + ' 版';
  const link = (r: TicketLink) => '[' + ticketKey(r.number) + '](../' + ticketKey(r.number) + '/NEXT.md) ' + r.title;
  const brief = join('## 原始需求', ticket.originalTitle, ticket.brief,
    ticket.previous && '沿用自 ' + link(ticket.previous) + ' · 需求第 ' + ticket.previous.revision + ' 版 · 交付提交 ' + ticket.previous.target,
    !!ticket.followUps?.length && '### 后续变更\n\n' + bullets(ticket.followUps.map(link)));
  const revisions = ticket.revisions.map(r => join('## 第 ' + r.revision + ' 版 · ' + r.title,
    '确认时间 ' + r.at, r.reason && '变更原因\n\n' + r.reason, r.goal, r.scope, '### 验收标准', bullets(r.criteria),
    !!r.questions.length && '### 已确认的决定', ...r.questions.map(q => '- ' + q.prompt + '\n  - ' + q.answer)));
  const clarified = join('## 目标', ticket.goal || '待梳理', ticket.scope && '## 范围\n\n' + ticket.scope,
    ticket.questions.length > 0 && '## 问答', ...ticket.questions.map(q => '- ' + q.prompt + '\n  - ' + (q.answer || '待回答')),
    '## 验收标准', bullets(ticket.criteria) || '待补充',
    ticket.stage !== 'clarify' && '用例标题可按上面顺序加前缀 ' + testMarkers(ticket).join('、') + '。只标注实际验证的标准。',
    ticket.stage !== 'clarify' && ticket.rounds.some(r => r.suggestedRunner === 'maven' ||
      r.tasks.some(t => t.files.some(f => f.endsWith('.java')))) &&
      'JUnit 测试方法名可按相同顺序加前缀 ' + javaMarkers(ticket).join('、') + '。请保留原失败方法名以便复测。');
  const dev = ticket.rounds.map(r => development(r, r === current && ticket.stage === 'develop' && !ticket.archived));
  const plan = ticket.suggestions?.length ? join('## 待确认的开发分工',
    current?.planBase && '分工起点 ' + current.planBase,
    ...ticket.suggestions.map((t, i, tasks) => join('### ' + (i + 1) + '. ' + t.title + ' · ' + workerNames[t.worker], t.instructions,
      '可修改\n' + bullets(t.files), referenceNotes(tasks, t)))) : '';
  const checks = ticket.rounds.filter(r => r.tests.length || r.resolutions?.length).map(r => join(tests(ticket, r), evidence(ticket, r)));
  const reports = ticket.rounds.flatMap(r => [
    ...(r.priorReviews ?? []).map(old => join('## 补测前 · 截至测试 ' + r.number + '/' + old.tests + ' · 仅供查阅',
      reviews({ ...r, review: old.review }))),
    reviews(r),
  ]).filter(Boolean);
  const deliveries = ticket.rounds.filter(r => r.deliveredAt || (r === current && ticket.stage === 'done')).map(r => {
    const revision = ticket.revisions.find(v => v.revision === r.revision);
    return join(heading(r), r.deliveredAt && '确认交付于 ' + r.deliveredAt,
      r.publication && specActions[r.publication.mode] + ' · [' + r.publication.topic + '](../requirements/' +
        r.publication.root + '.md) · ' + r.publication.key + (r.publication.basis ? ' · 关联 ' + r.publication.basis : ''),
      !!r.impacts?.length && '### 已核对关联规则\n\n' + bullets(r.impacts.map(s =>
        '[' + s.topic + '](../requirements/' + s.root + '.md) · ' + s.key + ' · ' + s.files.join('、'))),
      revision?.title, revision?.goal, revision?.scope, evidence(ticket, r),
      r.baseline ? '### 核验已有功能（无代码改动）' : '### 交付代码', r.target, r.directory, bullets(r.files ?? []),
      !!r.inheritedFiles?.length && '### 沿用的交付文件（不在本次补丁内）\n\n' + bullets(r.inheritedFiles!),
      r.appliedAt ? '已应用到原项目，未自动提交。' : '交付时保存在独立工作目录。', tests(ticket, r), reviews(r));
  });
  const log = ticket.events.map(event => '### ' + event.version + ' · ' + event.title + '\n\n' +
    event.actor + ' · ' + steps[event.stage] + ' · ' + event.at +
    (event.step ? ' · 步骤用时 ' + duration(event.step.durationMs) : '') +
    (event.run ? ' · ' + (event.run.model ?? event.run.executor) + ' · ' + event.run.durationMs + ' ms' : '') +
    (event.detail ? '\n\n' + event.detail : ''));
  const active = !ticket.archived && ticket.stage !== 'clarify' && current?.revision === ticket.revision ? current : undefined;
  const unresolved = active ? pendingFailures(ticket) : [];
  const suggestion = active && ticket.stage === 'test' && !ticket.job && recommendedTest(ticket);
  const tip = join('## 下一步 · ' + nextStep(ticket), !ticket.archived && ticket.error,
    ticket.pausedFlow && '连续执行已暂停。已保存完成的步骤，重启不会自动调用 Agent。由负责人核对现场后继续执行或分步处理。',
    suggestion && '建议测试 ' + testCommands[suggestion.runner] + '（' + suggestion.reason + '）。请先由负责人确认执行。',
    ticket.archived && '需求已归档，仅供查阅。请勿修改代码或写入进展。',
    !ticket.archived && ticket.stage === 'clarify' && '需求尚未确认。请先完成澄清，不要在旧目录中开发。',
    ticket.job && '已有任务执行中。等待它结束后重新读取此文档，避免重复写入。',
    !ticket.job && ticket.stage === 'develop' && active?.tasks.some(t => t.status === 'manual') &&
      '进入对应的独立工作目录，只修改分配的文件。完成后回到工作台收集改动。',
    !ticket.job && ticket.stage === 'develop' && active && developmentBatch(active.tasks).length > 0 &&
      '已有后续任务可开始。请由负责人在工作台确认继续开发，已完成的任务会保留。',
    ticket.changeReason && '变更原因\n\n' + ticket.changeReason,
    active?.reason && ticket.stage === 'develop' && '本轮必须处理\n\n' + active.reason,
    '开始前核对版本。不要改写这些生成文档。遇到分歧、需求变化或最终交付，请交给项目负责人确认。');
  const relevant = (e: Ticket['events'][number]) => !ticket.archived && e.revision === ticket.revision &&
    (active ? active.number === e.round : e.stage === 'clarify');
  const notes = ticket.events.filter(e => relevant(e) && e.title === '补充进展').slice(-5);
  const recent = log.filter((_, i) => relevant(ticket.events[i]) && ticket.events[i].title !== '补充进展' &&
    ticket.events[i].version > (active?.priorReviews?.at(-1)?.version ?? 0)).slice(-5);
  const required = active ? coverage(ticket, active).flatMap(({ criterion, regression, proof }) => regression && !proof
    ? ['标准 ' + criterion + ' · ' + regression.command + ' · ' + regression.cases.length + ' 个用例'] : []) : [];
  const handoff = join(title, summary, '阶段 ' + steps[ticket.stage] + ' · 进度版本 ' + ticket.version + ' · ' + ticket.updatedAt,
    tip, brief, clarified, '## 代码位置', project.repo || '尚未关联本机 Git 仓库',
    ticket.base && '原始基线 ' + ticket.base, !ticket.archived && plan, active && ticket.stage === 'develop' && dev.at(-1),
    active?.target && join('集成版本 ' + active.target, active.directory && '验证目录 ' + active.directory,
      bullets(active.files ?? []), ticket.stage === 'done' ? '已交付。后续修改请发起新变更。' : '仅供验证，修改请退回开发。'),
    active?.publication && '本次交付已记入[项目规则](../requirements/' + active.publication.root + '.md)，请以其中的当前版本为准。',
    !!impacts?.length && '## ' + regressionNotes(impacts),
    !!required.length && '## 本轮需重跑\n\n' + bullets(required),
    !!active?.tests.length && '## 最近测试\n\n' + tests(ticket, active, true),
    active && active.tests.length > 0 && evidence(ticket, active),
    unresolved.length > 0 && '## 未处理的失败\n\n' + bullets(unresolved.map(f => f.key + ' ' + f.test.command + ' · ' + f.test.target +
      (f.missing.length ? ' · 未复测用例 ' + f.missing.slice(0, 5).join('、') : ''))),
    active?.review && '## 最近评审\n\n' + reports.at(-1),
    !!current && (!active || current.number > 1) && '以往轮次仅供查阅，见 03-开发.md 和 06-变更记录.md。',
    notes.length > 0 && '## 接手备注\n\n' + bullets(notes.map(e => e.actor + ' · ' + e.at + '　' + e.detail)),
    recent.length > 0 && '## 最近进展', ...recent, '## 继续工作',
    '需求 ID ' + ticket.id + (process.platform === 'win32' ? ' · 以下命令在 PowerShell 运行' : '') +
    '\n\n读取最新进度\n\n    ' + cli.command + ' task show --id ' + ticket.id + cli.args,
    !ticket.archived && '补充进展\n\n    ' + cli.command + ' task note --id ' + ticket.id + ' --version ' + ticket.version +
    ' --message "已完成的工作及下一步"' + cli.args,
    '同目录保存每一步的 Markdown。history/ 按进度版本保留历史交接。') + '\n';
  const section = (label: string, ...items: string[]) => join(title + ' · ' + label, summary, ...items) + '\n';
  const history = (label: string, ...items: string[]) => join('# ' + ticketKey(ticket.number) + ' · ' + label, project.name, ...items) + '\n';
  return {
    'NEXT.md': handoff,
    '01-需求.md': section('需求', brief, ...revisions, ...(ticket.stage === 'clarify' ? ['## 当前草案', ticket.changeReason ?? '', clarified] : [])),
    '02-澄清.md': section('澄清', clarified),
    ...(dev.length || plan ? { '03-开发.md': history('开发', ...dev, plan) } : {}),
    ...(checks.length ? { '04-测试.md': history('测试', ...checks) } : {}),
    ...(reports.length ? { '05-评审.md': history('评审', ...reports) } : {}),
    '06-变更记录.md': section('变更记录', ...log),
    ...(deliveries.length ? { '07-交付.md': join('# ' + ticketKey(ticket.number) + ' · 历次交付', ...deliveries) + '\n' } : {}),
  };
}
