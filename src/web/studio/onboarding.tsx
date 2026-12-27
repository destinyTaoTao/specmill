import { useState } from 'react';
import { priorities, ticketKey, type Priority, type Project, type TicketSummary, type TicketView } from '../../shared/studio';
import { canReuse, suggestHistory } from '../../shared/studio-history';
import { useSpecs } from './specifications';
import { Icon, Logo } from './icons';
import { Btn, Callout, Circle, Dialog, DirectoryField, Rank, useStudio, type Popup } from './ui';

export function Login({ signIn, waiting, error }: {signIn: (token: string) => void; waiting: boolean; error: string}) {
  const [token, set] = useState('');
  return <main className="landing">
    <div className="brand"><Logo/>SpecMill</div>
    <div className="login-box">
      <form className="form vertical" onSubmit={e => { e.preventDefault(); signIn(token); }}>
        <div className="tile"><Icon name="monitor" size={25}/></div>
        <h1>打开本机工作台</h1>
        <p>粘贴启动窗口里的登录口令，继续上次的工作。</p>
        {error && <Callout tone="error">{error}</Callout>}
        <label className="field">本次登录口令
          <input autoFocus type="password" value={token} autoComplete="off" onChange={e => set(e.target.value)} required placeholder="启动时显示的临时口令"/>
        </label>
        <Btn type="submit" kind="primary" disabled={waiting} end="arrow">{waiting ? '正在登录' : '登录'}</Btn>
        <div className="hint">使用启动器打开，可直接进入工作台。</div>
      </form>
    </div>
  </main>;
}
type Created = {onCreated: (project: Project) => void};
function Fields({ onCreated, first }: Created & {first?: boolean}) {
  const { write, modal, busy, problem } = useStudio();
  const [customName, setName] = useState<string>();
  const [repo, setRepo] = useState('');
  const name = customName ?? repo.trim().split(/[\\/]/).filter(Boolean).at(-1)?.slice(0, 100) ?? '';
  return <form className="form vertical" onSubmit={e => {
    e.preventDefault();
    void write<Project>('/projects', { name, repo }, onCreated);
  }}>
    <label className="field">项目名称
      <input autoFocus data-focus required maxLength={100} placeholder="例如，青羽记账" value={name} onChange={e => setName(e.target.value)}/>
    </label>
    <DirectoryField value={repo} set={setRepo}/>
    {first && problem && <Callout tone="error">{problem}</Callout>}
    <div className="buttons">
      {!first && <Btn onClick={() => modal(null)}>取消</Btn>}
      <Btn type="submit" kind="primary" end="arrow" disabled={busy || !name.trim()}>创建项目</Btn>
    </div>
  </form>;
}
export function ProjectForm({ onCreated }: Created) {
  const { modal } = useStudio();
  return <Dialog title="新建项目" onClose={() => modal(null)}><Fields onCreated={onCreated}/></Dialog>;
}
export function ExampleButton() {
  const { write, busy, go, notice } = useStudio();
  const [creating, set] = useState(false);
  return <Btn kind="link" icon="box" disabled={busy} onClick={async () => {
    set(true);
    await write<Project>('/example', {}, project => {
      go('board', '', 'work', project.id); notice('示例项目已就绪，所有改动都留在本机');
    });
    set(false);
  }}>{creating ? '正在准备示例仓库…' : '打开示例项目'}</Btn>;
}
export function Welcome({ onCreated }: Created) {
  const { modal } = useStudio();
  return <main className="landing">
    <header><div className="brand"><Logo/>SpecMill</div>
      <div className="row"><a className="quiet-link" href="/?classic">旧版工作台</a><Btn icon="help" kind="quiet" onClick={() => modal('help')}>使用指南</Btn></div>
    </header>
    <div className="welcome">
      <section className="welcome-entry">
        <h1>从一个项目开始</h1>
        <p>写下第一条需求，逐步完成澄清、开发、测试和评审。</p>
        <Fields onCreated={onCreated} first/>
        <div className="sample-row"><span>想先试一试？</span><ExampleButton/></div>
      </section>
      <section className="showcase" aria-label="工作流示意">
        <div className="example-paper">
          <div className="row spread"><span className="demo-label">示例需求</span><span className="muted mono">S-003</span></div>
          <h2>订单满 99 元免运费</h2>
          <div className="map">
            <div><span className="ball done"><Icon name="check"/></span>确认运费规则</div>
            <div><span className="ball current"><Icon name="branch"/></span>并行开发</div>
            <div className="split"><span><Icon name="terminal"/>Codex · 运费计算</span><span><i>π</i>Pi · 自动化测试</span></div>
            <div><span className="ball"><Icon name="test"/></span>合并后测试</div>
            <div><span className="ball"><Icon name="review"/></span>共同评审，确认交付</div>
          </div>
        </div>
        <div className="doc-sample"><Icon name="file" size={19}/><b>NEXT.md</b><span>每一步自动记录，随时换 Agent 接手</span></div>
      </section>
    </div>
    <footer><span className="dot"/>记录保存在本机，调用 Agent 前由你确认。</footer>
  </main>;
}
function Related({ items, title, brief, select }: {
  items: TicketSummary[]; title: string; brief: string; select: (item: TicketSummary) => void;
}) {
  const { project, board } = useStudio();
  const { value } = useSpecs(true);
  if (!value && board.issues.some(item => item.projectId === project.id && item.specEdition)) return null;
  const pick = suggestHistory(project.id, items, value ?? { history: [], edition: 0 }, title, brief);
  const item = pick && items.find(item => item.id === pick.id);
  if (!item) return null;
  return <div className="row spread" aria-live="polite">
    <div><div className="ellipsis" title={item.title}>{item.title}</div>
      <span className="hint">匹配「{pick.match}」 · {item.criteriaCount} 条标准</span></div>
    <Btn small kind="soft" onClick={() => select(item)}>沿用 {ticketKey(item.number)}</Btn>
  </div>;
}
export function Popups({ name }: {name: NonNullable<Popup>}) {
  const { modal, project, board, go, write, busy, route, notice, ticket: source } = useStudio();
  const close = () => modal(null);
  const [text, set] = useState('');
  const [priority, setPriority] = useState<Priority>('normal');
  const [brief, detail] = useState('');
  const follow = name === 'followUp';
  const [prior, choose] = useState<Pick<TicketSummary, 'id' | 'version'>>(() =>
    follow && source ? { id: source.id, version: source.version } : { id: '', version: 0 });
  if (follow && !source) return null;
  const delivered = name === 'issue' || follow ? board.issues.filter(item => canReuse(project.id, item)) : [];
  const previous = delivered.find(item => item.id === prior.id && item.version === prior.version);
  const stale = !!prior.id && !previous;
  if (name === 'issue' || follow) return <Dialog title={follow ? '发起后续变更' : '新建需求'} onClose={close}>
    <form className="form vertical" onSubmit={e => {
      e.preventDefault();
      if (stale || (follow && !previous)) return;
      const link = previous ? { fromIssue: previous.id, expectedVersion: previous.version } : {};
      void write<TicketView>('/projects/' + project.id + '/issues', { title: text, brief, priority, ...link }, ticket => {
        go('board', ticket.id); notice('需求已创建');
      });
    }}>
      <label className="field">需求标题
        <input value={text} data-focus required maxLength={160} placeholder="一句话描述要做的事" onChange={e => set(e.target.value)}/>
      </label>
      <label className="field"><span>需求描述 <span className="optional">选填</span></span>
        <textarea value={brief} rows={3} maxLength={12000} onChange={e => detail(e.target.value)} placeholder="谁会用？现在遇到什么问题？期望看到什么结果？"/>
      </label>
      {!follow && (!!delivered.length || stale) && <div className="field">
        <label htmlFor="prior">沿用已交付需求 <span className="optional">选填</span></label>
        {!prior.id && <Related items={delivered} title={text} brief={brief} select={choose}/>}
        <select id="prior" aria-label="沿用已交付需求" value={stale ? 'stale' : prior.id}
          onChange={e => choose(delivered.find(item => item.id === e.target.value) ?? { id: '', version: 0 })}>
          <option value="">不沿用，独立创建</option>
          {stale && <option value="stale" disabled>原需求已变化，请重选</option>}
          {delivered.map(item => <option key={item.id} value={item.id}>{ticketKey(item.number)} · {item.title}</option>)}
        </select>
      </div>}
      {follow && stale && <Callout tone="warn">原需求已变化，请关闭后重新发起。</Callout>}
      {previous && <p>沿用 {ticketKey(previous.number)}「{previous.title}」的范围和 {previous.criteriaCount} 条标准，重新测试和评审。</p>}
      <div className="row spread"><div className="row subtle"><Icon name="folder"/>{project.name}</div>
        <label className="rank-select"><Rank value={priority}/><select aria-label="优先级" value={priority} onChange={e => setPriority(e.target.value as Priority)}>
          {Object.entries(priorities).map(([v, label]) => <option key={v} value={v}>{label}优先级</option>)}
        </select></label>
      </div>
      <div className="buttons form-end"><Btn onClick={close}>取消</Btn><Btn type="submit" kind="primary" disabled={busy || !text.trim() || stale}>创建需求</Btn></div>
    </form>
  </Dialog>;
  if (name === 'search') {
    const items = board.issues.filter(t => t.projectId === project.id &&
      (ticketKey(t.number) + t.title + t.next).toLowerCase().includes(text.trim().toLowerCase()));
    return <Dialog title="搜索需求" onClose={close}>
      <input data-focus type="search" placeholder="输入标题、编号或下一步" aria-label="搜索内容" value={text}
        onChange={e => set(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && items[0]) go(route.view, items[0].id); }}/>
      <div className="results">{items.length ? items.map(t => <button key={t.id} onClick={() => go(route.view, t.id)}>
        <Circle stage={t.stage} label={false}/><span className="mono">{ticketKey(t.number)}</span><span className="ellipsis">{t.title}</span>
        {t.archived && <span className="tag">已归档</span>}</button>) : <p>没有匹配的需求。</p>}</div>
    </Dialog>;
  }
  return <Dialog title="如何推进一条需求" onClose={close}>
    <ol className="guide">
      <li><b>说清目标</b><p>写下需求并确认标准，可用「帮我梳理」起草。继续迭代时，新建需求可选「沿用已交付需求」。</p></li>
      <li><b>核验或开发</b><p>已有代码可点「核验已有功能」。开发时，先看执行计划，也可以点「生成计划」请 Agent 拆分。核对谁改哪些文件、谁要等谁，再点「按计划开始」。</p></li>
      <li><b>运行测试</b><p>检查代码后运行测试。缺少依据时，点「核对已有测试」关联用例。沿用的用例需要在本轮重新通过。改动了 Java 实现和测试时，评审前还可点「用旧版验证」，检查新测试能否发现旧问题。</p></li>
      <li><b>共同评审</b><p>至少两位评审人独立检查，再互相核对意见。返修时可沿用上轮分工，改完后重新测试和评审。</p></li>
      <li><b>确认交付</b><p>核对每条标准的依据。有改动时可下载补丁或应用到项目，由你在原仓库提交。</p></li>
    </ol>
    <Callout>随时点「复制交接」，把当前进度和下一步贴给其他 Agent。所有记录也会写入本机 Markdown 文件。</Callout>
    <div className="buttons form-end"><Btn kind="primary" onClick={close}>知道了</Btn></div>
  </Dialog>;
}
