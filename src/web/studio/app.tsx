import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { version } from '../../../package.json';
import { type Board, type Project, type TicketView, ticketKey } from '../../shared/studio';
import { ApiError, describe, getBoard, getTicket, request, type Fields } from './api';
import { Btn, Context, Loading, Menu, pages, useStudio, type Popup, type Route, type Studio, type Tab, type View } from './ui';
import { Icon, Logo } from './icons';
import { preference, remember } from './drafts';
import { ProjectForm, Welcome, Popups, Login } from './onboarding';
import { ProjectPages } from './board';
import { Detail } from './detail';
import './style.css';

const launch = new URLSearchParams(location.hash.slice(1)).get('start');
if (launch) history.replaceState({}, '', location.pathname + location.search);
function readRoute(): Route {
  const [project, page, id, tab] = location.hash.slice(1).split('/');
  return { project: project || preference('project') || '', view: Object.hasOwn(pages, page) ? page as View : 'board',
    id, tab: ['changes', 'docs', 'activity'].includes(tab) ? tab as Tab : 'work' };
}
function Shell() {
  const [route, setRoute] = useState<Route>(readRoute);
  const [board, setBoard] = useState<Board>();
  const [issue, setIssue] = useState<TicketView>();
  const [needsLogin, requireLogin] = useState(false);
  const [offline, setOffline] = useState('');
  const [popup, modal] = useState<Popup>(null);
  const [menu, showMenu] = useState(false);
  const [collapsed, collapse] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ text: string; warn: boolean }>();
  const [problem, error] = useState('');
  const epoch = useRef(0);
  const writing = useRef(false);
  const [waiting, setWaiting] = useState(false);
  const project = board?.projects.find(p => p.id === route.project) ?? board?.projects.at(-1);
  const ticket = issue?.id === route.id && issue?.projectId === project?.id ? issue : undefined;
  const notice = (text: string, warn = false) => setToast({ text, warn });
  const copy = (text: string, message = '已复制') => {
    void navigator.clipboard.writeText(text).then(() => notice(message), () => notice('无法访问剪贴板，请手动复制。', true));
  };
  const go = (view: View, id = '', tab: Tab = 'work', pid = project?.id) => {
    modal(null); showMenu(false); error('');
    if (pid) remember('project', pid);
    const hash = [pid, view, ...(id ? [id, tab] : [])].join('/');
    if (location.hash.slice(1) === hash) return;
    location.hash = hash;
  };
  const refresh = async () => {
    const serial = ++epoch.current;
    const id = readRoute().id;
    try {
      const next = await getBoard();
      if (serial !== epoch.current) return;
      setBoard(next); requireLogin(false); setOffline('');
      if (id && next.issues.some(t => t.id === id)) {
        const detail = await getTicket(id);
        if (serial === epoch.current) setIssue(detail);
      } else setIssue(undefined);
    } catch (e) {
      if (serial !== epoch.current) return;
      if (e instanceof ApiError && e.code === 'UNAUTHORIZED') { requireLogin(true); setBoard(undefined); setIssue(undefined); }
      else setOffline(describe(e));
    }
  };
  const signIn = async (token: string) => {
    setWaiting(true); setOffline('');
    try { await request('/session', { token }); await refresh(); }
    catch (e) { requireLogin(true); setOffline(describe(e)); }
    finally { setWaiting(false); }
  };
  useEffect(() => {
    if (launch) void signIn(launch);
    else void refresh();
    function navigate() {
      setRoute(readRoute()); showMenu(false); error('');
      document.querySelector('.main-scroll')?.scrollTo(0, 0);
      void refresh();
    }
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);
  useEffect(() => {
    if (!board || writing.current || needsLogin) return;
    const active = board.issues.some(i => i.job) || ticket?.job;
    const poll = () => { if (!document.hidden && !writing.current) void refresh(); };
    const timer = setInterval(poll, active ? 1150 : 15000);
    document.addEventListener('visibilitychange', poll);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', poll); };
  }, [board, ticket, needsLogin, busy]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(undefined), 3100);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (e.key === 'Escape') showMenu(false);
      if (!project || document.querySelector('dialog[open]') || e.isComposing) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); modal('search'); return; }
      if (e.ctrlKey || e.altKey || e.metaKey || (e.target as Element)?.closest('input, textarea, select, [contenteditable]')) return;
      if (e.key === 'c') { e.preventDefault(); modal('issue'); }
      if (e.key === '/') { e.preventDefault(); modal('search'); }
    };
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  }, [project]);

  async function write<T>(path: string, fields: Fields, success: (value: T) => void) {
    if (writing.current) return false;
    writing.current = true; setBusy(true); error(''); epoch.current++;
    try {
      const value = await request<T>(path, fields);
      success(value);
      await refresh();
      return true;
    } catch (e) {
      if (e instanceof ApiError && ['UNAUTHORIZED', 'STALE_VERSION', 'STALE_SPECS'].includes(e.code)) await refresh();
      error(describe(e)); return false;
    } finally { writing.current = false; setBusy(false); }
  }
  const act = async (kind: string, fields: Fields = {}, success?: string) => {
    if (!ticket) return false;
    return write<TicketView>('/issues/' + ticket.id, { kind, expectedVersion: ticket.version, ...fields }, result => {
      setIssue(result);
      if (success) notice(success);
    });
  };
  if (needsLogin) return <Login signIn={signIn} waiting={waiting} error={offline}/>;
  if (!board) return <div className="center-screen">{offline ? <><p>{offline}</p><Btn icon="reload" onClick={refresh}>重新连接</Btn></> : <Loading text="正在打开工作台"/>}</div>;

  const state: Studio = {
    board, route, project: project!, ticket: ticket!, copy, notice, go, refresh, write, act, busy, problem,
    modal: name => { error(''); modal(name); showMenu(false); },
  };
  const onFirst = !project;
  const createNext = (p: Project) => { go('board', '', 'work', p.id); modal('issue'); };
  return <Context.Provider value={state}>
    {onFirst ? <Welcome onCreated={createNext}/> :
      <div className={['shell', menu ? 'shown' : '', collapsed ? 'collapsed' : ''].join(' ')}>
        {menu && <button type="button" className="scrim" aria-label="收起导航" onClick={() => showMenu(false)}/>}
        <SideBar/>
        <div className="pane">
          <header className="bar">
            <div className="crumbs">
              <Btn kind="quiet" icon="panel" aria-label="切换侧栏" onClick={() => matchMedia('(max-width: 860px)').matches ? showMenu(!menu) : collapse(!collapsed)}/>
              <span className="sep"/>
              {ticket ? <><button className="return-link" onClick={() => go(route.view)}><Icon name="back" size={16}/>{pages[route.view][1]}</button>
                <Icon name="next" size={13}/><span>{ticketKey(ticket.number)}</span></> :
                <><span className="current-project">{project.name}</span><Icon name="next" size={13}/><span>{pages[route.view][1]}</span></>}
            </div>
            <div className="bar-actions">
              {!ticket && <button className="search-button" onClick={() => state.modal('search')} aria-label="搜索需求">
                <Icon name="search"/><span>搜索需求</span><kbd>Ctrl K</kbd></button>}
              {ticket ? <Btn icon="copy" onClick={() => copy(ticket.documents['NEXT.md'], '已复制交接内容，可直接粘贴给下一个 Agent')}>复制交接</Btn> :
                <Btn kind="primary" icon="plus" onClick={() => state.modal('issue')}>新建需求</Btn>}
            </div>
          </header>
          {!popup && (problem || offline) &&
            <div className="warning-bar" role="alert"><Icon name="warning"/><span>{problem || offline}</span>
              <Btn kind="quiet" small onClick={() => { error(''); void refresh(); }} icon="reload">刷新</Btn></div>}
          <div className="main-scroll">
            {route.id ? ticket ? <Detail key={ticket.id}/> :
              !board.issues.some(i => i.id === route.id && i.projectId === project.id) ?
                <div className="blank"><p>没有找到这条需求。</p><Btn onClick={() => go('board')}>返回看板</Btn></div> :
                <div className="blank"><Loading/></div> : <ProjectPages key={project.id + route.view}/>}
          </div>
        </div>
      </div>}
    {popup === 'project' && <ProjectForm onCreated={createNext}/>}
    {popup && popup !== 'project' && (project || popup === 'help') && <Popups name={popup}/>}
    {toast && <div className={'toast' + (toast.warn ? ' toast-warn' : '')} role="status"><Icon name={toast.warn ? 'warning' : 'checked'}/>{toast.text}</div>}
  </Context.Provider>;
}

