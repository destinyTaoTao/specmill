import { useState } from 'react';
import { attentionLabels, priorities, stages, ticketKey, workerNames, type Priority, type Project, type Stage, type TicketSummary } from '../../shared/studio';
import { ago, stamp } from './api';
import { Icon } from './icons';
import { ExampleButton } from './onboarding';
import { ProjectRules, useEdition } from './specifications';
import type { ProjectComparison } from '../../shared/studio-specs';
import { preference, remember } from './drafts';
import { Avatar, Blank, Btn, Callout, Circle, CopyPath, DirectoryField, Menu, People, Rank, useData, useStudio } from './ui';

const columns: Stage[] = ['clarify', 'develop', 'test', 'review', 'done'];
const names: Record<Stage, string> = {
  clarify: '待澄清', develop: '开发中', test: '待测试', review: '评审与交付', accept: '待交付', done: '已完成',
};
function details(item: TicketSummary) {
  if (item.job) return 'working';
  if (item.attention === 'blocked' || item.error) return 'problem';
  if (item.stage === 'done') return 'success';
  if (item.stage === 'accept') return 'ready';
  return '';
}
function Card({ item }: { item: TicketSummary }) {
  const { go, route } = useStudio();
  return <button className="task-card" onClick={() => go(route.view, item.id)}>
    <div className="row spread">
      <span className="mono number">{ticketKey(item.number)}</span>
      <Rank value={item.priority}/>
    </div>
    <h3>{item.title}</h3>
    <div className={'next-line ' + details(item)}>
      {item.job ? <span className="spinner"/> : <Icon name={item.error ? 'warning' : item.stage === 'done' ? 'checked' : 'arrow'} size={14}/>}
      {item.next}
    </div>
    <div className="meta">
      {item.progress ? <span className="row" title="已完成的开发任务"><Icon name="tasks" size={14}/>{item.progress}</span> :
        item.planned ? <span title="建议的执行者">待分配</span> : item.criteriaCount > 0 &&
          <span className="row" title="验收标准"><Icon name="tasks" size={14}/>{item.criteriaCount} 条</span>}
      <time title={stamp(item.updatedAt)}>{ago(item.updatedAt)}</time>
      <People workers={item.workers}/>
    </div>
  </button>;
}
function List({ items, docs = false }: {items: TicketSummary[]; docs?: boolean}) {
  const { go, route } = useStudio();
  return <div className={'issue-list' + (docs ? ' doc-list' : '')}>
    <div className="list-row labels">
      <span>{docs ? '需求文档' : '需求'}</span><span>阶段</span><span>{docs ? '最近记录' : '下一步'}</span>
      <span>{docs ? '交接文档' : '参与者'}</span><span>最后更新</span>
    </div>
    {items.map(item => <button className="list-row" key={item.id} onClick={() => go(route.view, item.id, docs ? 'docs' : 'work')}>
      <span className="item-title">
        {docs ? <Icon name="file" size={18}/> : <Rank value={item.priority}/>}
        <span className="mono number">{ticketKey(item.number)}</span><b className="ellipsis">{item.title}</b>
      </span>
      <Circle stage={item.stage}/>
      <span className={'next-line ' + details(item)}>{item.job && <span className="spinner"/>}<span className="ellipsis">{docs ? item.last : item.next}</span></span>
      {docs ? <span className="file-tag"><Icon name="file" size={15}/>NEXT.md</span> :
        item.planned ? <span className="muted">待分配</span> : item.workers.length ? <People workers={item.workers}/> : <span className="muted">未分配</span>}
      <time title={stamp(item.updatedAt)}>{ago(item.updatedAt)}</time>
    </button>)}
  </div>;
}
function BoardView({ items }: {items: TicketSummary[]}) {
  const { modal } = useStudio();
  return <div className="columns">
    {columns.map(stage => {
      const group = items.filter(t => t.stage === stage || (t.stage === 'accept' && stage === 'review'));
      return <section className={'lane s-' + stage} key={stage} aria-label={names[stage]}>
        <div className="lane-top"><Circle stage={stage} label={false}/><h2>{names[stage]}</h2><span className="count">{group.length}</span>
          {stage === 'clarify' && <Btn icon="plus" kind="quiet" aria-label="添加待澄清需求" small onClick={() => modal('issue')}/>}
        </div>
        <div className="cards">
          {group.map(item => <Card key={item.id} item={item}/>)}
          {!group.length && <div className="empty-lane">{stage === 'clarify' ?
            <Btn icon="plus" small kind="quiet" onClick={() => modal('issue')}>添加需求</Btn> :
            ({ develop: '需求确认后进入这里', test: '合并后可以运行测试', review: '测试通过后开始评审',
              done: '确认交付后移到这里', accept: '' })[stage]}</div>}
        </div>
      </section>;
    })}
  </div>;
}
function Inbox({ items }: {items: TicketSummary[]}) {
  const { go } = useStudio();
  return <div className="inbox-groups">
    {Object.entries(attentionLabels).map(([key, label]) => {
      const group = items.filter(t => t.attention === key);
      return group.length > 0 && <section key={key} className={'inbox-' + key}>
        <h2>{label} <span className="muted">{group.length}</span></h2>
        {group.map(item => <button key={item.id} onClick={() => go('todo', item.id)}>
          <span className="mono number">{ticketKey(item.number)}</span><b>{item.title}</b>
          <span className={'next-line ' + details(item)}>{item.next}<Icon name="next" size={15}/></span>
        </button>)}
      </section>;
    })}
  </div>;
}
function Dashboard({ tasks }: { tasks: TicketSummary[] }) {
  const { route, modal, go, project, copy } = useStudio();
  const [layout, setLayout] = useState<'board' | 'list'>(() => matchMedia('(max-width: 720px)').matches ||
    preference('mode') === 'list' ? 'list' : 'board');
  const [filter, setFilter] = useState<Priority | ''>('');
  const [hideDone, hide] = useState(false);
  const isBoard = route.view === 'board';
  const mine = route.view === 'todo';
  const docs = route.view === 'documents';
  const [records, setRecords] = useState(false);
  const edition = useEdition();
  const index = useData<{path: string; comparison?: ProjectComparison}>(docs ? '/projects/' + project.id + '/handoff?edition=' + edition : '');
  const [showGuide, guide] = useState(() => !preference('guide:' + project.id));
  const active = tasks.filter(t => !t.archived);
  const visible = route.view === 'archive' ? tasks.filter(t => t.archived) :
    mine ? active.filter(t => t.attention) : active;
  const results = isBoard ? visible.filter(t => (!filter || t.priority === filter) && (!hideDone || t.stage !== 'done')) : visible;
  const order = Object.keys(priorities);
  results.sort((a, b) => (docs ? 0 : order.indexOf(a.priority) - order.indexOf(b.priority)) || b.updatedAt.localeCompare(a.updatedAt));
  const title = isBoard ? '需求看板' : docs ? '项目文档' : mine ? '待我处理' : '已归档';
  const done = active.filter(t => t.stage === 'done').length;
  const count = active.length;
  const sample = active.find(item => item.stage === 'test' && !item.error && !item.job);
  return <div className="project-page">
    <div className="page-title">
      <div>
        <h1>{title}{!isBoard && !docs && <span className="title-count">{visible.length}</span>}</h1>
        {isBoard ? <div className="overall"><span className="meter" aria-label="已完成比例"><i style={{ width: (count ? done * 100 / count : 0) + '%' }}/></span>
          <span>{count - done} 条进行中</span><i/> <span>{done} 条已完成</span></div> :
          <p>{docs ? '当前规格汇总已确认的规则。需求记录保留每一步的 Markdown。' :
            mine ? '这里列出阻塞、确认和交接事项。其他进度请查看需求看板。' : '已收起的需求可以随时恢复。'}</p>}
      </div>
      {isBoard && <div className="row controls">
        <Menu name="筛选需求" trigger={<span className={'filter-button' + (filter || hideDone ? ' on' : '')}>
          <Icon name="filter" size={15}/>{filter ? priorities[filter] + '优先级' : '筛选'}{hideDone && <i/>}</span>}>
          <span className="menu-label">优先级</span>
          <button onClick={() => setFilter('')}>全部优先级{!filter && <Icon name="check"/>}</button>
          {Object.entries(priorities).map(([value, label]) => <button key={value} aria-label={label + '优先级'} onClick={() => setFilter(value as Priority)}>
            <Rank value={value as Priority}/>{label}{filter === value && <Icon name="check"/>}</button>)}
          <hr/><button onClick={() => hide(!hideDone)}>隐藏已完成{hideDone && <Icon name="check"/>}</button>
        </Menu>
        <div className="segmented" aria-label="显示方式">
          {(['board', 'list'] as const).map(mode => <button key={mode} aria-pressed={layout === mode}
            onClick={() => { setLayout(mode); remember('mode', mode); }}><Icon name={mode} size={16}/>{mode === 'board' ? '看板' : '列表'}</button>)}
        </div>
      </div>}
    </div>
    {isBoard && project.example && showGuide && <div className="example-guide">
      <Icon name="box" size={19}/><div><b>这是你的练习项目</b>
        <span>{sample ? '已经准备好一份改动，可以从测试开始体验。' : '可以随意修改示例需求，操作不会影响你的项目。'}</span></div>
      {sample && <Btn kind="link" end="arrow" small onClick={() => go('board', sample.id)}>去测试</Btn>}
      <Btn kind="quiet" small icon="close" aria-label="收起示例提示" onClick={() => { remember('guide:' + project.id, '1'); guide(false); }}/>
    </div>}
    {docs && index.value && <div className="project-index">
      <div className="row spread"><h3>项目交接 · PROJECT.md</h3>
        <Btn kind="link" small icon="copy" onClick={() => copy(index.value!.path, '已复制项目交接文件路径')}>复制文件路径</Btn></div>
      <p>让本机 Agent 先读这份文件，了解当前规则、交付依据和下一步。</p>
    </div>}
    {docs && index.error && <Callout tone="warn">{index.error} <Btn small onClick={index.retry}>重试</Btn></Callout>}
    {docs && <div className="tabs rule-tabs">
      <button aria-pressed={!records} onClick={() => setRecords(false)}>当前规格</button>
      <button aria-pressed={records} onClick={() => setRecords(true)}>需求记录</button>
    </div>}
    {docs && !records ? <ProjectRules comparison={index.value?.comparison} refresh={index.retry}/> : !results.length ? <Blank icon={docs ? 'files' : mine ? 'inbox' : 'board'}
      title={visible.length ? '没有符合筛选条件的需求' : mine ? '暂时没有等待你的事项' : route.view === 'archive' ? '还没有归档需求' : '写下第一条需求'}>
      {visible.length ? <Btn onClick={() => { setFilter(''); hide(false); }}>清除筛选</Btn> :
        mine || route.view === 'archive' ? <Btn onClick={() => go('board')}>返回看板</Btn> :
          <><p>先描述想做的事，再和 Agent 一起拆成能执行的任务。</p><Btn icon="plus" kind="primary" onClick={() => modal('issue')}>添加第一条需求</Btn></>}
    </Blank> : mine ? <Inbox items={results}/> : isBoard && layout === 'board' ? <BoardView items={results}/> : <List items={results} docs={docs}/>}
  </div>;
}
function AgentsPage({ tasks }: { tasks: TicketSummary[] }) {
  const { board, go } = useStudio();
  const jobs = tasks.filter(t => t.job);
  const { agents } = board;
  return <div className="project-page settings-page">
    <h1>Agent</h1><p>在需求中分配任务，或把生成的 Markdown 交给外部 Agent。</p>
    <h2>运行中 <span className="title-count">{jobs.length}</span></h2>
    {jobs.length ? <div className="settings-box">{jobs.map(t => <button key={t.id} className="setting-row" onClick={() => go('agents', t.id)}>
      <span className="spinner"/><b>{t.title}</b><span>{t.next}</span><Icon name="next"/></button>)}</div> :
      <div className="settings-box"><div className="setting-row subtle">暂无运行中的任务</div></div>}
    <h2>本机执行方式</h2>
    <div className="settings-box">
      {(['codex', 'pi', 'manual'] as const).map(w => {
        const ready = w === 'manual' || agents[w];
        return <div className="setting-row" key={w}><Avatar worker={w} size={36}/><div>
          <h3>{workerNames[w]}</h3><p>{w === 'manual' ? '使用独立工作目录和交接文档，可交给任意编辑器或其他 Agent。' :
            w === 'codex' ? '使用本机 Codex CLI 的登录和默认模型。' :
              agents.model || '为 Pi 指定服务商和模型后重启工作台。'}</p>
        </div><span className={ready ? 'state-tag' : 'tag'}>{ready ? w === 'manual' ? '可用' : '已检测到' : '未配置'}</span></div>;
      })}
    </div>
    <details className="setup"><summary>如何配置本机 Agent</summary>
      <p>已检测到仅表示找到了程序。请先在终端中完成登录，验证模型可用。手动配置可在启动前设置环境变量。</p>
      <dl><dt>SPECMILL_CODEX_BIN</dt><dd>Codex 原生可执行文件的绝对路径</dd>
        <dt>SPECMILL_PI_BIN</dt><dd>Pi 的 cli.js 绝对路径</dd><dt>SPECMILL_PI_MODEL</dt><dd>模型标识，例如 deepseek/deepseek-flash</dd></dl>
    </details>
    <Callout>点击运行后，会将所选任务的材料发给相应模型，可能产生费用。模型无法直接执行终端命令。测试需要你单独确认。</Callout>
  </div>;
}
export function BindRepo() {
  const { project, busy, write, notice } = useStudio();
  const [repo, set] = useState('');
  return <form className="form vertical" onSubmit={e => {
    e.preventDefault();
    void write<Project>('/projects/' + project.id, { expectedVersion: project.version, repo }, () => notice('已关联代码仓库'));
  }}>
    <DirectoryField required value={repo} set={set}/>
    <p className="hint">选择 Git 仓库根目录。开发从最近一次提交开始，已有本地改动会保留在原处。</p>
    <div className="buttons"><Btn type="submit" kind="primary" disabled={busy || !repo.trim()}>关联项目目录</Btn></div>
  </form>;
}
function Settings() {
  const { project, modal } = useStudio();
  return <div className="project-page settings-page">
    <h1>项目设置</h1><p>{project.name}{project.example && ' · 本机练习项目'}</p>
    <h2>代码仓库</h2>
    <section className="settings-box padded">
      {project.repo ? <><CopyPath value={project.repo}/><p>开发使用这个仓库已提交的代码。要切换到其他仓库，请新建项目。</p></> : <BindRepo/>}
    </section>
    <h2>工作台</h2>
    <div className="settings-box">
      <div className="setting-row"><Icon name="folder"/><div><h3>管理其他项目</h3><p>点击侧栏的项目名切换。</p></div>
        <Btn small onClick={() => modal('project')}>新建项目</Btn></div>
      {!project.example && <div className="setting-row"><Icon name="box"/><div><h3>试用完整流程</h3><p>使用独立示例仓库，不调用模型。</p></div><ExampleButton/></div>}
      <div className="setting-row"><Icon name="history"/><div><h3>旧版数据</h3><p>原工作台中的项目和记录仍可在旧版查看。</p></div>
        <a className="quiet-link" href="/?classic" target="_blank" rel="noreferrer">打开旧版<Icon name="external" size={14}/></a></div>
    </div>
    <h2>文档与代码</h2>
    <p>每一步都会写入 Markdown。前往「项目文档」查看保存位置。文档由工作台生成，直接编辑会在更新时被覆盖。请在需求里补充进展。</p>
  </div>;
}
export function ProjectPages() {
  const { board, project, route } = useStudio();
  const tasks = board.issues.filter(t => t.projectId === project.id && stages.includes(t.stage));
  if (route.view === 'settings') return <Settings/>;
  if (route.view === 'agents') return <AgentsPage tasks={tasks}/>;
  return <Dashboard tasks={tasks}/>;
}
