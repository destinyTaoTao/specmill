import { useEffect, useState } from 'react';
import { canContinueFlow, criteriaLimit, jobNames, workerNames, type Engine } from '../../shared/studio';
import { caseLabel, coverage, flowRetests, nextTestAction, recommendedTest, regressionGaps, repeatCommand, testCommands } from '../../shared/studio-checks';
import { ruleChanges } from '../../shared/studio-specs';
import { testHandoff } from '../../shared/studio-handoff';
import { CheckPicker, EvidenceList, Supplement } from './evidence';
import { ImpactList, SpecApproval } from './specifications';
import { FailedChecks, FailureHistory, LiveTest, TestLog } from './test-results';
import { Comparison } from './comparison';
import { CodeDiff } from './detail';
import { Development } from './development';
import { ReviewGroup, ReviewResult } from './review';
import { Btn, Callout, CopyPath, Dialog, Loading, useStudio, WorkerSelect } from './ui';
import { Icon } from './icons';
import { clearDraft, useDraft } from './drafts';

function Clarify() {
  const { ticket, board, act, busy, project, go } = useStudio();
  const draft = useDraft(ticket.id + ':spec:' + ticket.revision, {
    title: ticket.title, goal: ticket.goal, scope: ticket.scope, criteria: ticket.criteria.join('\n'), questions: ticket.questions,
  });
  const { title, goal, scope, criteria, questions } = draft.value;
  const setQuestions = (questions: typeof ticket.questions) => draft.edit({ questions });
  const [worker, choose] = useState<Engine>(board.agents.codex ? 'codex' : 'pi');
  const [includePaths, include] = useState(false);
  const [add, adding] = useState(false);
  const [prompt, type] = useState('');
  const data = { goal, scope, criteria: criteria.split('\n').map(c => c.trim()).filter(Boolean), questions };
  const available = board.agents.codex || board.agents.pi;
  const prior = ticket.previous?.checks;
  const [editAll, showAll] = useState(false);
  const inherited = prior?.map(row => row.text).join('\n') ?? '';
  const intact = !!inherited && (criteria === inherited || criteria.startsWith(inherited + '\n'));
  const append = intact && !editAll;
  const changes = prior && ruleChanges(prior.map(row => row.text), data.criteria);
  const missing = questions.filter(q => !q.answer.trim()).length;
  const left = criteriaLimit - data.criteria.length;
  const ready = !!goal.trim() && data.criteria.length && left >= 0 && missing === 0 && !prompt.trim() && !!title.trim();
  const canEdit = !ticket.job && !busy && !draft.conflict;
  const save = async (kind: 'edit' | 'confirm' | 'refine') => {
    const extra = kind === 'refine' ? { worker, includePaths } : {};
    if (await act(kind, { ...data, title, ...extra }, kind === 'edit' ? '已保存需求草案' : '')) draft.reset();
  };
  return <div className="vertical clarify">
    <div className="row spread">
      <h2>把需求说清楚</h2>
      <Btn small kind="quiet" icon="check" disabled={!canEdit || left < 0 || !title.trim() || !!prompt.trim()}
        onClick={() => save('edit')}>保存草案</Btn>
    </div>
    {draft.conflict && <Callout tone="warn">另一处已更新需求，当前输入仍保留。请先复制需要的内容，再加载已保存的版本。
      <div><Btn small kind="link" onClick={draft.reset}>使用已保存的版本</Btn></div></Callout>}
    {draft.ephemeral && <Callout tone="warn">浏览器无法保留临时输入，请在刷新前保存草案。</Callout>}
    {ticket.changeReason && <Callout>本次变更 · {ticket.changeReason}</Callout>}
    {ticket.previous && <Callout>沿用「{ticket.previous.title}」的范围和标准。改写的标准需要重新关联测试。</Callout>}
    <details className="original">
      <summary><span className="original-label">最初的想法</span><span className="ellipsis">{ticket.brief || ticket.title}</span></summary>
      <p>{ticket.brief || ticket.title}</p>
      <label className="field">需求标题<input value={title} disabled={!canEdit} maxLength={160} onChange={e => draft.edit({ title: e.target.value })}/></label>
    </details>
    {available ? <div className="assistant-strip">
      <div className="row spread">
        <div><b><Icon name="spark"/>让 Agent 提出草案</b><p>根据描述整理目标、验收标准和待确认的问题。</p></div>
        <div className="row">
          <WorkerSelect value={worker} set={w => choose(w as Engine)} name="梳理需求的 Agent" manual={false}/>
          <Btn kind="soft" disabled={!canEdit || left <= 0 || !!prompt.trim() || !title.trim()}
            onClick={() => save('refine')}>帮我梳理</Btn>
        </div>
      </div>
      <div className="row privacy"><span>会将需求文字发送给 {workerNames[worker]}。</span>
        {project.repo && <label className="check"><input type="checkbox" checked={includePaths} onChange={e => include(e.target.checked)}/>附上项目文件名</label>}
      </div>
    </div> : <Callout>可直接填写，或先 <Btn kind="link" small onClick={() => go('agents')}>配置 Agent</Btn> 帮你梳理。</Callout>}
    <fieldset disabled={!canEdit} className="vertical">
      <label className="field">要实现什么
        <textarea value={goal} rows={2} maxLength={6000} placeholder="描述用户要达到的结果" onChange={e => draft.edit({ goal: e.target.value })}/>
      </label>
      <details open={!!scope} className="optional-field">
        <summary>范围与限制</summary>
        <textarea value={scope} aria-label="范围与限制" rows={2} maxLength={6000} placeholder="明确哪些需要做，哪些留到以后" onChange={e => draft.edit({ scope: e.target.value })}/>
      </details>
      <div className="questions">
        <div className="row spread"><h3>待确认的问题 {missing > 0 && <span className="count">{missing}</span>}</h3>
          <Btn icon="plus" kind="link" small onClick={() => adding(true)} disabled={questions.length >= 20 || add}>添加问题</Btn>
        </div>
        {questions.map((question, i) => <div className="question" key={i}>
          <div className="row spread">
            <label htmlFor={'answer-' + i}>{i + 1}. {question.prompt}</label>
            <Btn small kind="quiet" icon="close" aria-label={'移除问题 ' + (i + 1)}
              onClick={() => setQuestions(questions.filter((_, n) => n !== i))}/>
          </div>
          <input id={'answer-' + i} value={question.answer} placeholder="填写你的决定" maxLength={2000}
            onChange={e => setQuestions(questions.map((q, n) => n === i ? { ...q, answer: e.target.value } : q))}/>
        </div>)}
        {add && <form className="combo" onSubmit={e => {
          e.preventDefault(); if (!prompt.trim()) return;
          setQuestions([...questions, { prompt: prompt.trim(), answer: '' }]); type(''); adding(false);
        }}>
          <input autoFocus aria-label="新问题" maxLength={1000} value={prompt} placeholder="还需要确认什么？" onChange={e => type(e.target.value)}/>
          <Btn type="submit" disabled={!prompt.trim()}>添加</Btn><Btn kind="quiet" onClick={() => { type(''); adding(false); }}>取消</Btn>
        </form>}
        {!questions.length && !add && <p className="hint">没有疑问可以直接写验收标准。</p>}
      </div>
      {changes && <details className="criteria">
        <summary>沿用 {changes.retained.length} 条 · 新增 {changes.added.length} 条{changes.removed.length > 0 && ' · 不再沿用 ' + changes.removed.length + ' 条'}</summary>
        {prior?.map((c, i) => <p key={i}>{changes.removed.includes(c.text) ? '不再沿用' :
          c.regression ? '需重跑 ' + c.regression.cases.length + ' 个用例' : '需重新验证'}　{c.text}</p>)}
      </details>}
      <div className="field">
        <div className="row spread">
          <label htmlFor="criteria">{append ? '新增验收标准' : '验收标准'} <span className="optional">一行一条</span></label>
          {intact && <Btn small kind="link" onClick={() => showAll(!editAll)}>{append ? '编辑全部标准' : '只填新增标准'}</Btn>}
        </div>
        <textarea id="criteria" rows={append ? 3 : Math.min(10, Math.max(3, data.criteria.length + 1))}
          value={append ? criteria.slice(inherited.length + 1) : criteria} aria-label={append ? '新增验收标准' : '验收标准'}
          placeholder={append ? '本次需要额外验证什么？没有新增可留空' : '怎样才算完成？例如\n订单金额为 99 元时免运费\n低于 99 元时收取 6 元'}
          onChange={e => draft.edit({ criteria: append && e.target.value ? inherited + '\n' + e.target.value : append ? inherited : e.target.value })}/>
        {left < 0 ? <p role="alert" className="field-error">最多 {criteriaLimit} 条，已超出 {-left} 条。请合并相近标准或拆分需求。</p> :
          left === 0 && <p className="hint">已达 {criteriaLimit} 条标准，可以确认需求。继续添加前请先整理。</p>}
      </div>
    </fieldset>
    <div className="action-end">
      <span className="hint">{missing ? '还有 ' + missing + ' 个问题待回答' : !data.criteria.length ? '填写至少一条验收标准' :
        draft.dirty ? '暂存在本标签页，确认时保存' : '确认后会保留当前版本'}</span>
      <Btn kind="primary" end="arrow" disabled={!canEdit || !ready} onClick={() => save('confirm')}>确认需求，进入开发</Btn>
    </div>
  </div>;
}
function TestStep({ back }: {back: () => void}) {
  const { ticket, act, busy, route, go, copy } = useStudio();
  const round = ticket.rounds.at(-1)!;
  useEffect(() => {
    // The baseline job can fail after the POST succeeds. Keep the plan until the copy is ready.
    if (round.baseline) clearDraft(ticket.id + ':plan:' + round.number);
  }, [ticket.id, round.number, round.baseline]);
  const suggestion = recommendedTest(ticket);
  const draft = useDraft(ticket.id + ':test:' + round.target + ':' + round.tests.length,
    { runner: suggestion?.runner ?? '', command: '', output: '', passed: '', checks: [] as number[] });
  const { runner, command, output, passed, checks } = draft.value;
  const [consent, trust] = useState<string>();
  const permission = [ticket.id, ticket.version, round.target, runner].join(':');
  const trusted = consent === permission;
  const repeat = repeatCommand(ticket, runner);
  const [more, showMore] = useState(false);
  const disabled = !!ticket.job || busy;
  const manual = runner === 'manual';
  const next = nextTestAction(ticket);
  const gaps = next === 'regression' ? regressionGaps(ticket) : [];
  const needsRun = gaps.some(gap => !gap.run);
  const rows = coverage(ticket);
  const manualRows = rows.filter(row => !row.regression);
  const retained = repeat && rows.filter(row => row.regression?.command === repeat).length;
  const repair = next === 'repair';
  const rechecked = next === 'confirm';
  const preferRepair = repair && !trusted && !manual;
  if (!more && gaps.length) return <div className="vertical">
    <div><h2>补齐回归用例</h2><p>本次测试通过，但有 {gaps.length} 条沿用标准的用例没有全部通过核对。</p></div>
    {gaps.map(gap => <div key={gap.criterion} className="regression-gap">
      <h3>{gap.text}</h3>
      <p className="hint">{gap.run ? '请核对 ' + gap.command + ' 的用例和报告。' : '请在本轮运行 ' + gap.command + '。'}</p>
      {gap.missing.slice(0, 4).map(({ name, reason }) => <p key={name}>{reason} · <code>{name}</code></p>)}
      {gap.missing.length > 4 && <details><summary>其余 {gap.missing.length - 4} 个用例</summary>
        {gap.missing.slice(4).map(({ name, reason }) => <p key={name}>{reason} · <code>{name}</code></p>)}</details>}
    </div>)}
    <div className="row">
      <Btn disabled={disabled} kind={needsRun ? 'quiet' : 'primary'} icon="back" onClick={back}>退回开发</Btn>
      <Btn kind={needsRun ? 'primary' : 'link'} disabled={disabled} onClick={() => showMore(true)}>重新测试</Btn>
    </div>
  </div>;
  if (!more && (rechecked || repair)) {
    return <div className="vertical">
      <h2>{rechecked ? '核对补测结果' : 'Maven 测试未通过'}</h2>
      <FailedChecks/>
      <div className="row">
        <Btn kind={rechecked ? 'quiet' : 'primary'} disabled={disabled} icon="back" onClick={back}>
          {rechecked ? '退回开发' : '返修失败用例'}</Btn>
        <Btn kind="link" disabled={disabled} onClick={() => showMore(true)}>{rechecked ? '继续测试' : '重新测试'}</Btn>
      </div>
    </div>;
  }
  return <div className="vertical">
    <div>
      <div className="row spread"><h2>{round.baseline ? '验证已有功能' : '验证合并后的代码'}</h2>
        <Btn small kind="link" icon="copy" disabled={disabled || !runner} onClick={() => copy(testHandoff(ticket, runner))}>复制测试任务</Btn></div>
      <p>{round.baseline ? <>在独立副本测试提交 <code>{round.target!.slice(0, 9)}</code>。</> :
        <>第 {round.number} 轮已合并 {round.tasks.length} 个任务，改动 {round.files?.length} 个文件。</>}
        <Btn kind="link" small end="external" onClick={() => go(route.view, ticket.id, 'changes')}>{round.baseline ? '查看核验文件' : '查看差异'}</Btn></p>
    </div>
    <FailedChecks/>
    <ImpactList items={ticket.impacts}/>
    {!manual ? <details><summary>查看测试目录</summary><CopyPath value={round.directory!}/></details> :
      <div className="field"><label>测试目录</label><CopyPath value={round.directory!}/></div>}
    <label className="field">测试方式
      <select aria-label="测试方式" value={runner} disabled={disabled} onChange={e => { draft.edit({ runner: e.target.value }); trust(undefined); }}>
        {!suggestion && <option value="" disabled>未识别出唯一方式，请选择</option>}
        <option value="node">Node.js · node --test</option><option value="npm">项目脚本 · npm test</option>
        <option value="maven">Java · Maven（mvn test）</option>
        <option value="python">Python · unittest discover</option><option value="manual">手动测试或使用其他命令</option>
      </select>
      {retained ? <span className="hint">测试后自动核对 {retained} 条沿用标准的原用例。</span> :
        suggestion && suggestion.runner === runner && <span className="hint">{suggestion.reason}</span>}
    </label>
    {manual ? <>
      <p>在上面的目录实际测试后填写。记录中会注明由你手动验证。</p>
      <label className="field">测试步骤或命令<input disabled={disabled} value={command} onChange={e => draft.edit({ command: e.target.value })}/></label>
      <label className="field">实际结果<textarea disabled={disabled} value={output} rows={4} onChange={e => draft.edit({ output: e.target.value })}/></label>
      <label className="field">测试结论<select disabled={disabled} value={passed} onChange={e => draft.edit({ passed: e.target.value })}>
        <option value="">选择结果</option><option value="pass">通过</option><option value="fail">未通过</option>
      </select></label>
      {manualRows.length < ticket.criteria.length && <p className="hint">沿用的回归用例需要自动重跑，不能用手动记录替代。</p>}
      {passed === 'pass' && !!manualRows.length && <CheckPicker rows={manualRows} selected={checks} disabled={disabled}
        set={checks => draft.edit({ checks })}/>}
    </> : runner ? <>
      <p className="hint">{runner === 'maven' ?
        '使用本机 Maven 和 JDK 11 以上版本。会执行项目代码和插件，可能下载依赖，最长 10 分钟。有旧构建产物时会从同一提交新建测试目录。' :
        '请先检查差异。测试会以当前用户的权限运行项目代码，最长 3 分钟。需要额外依赖时，请在测试目录自行准备。'}</p>
      {repeat ? <p className="hint">仅授权本次在本机执行 <code>{repeat}</code> · <code>{round.target!.slice(0, 9)}</code></p> :
        <label className="check trust"><input type="checkbox" disabled={disabled} checked={trusted}
          onChange={e => trust(e.target.checked ? permission : undefined)}/>我信任这份代码，允许在本机执行测试</label>}
    </> : null}
    <div className="action-end">
      <Btn disabled={disabled} kind={preferRepair ? 'primary' : 'quiet'} icon="back" onClick={back}>{repair ? '返修失败用例' : '退回开发'}</Btn>
      <Btn disabled={disabled || (manual ? !output.trim() || !command.trim() || !passed : !repeat && !trusted)} kind={preferRepair ? 'plain' : 'primary'} icon={manual ? 'check' : 'play'}
        onClick={async () => {
          trust(undefined);
          if (await act('test', manual ? { runner, command, output, passed: passed === 'pass', target: round.target,
            checks: passed === 'pass' && checks.length ? checks : undefined } : { runner, target: round.target, trusted: trusted || !!repeat })) {
            draft.reset();
          }
        }}>
        {manual ? '保存测试结果' : repeat ? '信任并运行 ' + (runner === 'python' ? 'unittest' : repeat) : '运行测试'}</Btn>
    </div>
  </div>;
}
function Delivery({ back }: {back: () => void}) {
  const { act, ticket, busy, project, go, route, modal } = useStudio();
  const round = ticket.rounds.at(-1)!;
  const [apply, ask] = useState(false);
  const done = ticket.stage === 'done';
  const missing = !done && coverage(ticket).filter(row => !row.proof).length;
  return <div className="vertical">
    <div className={'review-pass' + (missing ? ' incomplete' : '')}>
      <span><Icon name={missing ? 'info' : 'checked'} size={26}/></span>
      <div><h2>{ticket.applied ? '已应用到本机项目' : done ? '需求已交付' : missing ? '还有 ' + missing + ' 条标准缺少依据' : '评审一致通过'}</h2>
        <p>{ticket.applied ? '改动由你在原项目提交。提交后可到「项目文档」核对交付文件。' : done && round.baseline ? '已有功能核验完成。可以从这里继续迭代，原项目未改动。' : done ? '代码保留在独立目录。你可以下载补丁，或将改动应用到原项目。' :
          missing ? '评审已通过，补齐测试依据后才能交付。' : '请核对验收标准和测试结果，再确认交付。'}</p></div>
    </div>
    <div className="row spread">
      <div className="row"><Icon name="branch"/><code>{round.target!.slice(0, 9)}</code><span>· {round.files?.length} 个文件</span></div>
      <Btn kind="link" small end="next" onClick={() => go(route.view, ticket.id, 'changes')}>{round.baseline ? '查看核验文件' : '查看差异'}</Btn>
    </div>
    <FailureHistory/>
    <EvidenceList/>
    <Comparison/>
    <SpecApproval disabled={!!missing}>
      <div className="row"><Btn kind="quiet" disabled={busy || !!ticket.job} icon="back" onClick={back}>退回开发</Btn><Supplement/></div>
    </SpecApproval>
    {done && <>
      <CopyPath value={round.directory!}/>
      {!round.baseline && <div className="buttons"><CodeDiff compact/>
        {!ticket.applied && <Btn kind="primary" end="arrow" disabled={busy || !!ticket.job} onClick={() => ask(true)}>应用到项目</Btn>}
      </div>}
      <div className="row spread">
        <Btn kind="quiet" icon="board" onClick={() => go('board')}>返回需求看板</Btn>
        <Btn kind="soft" icon="plus" disabled={busy || !!ticket.job} onClick={() => modal('followUp')}>发起后续变更</Btn>
      </div>
    </>}
    <details className="delivery-history"><summary>测试与评审详情</summary>
      <div className="vertical">{round.tests.map((t, i) => <TestLog key={i} result={t}/>)}<ReviewResult review={round.review!}/></div>
    </details>
    {apply && <Dialog title="应用改动到原项目" onClose={() => ask(false)}>
      <div className="vertical"><p>将 {round.files?.length} 个文件的改动写入以下目录，保留为未提交的修改。</p>
        <CopyPath value={project.repo}/><p>如果项目已有未提交的改动，或最新提交发生变化，操作会停止。</p>
        <div className="buttons"><Btn onClick={() => ask(false)}>取消</Btn><Btn kind="primary" disabled={busy}
          onClick={async () => { if (await act('apply', { target: round.target, confirmed: true })) ask(false); }}>确认写入</Btn></div>
      </div>
    </Dialog>}
  </div>;
}
function ResumeFlow({ manual }: { manual: () => void }) {
  const { ticket, act, busy } = useStudio();
  const { base, runner, retry, repair, format, focusComparison } = ticket.pausedFlow!;
  const approval = { base, runner, trusted: true, review: true, retryInvalid: retry === 'available',
    repair: repair === 'available', format: format === 'available', focusComparison };
  const round = ticket.rounds.at(-1)!;
  const retests = flowRetests(ticket);
  const review = round.review;
  const saved = round.tasks.filter(task => task.status === 'done').length;
  const done = review?.state === 'discussing' ? review.votes.at(-1) : review?.opinions;
  const fallback = <Btn kind="link" disabled={busy} onClick={manual}>分步处理</Btn>;
  if (retests.length) return <div className="vertical flow-retest">
    <div>
      <h2>核对补测结果</h2>
      <p>第 {round.number} 轮 · <code>{round.target!.slice(0, 9)}</code> 已重新运行 Maven。</p>
      <TestLog result={round.tests.at(-1)!}/>
    </div>
    {retests.map(entry => {
      const formatted = ticket.rounds[entry.round]?.formatted;
      const failed = entry.test.report?.cases?.filter(c => c.status === 'failed').map(caseLabel) ?? [];
      const matches = coverage(ticket).filter(row => row.proof?.names?.some(name => failed.includes(name)));
      const check = failed.length === 1 && matches.length === 1 ? matches[0] : undefined;
      return <div key={entry.key}>
        <b className="green">{formatted ? '已整理 ' + formatted.length + ' 个文件的 Java 格式' :
          check ? '标准 ' + check.criterion + ' 补测通过' : '原失败已补测通过'}</b>
        {check && <p>{check.text}</p>}
        <TestLog result={entry.test} priorRound={entry.round}/>
      </div>;
    })}
    <p className="hint">确认上述 {retests.length} 次失败已解决，允许用旧版对照{focusComparison && '（优先跑相关测试类）'}并继续由 Codex 和 Pi 评审。{retry === 'available' && '无效回复可重试一次。'}</p>
    <div className="buttons">{fallback}
      <Btn kind="primary" disabled={busy} onClick={() => act('confirmFlow', { ...approval,
        target: round.target, run: round.tests.length, failures: retests.map(f => f.key) })}>确认补测并继续</Btn>
    </div>
  </div>;
  return <div className="vertical">
    <div>
      <h2>连续执行已暂停</h2>
      {ticket.error && !ticket.error.startsWith('已停止。') && <p>{ticket.error}</p>}
    </div>
    <div>
      <b>第 {round.number} 轮 · {round.formatted ? '已整理 Java 格式' : saved + '/' + round.tasks.length + ' 项开发完成'}</b>
      <p>{done ? '已保存 ' + done.filter(Boolean).length + '/' + done.length +
        (review?.state === 'discussing' ? ' 份核对结果' : ' 份独立意见') + '，只补缺少的回复。' :
        ticket.stage === 'review' ? '保留本轮测试结果，继续对照和评审。' :
        ticket.stage === 'test' && !round.tests.length ? <>保留提交 <code>{round.target!.slice(0, 9)}</code>，在新目录重跑 <code>{testCommands[runner]}</code>{runner === 'maven' && ' 并对照旧版'}。</> :
        <>只继续未完成的工作。允许在本机运行 <code>{testCommands[runner]}</code>
          {runner === 'maven' && ' 及旧版对照'}。</>}</p>
      <p className="hint">{focusComparison && '当前版完整回归，旧版优先对照相关测试类。'}仍由 Codex 和 Pi 评审。{repair === 'available' && '可定向返修实现一次并复测。'}
        {format === 'available' && <>允许离线整理格式一次（<code>mvn -o spring-javaformat:apply</code>）。</>}
        {retry === 'available' && '无效回复可重试一次。'}中断和重试都可能计费。</p>
    </div>
    <div className="buttons">
      <Btn kind="primary" icon="play" disabled={busy}
        onClick={() => act('resumeFlow', approval)}>继续执行</Btn>
      {fallback}
    </div>
  </div>;
}