function SideBar() {
  const { board, route, project, go, modal } = useStudio();
  const open = board.issues.filter(t => t.projectId === project.id && !t.archived);
  const mine = open.filter(t => t.attention).length;
  const running = open.filter(t => t.job).length;
  const nav = (view: View, count?: number) => <button className={'nav' + (route.view === view ? ' active' : '')} key={view}
    aria-current={route.view === view ? 'page' : undefined} onClick={() => go(view)}>
    <Icon name={pages[view][0]} size={18}/>{pages[view][1]}{!!count && <span className="count">{count}</span>}</button>;
  return <aside className="sidebar">
    <div className="brand"><Logo size={28}/>SpecMill</div>
    <div className="project-switch">
      <Menu name="切换项目" left trigger={<><span className="project-glyph">{project.name.slice(0, 1)}</span>
        <span className="ellipsis">{project.name}</span><Icon name="chevrons" size={16}/></>}>
        <span className="menu-label">我的项目</span>
        {board.projects.map(p => <button key={p.id} onClick={() => go('board', '', 'work', p.id)}>
          <span className="project-glyph">{p.name.slice(0, 1)}</span><span className="ellipsis">{p.name}</span>{project.id === p.id && <Icon name="check"/>}</button>)}
        <hr/><button onClick={() => modal('project')}><Icon name="plus"/>新建项目</button>
      </Menu>
    </div>
    <nav aria-label="项目导航">
      <div className="side-label">工作空间</div>
      {nav('board')}{nav('todo', mine)}{nav('documents')}{nav('agents', running)}
      <div className="side-label">管理</div>
      {nav('archive')}{nav('settings')}
    </nav>
    <div className="foot">
      <button className="nav" onClick={() => modal('help')}><Icon name="help" size={18}/>使用指南</button>
      <div className="local"><span className="dot"/>本机运行<span className="version">v{version}</span></div>
    </div>
  </aside>;
}
createRoot(document.getElementById('root')!).render(<Shell/>);
