import { useMemo, useState } from 'react';
import { failedImplementation, filename, focusedRepair, formattingRepair, pairTasks, suggestPair, suggestSplit } from '../../shared/studio-assignment';
import { precedingSpec } from '../../shared/studio-specs';
import { developmentHandoff } from '../../shared/studio-handoff';
import { batchSummary, developmentBatch, inputsReady, previewPlan, taskInputs } from '../../shared/studio-inputs';
import { coverage, testCommands } from '../../shared/studio-checks';
import { agreedItems, canVerifyExisting, workerNames, type AgentStatus, type DevelopmentTask, type TaskPlan, type Worker, type Review, type Round } from '../../shared/studio';
import { type Catalog } from './api';
import { BindRepo } from './board';
import { Icon } from './icons';
import { Avatar, Btn, Callout, CopyPath, Dialog, Loading, WorkerSelect, useData, useStudio } from './ui';
import { ReviewResult } from './review';
import { useDraft } from './drafts';
import { PlanImpact, ImpactList, useSpecs } from './specifications';
import { CheckChoices, PlanPreview } from './plan-preview';

function FileField({ files, set, paths, n, readOnly = false, limited }: {
  files: string[]; set: (files: string[]) => void; paths: string[]; n?: number; readOnly?: boolean; limited?: boolean;
}) {
  const [value, type] = useState('');
  const [show, focus] = useState(false);
  const term = value.trim().replaceAll('\\', '/');
  const suggestions = paths.filter(p => (!term || p.toLowerCase().includes(term.toLowerCase())) && !files.includes(p)).slice(0, 8);
  const exact = paths.includes(term);
  const canAdd = term && !files.includes(term) && (exact || !readOnly || limited);
  const candidate = exact ? term : suggestions[0] ?? (canAdd ? term : undefined);
  const add = (text: string) => {
    type(''); focus(false);
    if (text && !files.includes(text)) set([...files, text]);
  };
  const title = n === undefined ? '核验文件' : readOnly ? '参考文件' : '要修改的文件';
  const id = n === undefined ? 'verify-files' : 'files-' + n + readOnly;
  return <div className="field file-input">
    <label htmlFor={id}>{title}{readOnly && <span className="optional">本轮起点 · 只读</span>}</label>
    {files.length > 0 && <div className="chips">{files.map(path => <span key={path} className="file-tag">
      <Icon name="file" size={14}/>{path}<button type="button" aria-label={'移除 ' + path} onClick={() => set(files.filter(p => p !== path))}><Icon name="close" size={14}/></button>
    </span>)}</div>}
    <div className="combo">
      <div className="suggest">
        <input placeholder={readOnly ? '搜索已有文件' : '搜索文件，或输入完整路径新建'} value={value} id={id}
          autoComplete="off" aria-label={n === undefined ? title : title + ' ' + (n + 1)} onChange={e => { type(e.target.value); focus(true); }}
          onFocus={() => focus(true)} onBlur={() => focus(false)} onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Escape') focus(false);
            if (e.key === 'Enter') {
              e.preventDefault();
              if (term && candidate) add(candidate);
            }
          }}/>
        {show && (suggestions.length > 0 || term) && <div className="suggestions">
          {suggestions.map(p => <button type="button" key={p} className={term && p === candidate ? 'matched' : ''}
            onMouseDown={e => e.preventDefault()} onClick={() => add(p)}>
            <Icon name="file" size={15}/>{p}</button>)}
          {canAdd && !exact && <button type="button" className={candidate === term ? 'matched' : ''}
            onMouseDown={e => e.preventDefault()} onClick={() => add(term)}>
            <Icon name="plus" size={15}/>{readOnly ? '添加' : '新建'} {term}</button>}
          {readOnly && !limited && !suggestions.length && <p className="hint">请选择已有文件</p>}
        </div>}
      </div>
      <Btn type="button" icon="plus" aria-label={exact || readOnly ? '添加文件' : '新建文件'}
        disabled={!canAdd} onClick={() => add(term)}>{canAdd && !exact && !readOnly ? '新建' : null}</Btn>
    </div>
  </div>;
}