export function Workflow({ back }: { back: () => void }) {
  const { ticket, act, busy } = useStudio();
  const { job, stage } = ticket;
  const last = ticket.events.at(-1);
  const [manualVersion, setManual] = useState<number>();
  if (job?.flow) {
    const round = ticket.rounds.at(-1)!;
    return <div className="workflow">
      <div className="running">
        <Loading text={jobNames[job.kind]}/>
        <Btn small disabled={busy} onClick={() => act('cancel', { jobId: job.id })}>停止</Btn>
      </div>
      <h2>连续执行中</h2>
      <LiveTest/>
      <p>第 {round.number} 轮 · {round.formatted ? '已整理 ' + round.formatted.length + ' 个文件的 Java 格式' :
        round.tasks.filter(task => task.status === 'done').length + '/' + round.tasks.length + ' 项开发完成'}</p>
      {!ticket.liveTest && last && last.title !== jobNames[job.kind] && last.actor !== '我' && <p>{last.title}</p>}
      <p className="hint">可离开本页。保持本机服务运行即可。</p>
    </div>;
  }
  const paused = canContinueFlow(ticket);
  if (paused && manualVersion !== ticket.version) return <div className="workflow">
    <ResumeFlow manual={() => setManual(ticket.version)}/>
  </div>;
  return <div className="workflow">
    {paused && <Btn kind="link" onClick={() => setManual(undefined)}>返回连续执行</Btn>}
    {last?.title === '连续执行暂停' && <Callout tone="warn">{last.detail}</Callout>}
    {job && <div className="running">
      <Loading text={jobNames[job.kind]}/>{job.kind !== 'apply' && <Btn small disabled={busy} onClick={() => act('cancel', { jobId: job.id })}>停止</Btn>}
    </div>}
    <LiveTest/>
    {ticket.error && <Callout tone="error">{ticket.error}
      {['DIRTY', 'INVALID_WORKTREE', 'GIT_ERROR'].includes(ticket.errorCode ?? '') && ['test', 'review', 'accept'].includes(stage) &&
        <p>如果验证目录有变化，可以保留原目录，从同一版本
          <Btn kind="link" small disabled={busy} onClick={() => act('refresh', { target: ticket.rounds.at(-1)!.target })}>新建验证目录</Btn>。</p>}
    </Callout>}
    {stage === 'clarify' ? <Clarify key={ticket.events.filter(e => e.title === '提出需求草案，等待你确认').length}/> :
      stage === 'develop' ? <Development/> : stage === 'test' ? <TestStep
        key={ticket.rounds.at(-1)?.directory + ':' + ticket.rounds.at(-1)?.tests.length} back={back}/> :
        stage === 'review' ? <ReviewGroup back={back}/> : <Delivery back={back}/>}
  </div>;
}