function PeerFiles({ tasks, index, set }: { tasks: TaskPlan[]; index: number; set: (paths: string[]) => void }) {
  const selected = tasks[index].inputs ?? [];
  const choices = tasks.flatMap((task, i) => i === index ? [] : task.files.map(path => ({ path, from: i })));
  if (!choices.length) return null;
  return <details className="peer-files">
    <summary>参考本轮结果</summary>
    <p className="hint">等对方完成后再开始，只读参考勾选的文件。</p>
    {choices.map(({ path, from }) => <label key={from + ':' + path}>
      <input type="checkbox" aria-label={'参考任务 ' + (from + 1) + ' 的 ' + path} checked={selected.includes(path)}
        onChange={e => set(e.target.checked ? [...selected, path] : selected.filter(p => p !== path))}/>
      <span>任务 {from + 1} · {tasks[from].title || workerNames[tasks[from].worker]}</span>
      <code>{path}</code>
    </label>)}
  </details>;
}

function missingAgent(tasks: TaskPlan[], indexes: number[], agents: AgentStatus) {
  for (const index of indexes) {
    const worker = tasks[index].worker;
    if (worker !== 'manual' && !agents[worker]) return '任务 ' + (index + 1) + ' 的 ' + workerNames[worker] + ' 未配置。';
  }
}

function Plan() {
  const { ticket, board, act, busy } = useStudio();
  const { agents } = board;
  const round = ticket.rounds.at(-1)!;
  const files = useData<Catalog>('/issues/' + ticket.id + '/files');
  function available(index: number): Worker {
    return (index % 2 === 0 && agents.codex) || (agents.codex && !agents.pi) ? 'codex' : agents.pi ? 'pi' : 'manual';
  }
  const blank = (i: number): TaskPlan => ({ title: i ? '' : ticket.title, instructions: '', files: [], context: [], worker: available(i) });
  const catalog = files.value;
  const previous = ticket.rounds.at(-2);
  const repair = previous?.target && previous.target === round.parent && previous.revision === round.revision;
  const format = useMemo(() => {
    if (!repair || !previous || !catalog || catalog.base !== previous.target || ticket.suggestions?.length) return;
    const task = formattingRepair(previous);
    if (task && round.reason === task.instructions && task.files.every(path => catalog.paths.includes(path))) return task;
  }, [repair, previous, catalog, round.reason, ticket.suggestions]);
  const draft = useDraft<{ tasks: TaskPlan[]; base?: string }>(ticket.id + ':plan:' + round.number, {
    tasks: ticket.suggestions?.length ? ticket.suggestions : [format ?? blank(0)],
  });
  const changes = useMemo(() => coverage(ticket).filter(row => !row.regression), [ticket]);
  const local = useMemo(() => {
    if (!catalog || catalog.limited || draft.dirty || round.reason || ticket.suggestions?.length) return;
    const request = [ticket.title, ticket.brief, ticket.goal, ticket.scope].join('\n');
    return suggestSplit(catalog.paths, request, changes, available(0), available(1));
  }, [catalog, draft.dirty, round.reason, ticket, changes, agents.codex, agents.pi]);
  const items = local ?? draft.value.tasks;
  const planBase = draft.value.base ?? round.planBase;
  const set = (tasks: TaskPlan[]) => draft.edit({ tasks,
    base: !round.planBase && tasks.some(t => t.files.length || t.context?.length || t.inputs?.length)
      ? planBase ?? catalog?.base : undefined });
  const reuse = repair && !draft.dirty && !ticket.suggestions?.length && previous.tasks.length ? () => {
    // Copy only the editable assignment. Never reuse directories, job state
    // or a prior authorization, even if the same files are involved.
    set(previous.tasks.map(({ title, files, context, inputs, instructions, worker, checks }) => ({
      title, files, context, inputs, instructions, worker, checks,
    })));
  } : undefined;
  const submit = async (kind: 'savePlan' | 'develop' | 'startFlow') => {
    const approval = kind === 'startFlow' ? { runner, trusted: true, review: true, retryInvalid: true,
      repair: runner === 'maven', format: runner === 'maven' } : {};
    if (await act(kind, { tasks: items, base: round.parent || files.value?.base, ...approval },
      kind === 'savePlan' ? '分工已保存到开发文档' : undefined)) draft.reset();
  };
  const [planning, ask] = useState(false);
  const [baseline, select] = useState<string[]>();
  const [planner, agent] = useState<Worker>(available(0));
  const locked = !!ticket.job || busy || draft.conflict;
  const edit = (index: number, change: Partial<TaskPlan>) => set(items.map((item, n) => n === index ? { ...item, ...change } : item));
  const newCriteria = changes.map(row => row.criterion);
  const plan = previewPlan(items, newCriteria);
  const { batch, problem } = plan;
  const ok = !problem && items.every(t => t.files.length && t.title.trim());
  const [view, changeView] = useState<'edit' | 'preview'>();
  const showPlan = ok && !draft.conflict && !!files.value &&
    (view ? view === 'preview' : !!local || (!!round.planBase && items.length > 1 && !draft.dirty));
  const moved = !!planBase && !!catalog && catalog.base !== planBase;
  const runner = catalog?.suggestedRunner;
  const offer = showPlan && !moved && runner && agents.codex && agents.pi && items.every(item => item.worker !== 'manual');
  const [approved, approve] = useState<string>();
  const permission = [ticket.id, ticket.version, catalog?.base, runner].join(':');
  const continuous = offer && approved === permission;
  const unavailable = missingAgent(items, batch, agents);
  const manual = batch.length > 0 && batch.every(i => items[i].worker === 'manual');
  const label = manual ? '创建工作目录' : items.some(t => t.inputs?.length) ? '按分工开发' :
    items.length === 1 ? '开始开发' : '开始并行开发';
  const paths = files.value?.paths ?? [];
  const specs = useSpecs(true);
  const prior = specs.value && precedingSpec(specs.value, ticket);
  const first = items[0];
  const canPair = catalog && !catalog.limited && !repair && items.length === 1 && !ticket.suggestions?.length &&
    first.files.length <= 1 && !first.inputs?.length && !first.context?.length;
  const selected = first.files[0];
  const request = ticket.title + ' ' + ticket.brief;
  const pair = useMemo(() => canPair && suggestPair(catalog.paths, prior?.files ?? [], request, selected),
    [canPair, catalog, prior, request, selected]);
  const part = previous?.tests.at(-1)?.report?.failed ? 'code' :
    previous?.comparisons?.at(-1)?.cases.some(c => c.status === 'same') ? 'test' : undefined;
  const fix = reuse && previous && part && !catalog?.limited && (focusedRepair(previous.tasks, paths, part) ??
    (part === 'code' && failedImplementation(ticket, paths)));
  const [preview, remember] = useState<{ before: TaskPlan[]; after: TaskPlan[] }>();
  const fill = (tasks: TaskPlan[]) => {
    remember({ before: items, after: tasks });
    set(tasks);
  };
  const canVerify = canVerifyExisting(ticket);
  const direct = !round.reason && !local && !pair && !fix && !ticket.suggestions?.length && !draft.dirty && (agents.codex || agents.pi);
  const propose = async () => {
    if (await act('plan', { worker: planner, includePaths: true, base: files.value?.base })) ask(false);
  };
  const plannerSelect = <WorkerSelect name="负责分工的 Agent" manual={false} value={planner} set={agent}/>;
  const sharing = '调用一次 Agent，发送需求、返修意见和最多 600 个文件名，不读取文件内容。';
  if (!catalog && !files.error) return <p role="status">正在核对项目文件…</p>;
  if (canVerify && baseline && catalog) return <div className="vertical plan">
    <div className="row spread"><h2>核验已有功能</h2>
      <Btn kind="link" small disabled={locked} onClick={() => select(undefined)}>返回开发分工</Btn></div>
    <p>选择实现和测试文件。工作台从提交 <code>{catalog.base.slice(0, 9)}</code> 准备独立副本，不改动原项目。</p>
    {(!!ticket.suggestions?.length || draft.dirty) && <p className="hint">准备好测试后，将清除未执行的开发分工。现在返回仍可继续编辑。</p>}
    {catalog.dirty && <Callout tone="warn">本次不含未提交的改动。</Callout>}
    <fieldset disabled={locked}>
      <FileField readOnly files={baseline} set={select} paths={paths} limited={catalog.limited}/>
    </fieldset>
    <div className="action-end">
      <span className="hint">只准备代码，运行测试和评审需要另行确认。</span>
      <Btn kind="primary" end="arrow" disabled={locked || !baseline.length || baseline.length > 16}
        onClick={() => act('baseline', { base: catalog.base, files: baseline })}>准备测试</Btn>
    </div>
    {baseline.length > 16 && <Callout tone="warn">请将核验范围缩小到 16 个文件以内。</Callout>}
    {ticket.errorCode === 'BASE_MOVED' && <Btn onClick={files.retry}>刷新项目提交</Btn>}
  </div>;
  if (ticket.previous && !ticket.base && !catalog && !files.error) return <Loading text="正在核对上次交付"/>;
  if (ticket.previous && catalog?.continuation && catalog.continuation !== 'included') {
    const missing = catalog.continuation === 'unavailable';
    const target = ticket.previous.target;
    return <div className="vertical">
      <div><h2>从哪个版本继续？</h2>
        <p>{missing ? '暂时无法核对上次交付。请检查本机工作副本，或从原项目继续。' :
          '项目最新提交与上次交付的文件不同。如果刚刚应用了改动，还没提交，可以直接从上次交付继续。'}</p>
      </div>
      {!missing && <div className="row spread">
        <div><h3>上次交付 · {target.slice(0, 9)}</h3><p>先在独立目录开发，写回前请合入上次交付。</p></div>
        <Btn kind="primary" disabled={locked} onClick={() => act('chooseStart', { from: 'delivery', base: target })}>从上次交付继续</Btn>
      </div>}
      <div className="row spread">
        <div><h3>原项目 · {catalog.base.slice(0, 9)}</h3><p>只使用已提交的内容，未提交的修改留在原处。</p></div>
        <Btn disabled={locked} onClick={() => act('chooseStart', { from: 'project', base: catalog.base })}>从原项目开始</Btn>
      </div>
      <div><Btn kind="link" small disabled={locked} onClick={files.retry}>已在项目中提交，重新检查</Btn></div>
    </div>;
  }
  return <div className="vertical plan">
    {!showPlan && <><div><div className="row spread">
      <h2>{round.reason && !canVerify ? '安排下一轮开发' : '分配开发任务'}</h2>
      {direct ? <div className="buttons">{plannerSelect}
        <Btn icon="spark" kind="soft" disabled={locked || !files.value} onClick={propose}>生成计划</Btn>
      </div> : (agents.codex || agents.pi) && <Btn icon="spark" small kind={pair || fix ? 'link' : 'soft'} disabled={locked || !files.value}
        onClick={() => ask(true)}>{pair || fix ? '请 Agent 分工' : '帮我分工'}</Btn>}
    </div>
      <p>{direct ? sharing : repair ? '从上轮合并的代码继续，只保留需要返修的任务。' : !pair && '每个任务使用独立的工作目录。同一文件只交给一个任务修改。'}
        {canVerify && <Btn small kind="link" disabled={locked || !catalog} onClick={() => select([])}>核验已有功能</Btn>}
        {reuse && <Btn small kind="link" disabled={locked || !files.value} onClick={reuse}>沿用上轮分工</Btn>}
      </p></div>
    {pair && <div className="row spread assignment-tip">
      <div><b>{filename(pair.code)} + {filename(pair.test)}</b>
        <p>{{ delivery: '上次交付', name: '同名文件', request: '需求中提到的文件' }[pair.source]} · {workerNames[first.worker]} 实现，{workerNames[available(1)]} 测试，互相只读参考起点文件。</p></div>
      <Btn small kind="soft" disabled={locked} onClick={() => fill(pairTasks(pair, first, available(1)))}>带入分工</Btn>
    </div>}
    {fix && <div className="row spread assignment-tip">
      <div><b>{workerNames[fix.worker]} · {filename(fix.files[0])}</b>
        <p>{fix.checks && '标准 ' + fix.checks[0] + ' 未通过。'}只读参考 {filename(fix.context![0])}，保留其他任务的改动。</p></div>
      <Btn small kind="soft" disabled={locked} onClick={() => fill([fix])}>{part === 'code' ? '只修实现' : '只补测试'}</Btn>
    </div>}
    {preview?.after === items && <div className="row spread">
      <span className="hint">分工已带入，可调整后再开始。</span>
      <Btn small kind="link" disabled={locked} onClick={() => set(preview.before)}>撤销带入</Btn>
    </div>}
    {planning && <Dialog title="拆分开发任务" onClose={() => ask(false)}>
      <div className="vertical">
        <p>{sharing}生成后先看计划，确认才开始开发。</p>
        {draft.dirty && <p>当前修改仍会保留，可以在生成后选择使用新计划。</p>}
        {plannerSelect}
        <div className="buttons"><Btn onClick={() => ask(false)}>取消</Btn><Btn kind="primary" disabled={locked || !files.value}
          onClick={propose}>生成分工</Btn></div>
      </div>
    </Dialog>}
    {draft.conflict && <Callout tone="warn">已保存的分工有更新。请先复制需要保留的修改。
      <Btn small kind="link" onClick={draft.reset}>使用已保存的版本</Btn></Callout>}</>}
    {draft.ephemeral && <Callout tone="warn">浏览器无法保留临时输入，请在刷新前保存分工。</Callout>}
    {files.error && <Callout tone="warn">{files.error} <Btn small onClick={files.retry}>重试</Btn></Callout>}
    {files.value?.dirty && !ticket.base && <Callout tone="warn">项目有未提交的改动。本次只使用最近一次提交，未提交的内容会留在原处。</Callout>}
    {files.value?.limited && <Callout>只列出前 10,000 个文件。也可以输入完整的仓库相对路径。</Callout>}
    {showPlan ? <PlanPreview tasks={items} criteria={ticket.criteria} plan={plan} catalog={files.value!}
      disabled={locked} local={!!local} retained={ticket.criteria.length - changes.length}
      baseline={canVerify ? () => select([]) : undefined} edit={() => { approve(undefined); changeView('edit'); }}/> :
    <fieldset className="vertical" disabled={locked || !files.value}>
    {items.map((task, i) => <section className="task-editor" key={i}>
      <div className="row spread">
        <h3><span className="task-index">{i + 1}</span>开发任务</h3>
        <div className="row">
          <WorkerSelect name={'执行者 ' + (i + 1)} value={task.worker} set={worker => edit(i, { worker })}/>
          {items.length > 1 && <Btn icon="close" aria-label={'删除任务 ' + (i + 1)} kind="quiet" small onClick={() => set(items.filter((_, n) => n !== i))}/>}
        </div>
      </div>
      <input placeholder="任务名称，例如实现运费计算" aria-label={'任务名称 ' + (i + 1)} value={task.title} maxLength={160} onChange={e => edit(i, { title: e.target.value })}/>
      <FileField files={task.files} set={files => edit(i, { files })} paths={paths} n={i} limited={files.value?.limited}/>
      <div className="task-options">
        <details>
          <summary>任务说明与参考文件{task.context?.length ? ' · 起点 ' + task.context.join('、') : ''}</summary>
          <textarea rows={2} placeholder="补充实现约定、接口或要注意的地方" aria-label={'任务说明 ' + (i + 1)}
            value={task.instructions} onChange={e => edit(i, { instructions: e.target.value })}/>
          <FileField files={task.context ?? []} set={context => edit(i, { context })} paths={paths} n={i} readOnly limited={files.value?.limited}/>
        </details>
        <PeerFiles tasks={items} index={i} set={inputs => edit(i, { inputs })}/>
        <CheckChoices task={task} index={i} criteria={ticket.criteria} newCriteria={newCriteria} set={checks => edit(i, { checks })}/>
      </div>
      {!!task.inputs?.length && <div className="chips">
        {taskInputs(items, task).map(({ from, path }) => <span key={path} className="file-tag peer-tag">
          {from < 0 ? '缺少来源' : '等任务 ' + (from + 1)} · {path}
          {from < 0 && paths.includes(path) && <Btn kind="link" small aria-label={'改用起点的 ' + path} onClick={() => edit(i, {
            inputs: task.inputs!.filter(p => p !== path), context: [...new Set([...task.context ?? [], path])],
          })}>改用起点文件</Btn>}
          <button type="button" aria-label={'取消参考 ' + path} onClick={() => edit(i, { inputs: task.inputs!.filter(p => p !== path) })}>
            <Icon name="close" size={14}/>
          </button>
        </span>)}
      </div>}
    </section>)}
    {items.length < 4 && <Btn className="dashed" icon="plus" onClick={() => set([...items, blank(items.length)])}>添加任务</Btn>}
    </fieldset>}
    {moved && <Callout tone="warn">分工起点 {planBase.slice(0, 9)} 已变化。请核对文件，确认后按 {catalog.base.slice(0, 9)} 保存分工。</Callout>}
    {ticket.errorCode === 'BASE_MOVED' && !moved && <Btn small onClick={files.retry}>刷新项目提交</Btn>}
    <PlanImpact files={items.flatMap(item => item.files)} specs={specs}/>
    {offer && runner && <div className="flow-option">
      <label className="check">
        <input type="checkbox" aria-describedby="flow-scope" disabled={locked} checked={!!continuous}
          onChange={e => approve(e.target.checked ? permission : undefined)}/>
        <b>连续执行到待交付</b>
      </label>
      <p className="hint" id="flow-scope">允许在独立副本合并并运行 <code>{testCommands[runner]}</code>
        {runner === 'maven' && '，用旧版验证新增用例'}，再将需求、差异和测试摘要交给 Codex 和 Pi 评审。</p>
      {continuous && <>
        {runner === 'maven' && <p className="hint">失败时可离线整理格式（<code>mvn -o spring-javaformat:apply</code>），
          或按单项断言只修实现。各限一次，复测后由你核对。</p>}
        <p className="hint">会执行项目代码，可能下载依赖。含一次无效回复重试，最多调用 {items.length + (runner === 'maven' ? 6 : 5)} 次。交付与写回由你确认。</p>
      </>}
    </div>}
    <div className="action-end">
      {problem || unavailable ? <p role="alert" className="field-error">{problem || unavailable + '请更换执行者或手动接手。'}</p> : <p className="hint">
        {!showPlan && batchSummary(items, batch)}{(round.parent || files.value?.base) && <>{!showPlan && ' · '}起点 <code>{(round.parent || files.value?.base)?.slice(0, 9)}</code></>}
        <br/>{manual ? batch.length < items.length ? '收集改动后，由你确认是否继续。' : '供你或其他 Agent 接手。' :
          '会发送需求、分工和所选文件，可能产生费用。'}
      </p>}
      <div className="buttons">
      {!showPlan && ok && <Btn disabled={locked || !files.value} onClick={() => changeView('preview')}>预览计划</Btn>}
      {(!showPlan || local || draft.dirty || moved) && <Btn kind={moved ? 'soft' : 'quiet'} disabled={locked || !ok || !files.value}
        onClick={() => submit('savePlan')}>{moved ? '确认新起点' : '保存分工'}</Btn>}
      <Btn kind="primary" icon="play" disabled={locked || !ok || moved || !!unavailable || !files.value}
        onClick={() => submit(continuous ? 'startFlow' : 'develop')}>{continuous ? '连续执行' : showPlan ? '按计划开始' : label}</Btn>
      </div>
    </div>
  </div>;
}
function Assigned({ task, index }: {task: DevelopmentTask; index: number}) {
  const { act, busy, ticket, copy, board } = useStudio();
  const [worker, set] = useState<Worker>(task.worker);
  const [instructions, edit] = useState(task.instructions);
  const locked = busy || !!ticket.job;
  const external = task.status === 'manual';
  const tasks = ticket.rounds.at(-1)!.tasks;
  const refs = taskInputs(tasks, task);
  const waiting = task.status === 'waiting';
  const ready = waiting && inputsReady(tasks, task);
  const pending = [...new Set(refs.filter(r => !tasks[r.from].commit).map(r => r.from + 1))];
  return <div className="task-editor assigned">
    <div className="row spread">
      <div className="row">
        <Avatar worker={task.worker} size={29}/>
        <div><h3><span className="task-index">{index + 1}</span>{task.title}</h3><div className="muted">{workerNames[task.worker]}</div></div>
      </div>
      {task.status === 'done' ? <span className="state-tag"><Icon name="checked" size={15}/>已完成</span> :
        task.status === 'running' ? <Loading text="开发中"/> :
        <span className="tag">{external ? '等待接手' : ready ? '已就绪' : waiting ? '等待任务 ' + pending.join('、') : '需要处理'}</span>}
    </div>
    <div className="chips">{task.files.map(file => <span className="file-tag" key={file}>{file}</span>)}</div>
    {!!task.checks?.length && <p className="hint">负责标准 {task.checks.join('、')}</p>}
    {!!refs.length && <p className="hint">只读参考 {refs.map(({ from, path }) => '任务 ' + (from + 1) + ' 的 ' + path).join('、')}</p>}
    {!!task.context?.length && <p className="hint">起点参考 {task.context.join('、')}</p>}
    {task.summary && <p>{task.summary}</p>}
    {task.error && <Callout tone="error">{task.error}</Callout>}
    {task.directory && (external || task.status === 'error' ?
      <><p>在这个目录中完成修改，然后收集文件。</p><CopyPath value={task.directory}/>
        <div className="buttons">
          <Btn small icon="copy" disabled={locked} onClick={() => copy(developmentHandoff(ticket, task), '已复制给接手 Agent 的任务和进度')}>复制任务</Btn>
          <Btn small kind="primary" disabled={locked} onClick={() => act('collect', { index })}>收集改动</Btn>
        </div></> : <details><summary>独立工作目录 {task.commit?.slice(0, 8)}</summary><CopyPath value={task.directory}/></details>)}
    {(external || task.status === 'error' || (ready && !locked)) && <details open={task.status === 'error'}>
      <summary>{ready ? '单独执行或更换执行者' : '更换执行者或重试'}</summary>
      <div className="vertical">
        <WorkerSelect name="新的执行者" value={worker} set={set}/>
        <textarea aria-label="重试说明" rows={2} value={instructions} placeholder="补充说明" onChange={e => edit(e.target.value)}/>
        {worker !== 'manual' && <p className="hint">仅为这项任务新建目录，向 {workerNames[worker]} 发送需求、分工和已选文件，可能产生费用。保留已有目录和其他任务的结果。</p>}
        <Btn disabled={locked || (worker !== 'manual' && !board.agents[worker])} icon="reload" onClick={() => act('develop', { index, worker, instructions })}>
          {worker === 'manual' ? '改为手动接手' : ready ? '只执行此任务' : '重新执行此任务'}</Btn>
      </div>
    </details>}
  </div>;
}
function RoundReason({ round, rounds }: { round: Round; rounds: Round[] }) {
  const { number, reason, parent, revision } = round;
  if (!reason) return null;
  // Replanning can leave several rounds between the review and today's tasks.
  // Match the original decision, never count lines inside a multiline finding.
  const review = rounds.find(r => r.target === parent && r.revision === revision && r.review?.state === 'changes')?.review;
  const agreed = review ? agreedItems(review) : [];
  const items = agreed.join('\n') === reason ? agreed : [];
  if (items.length < 2 && reason.length <= 140 && !reason.includes('\n')) {
    return <Callout tone="warn"><b>第 {number} 轮需要处理</b><p>{reason}</p></Callout>;
  }
  return <Callout tone="warn">
    <details className="repair-notes">
      <summary>第 {number} 轮 · {items.length ? items.length + ' 条返修意见' : '查看完整说明'}</summary>
      {items.length ? items.map(item => <p key={item}>{item}</p>) : <p>{reason}</p>}
    </details>
    <p>{items[0] ?? reason}</p>
  </Callout>;
}
export function Development() {
  const { project, ticket, busy, act, board } = useStudio();
  const [replan, show] = useState(false);
  const [reason, write] = useState('');
  const round = ticket.rounds.at(-1)!;
  const count = round.tasks.filter(t => t.status === 'done').length;
  const batch = ticket.job ? [] : developmentBatch(round.tasks);
  const unavailable = missingAgent(round.tasks, batch, board.agents);
  const previous: Review | undefined = ticket.rounds.at(-2)?.review;
  if (!project.repo) return <div className="vertical">
    <h2>选择代码所在的项目</h2>
    <p>需求已确认。先关联本机目录，再分配开发任务。</p><BindRepo/>
  </div>;
  return <div className="vertical">
    {round.reason && canVerifyExisting(ticket) ? <details><summary>查看需求变更原因</summary><p>{round.reason}</p></details> :
      <RoundReason key={round.number} round={round} rounds={ticket.rounds}/>}
    {previous && <details><summary>查看上一轮的评审和讨论</summary><ReviewResult review={previous}/></details>}
    {!round.tasks.length ? <Plan key={round.number + ':' + ticket.base + ':' + ticket.events.filter(e => e.title === '提出开发分工').length}/> : <>
      <div className="row spread">
        <h2>开发任务 <span className="title-count">{count}/{round.tasks.length}</span></h2>
        {batch.length > 0 && <Btn kind="primary" icon="play" disabled={busy || !!unavailable} onClick={() => act('develop', { resume: true })}>继续开发</Btn>}
        {count === round.tasks.length && <Btn kind="primary" icon="branch" disabled={busy || !!ticket.job} onClick={() => act('integrate')}>合并改动</Btn>}
      </div>
      {batch.length > 0 && (unavailable ?
        <Callout tone="warn">{unavailable}请在已就绪的任务中更换执行者，或先单独执行一项。</Callout> :
        <p className="hint">{batchSummary(round.tasks, batch)}{batch.some(i => round.tasks[i].worker !== 'manual') &&
          '。会发送需求、分工和已选文件，可能产生费用。'}</p>)}
      {count === round.tasks.length && !ticket.job && <p>合并到独立目录，准备运行测试。原项目不会被修改。</p>}
      <ImpactList planned items={ticket.impacts}/>
      {round.tasks.map((t, i) => <Assigned task={t} index={i} key={i + t.worker}/>)}
      <div className="row"><Btn kind="quiet" disabled={busy || !!ticket.job} onClick={() => show(true)}>重新分工</Btn></div>
      {replan && <Dialog title="重新分工" onClose={() => show(false)}>
        <form className="form vertical" onSubmit={async e => {
          e.preventDefault();
          if (await act('replan', { reason })) { show(false); write(''); }
        }}>
          <p>沿用已确认的需求，从本轮起点重新安排任务。现有工作目录和记录都会保留，本轮尚未合并的代码不会自动带过去。</p>
          <label className="field">调整原因
            <textarea data-focus value={reason} required maxLength={2000} rows={3} placeholder="例如需要增加文件，或重新划分任务"
              onChange={e => write(e.target.value)}/></label>
          <div className="buttons"><Btn onClick={() => show(false)}>取消</Btn>
            <Btn type="submit" kind="primary" disabled={busy || !!ticket.job || !reason.trim()}>调整分工</Btn></div>
        </form>
      </Dialog>}
    </>}
  </div>;
}
