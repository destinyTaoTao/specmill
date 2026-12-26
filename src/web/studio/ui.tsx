import { createContext, useContext, useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { priorities, steps, workerNames, type Board, type Priority, type Project, type Stage, type TicketView, type Worker } from '../../shared/studio';
import { describe, request, type Fields } from './api';
import { Icon, type IconName } from './icons';

export type View = 'board' | 'todo' | 'documents' | 'agents' | 'settings' | 'archive';
export type Tab = 'work' | 'changes' | 'docs' | 'activity';
export type Popup = 'project' | 'issue' | 'followUp' | 'help' | 'search' | null;
export type Route = { view: View; project?: string; id?: string; tab: Tab };
export const pages: Record<View, [IconName, string]> = {
  board: ['board', '需求看板'], todo: ['inbox', '待我处理'], documents: ['files', '项目文档'],
  agents: ['agent', 'Agent'], settings: ['settings', '项目设置'], archive: ['archive', '已归档'],
};
export interface Studio {
  board: Board; project: Project; ticket: TicketView; route: Route;
  go: (view: View, id?: string, tab?: Tab, project?: string) => void;
  modal: (name: Popup) => void;
  copy: (text: string, message?: string) => void; notice: (text: string, warn?: boolean) => void;
  refresh: () => Promise<void>; busy: boolean; problem: string;
  act: (kind: string, fields?: Fields, success?: string) => Promise<boolean>;
  write: <T>(path: string, fields: Fields, success: (value: T) => void) => Promise<boolean>;
}
export const Context = createContext<Studio | null>(null);
export const useStudio = () => useContext(Context)!;
export const useTicket = () => useStudio().ticket;
export function useData<T>(path: string) {
  const [data, set] = useState<{ value?: T; error?: string; path: string }>({ path: '' });
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!path) return;
    let alive = true;
    request<T>(path).then(value => { if (alive) set({ path, value }); },
      error => { if (alive) set({ path, error: describe(error) }); });
    return () => { alive = false; };
  }, [path, attempt]);
  return { ...(data.path === path ? data : {}), retry: () => { set({ path: '' }); retry(n => n + 1); } };
}
type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: IconName; end?: IconName; kind?: 'primary' | 'quiet' | 'soft' | 'danger' | 'link' | 'plain';
  small?: boolean;
};
export function Btn({ icon, end, kind = 'plain', small, className = '', children, ...props }: ButtonProps) {
  return <button type="button" className={['btn', kind, small ? 'sm' : '', !children ? 'square' : '', className].join(' ')} {...props}>
    {icon && <Icon name={icon} size={small ? 15 : 17}/>}{children}{end && <Icon name={end} size={small ? 15 : 17}/>}
  </button>;
}
export function Circle({ stage, label = true }: {stage: Stage; label?: boolean}) {
  return <span className={'stage s-' + stage}>
    <span className="marker">{stage === 'done' && <Icon name="check" size={11}/>}</span>{label && steps[stage]}</span>;
}
export function Rank({ value, label = false }: {value: Priority; label?: boolean}) {
  return <span className={'rank r-' + value} title={priorities[value] + '优先级'} aria-label={priorities[value] + '优先级'}>
    {value === 'urgent' ? <span className="hot">!</span> : <span className="bars"><i/><i/><i/></span>}
    {label && priorities[value]}</span>;
}
export function Avatar({ worker, size = 24 }: {worker: Worker; size?: number}) {
  return <span title={workerNames[worker]} aria-label={workerNames[worker]} className={'avatar a-' + worker}
    style={{ width: size, height: size, fontSize: size * .49 }}>
    {worker === 'manual' ? <Icon name="user" size={size * .66}/> : worker === 'codex' ?
      <Icon name="terminal" size={size * .69}/> : 'π'}
  </span>;
}
export function People({ workers }: {workers: Worker[]}) {
  return <span className="people">{workers.map((member, i) => <Avatar key={i} worker={member}/>)}</span>;
}
export function WorkerSelect({ value, set, name, manual = true }: { value: Worker; set: (w: Worker) => void; name: string; manual?: boolean }) {
  const { board } = useStudio();
  const options: Worker[] = manual ? ['codex', 'pi', 'manual'] : ['codex', 'pi'];
  return <div className="worker-select">
    <Avatar worker={value} size={21}/>
    <select aria-label={name} value={value} onChange={e => set(e.target.value as Worker)}>{options.map(w => {
      const available = w === 'manual' || board.agents[w];
      return <option key={w} value={w} disabled={!available}>{workerNames[w]}{!available && ' · 未配置'}</option>;
    })}</select>
  </div>;
}
export function Dialog({ title, onClose, children, wide = false }: {title: string; onClose: () => void; children: ReactNode; wide?: boolean}) {
  const { problem } = useStudio();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = ref.current!; node.showModal();
    node.querySelector<HTMLElement>('[data-focus]')?.focus();
    return () => node.close();
  }, []);
  return <dialog ref={ref} className={wide ? 'wide' : ''} aria-label={title} onCancel={e => { e.preventDefault(); onClose(); }}
    onClick={e => { if (e.target === ref.current) onClose(); }}>
    <div className="dialog-body">
      <header><h2>{title}</h2><Btn icon="close" aria-label="关闭" kind="quiet" onClick={onClose}/></header>
      {problem && <Callout tone="error">{problem}</Callout>}
      {children}
    </div>
  </dialog>;
}
export function Menu({ trigger, name, children, left }: {trigger: ReactNode; name: string; children: ReactNode; left?: boolean}) {
  const [open, set] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => { if (!ref.current?.contains(e.target as Node)) set(false); };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') set(false); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [open]);
  return <div ref={ref} className="menu">
    <button type="button" aria-label={name} aria-expanded={open} className="menu-trigger" onClick={() => set(!open)}>{trigger}</button>
    {open && <div className={'menu-body' + (left ? ' align-left' : '')} onClick={() => set(false)}>{children}</div>}
  </div>;
}
export function Loading({ text = '正在加载' }: {text?: string}) {
  return <span className="loading" role="status"><span className="spinner"/>{text}</span>;
}
export function Callout({ children, tone = 'note' }: {children: ReactNode; tone?: 'note' | 'warn' | 'ok' | 'error'}) {
  return <div className={'callout ' + tone} role={tone === 'error' ? 'alert' : undefined}>
    <Icon name={tone === 'ok' ? 'checked' : tone === 'note' ? 'info' : 'warning'}/><div>{children}</div></div>;
}
export function Blank({ icon, title, children }: {icon: IconName; title: string; children?: ReactNode}) {
  return <div className="blank"><span className="tile"><Icon name={icon} size={27}/></span><h2>{title}</h2>{children}</div>;
}
export function CopyPath({ value, file = false }: {value: string; file?: boolean}) {
  const { copy } = useStudio();
  return <div className="path" title={value}><Icon name={file ? 'file' : 'folder'}/><code dir="ltr">{value}</code>
    <Btn kind="quiet" small icon="copy" aria-label="复制路径" onClick={() => copy(value, '已复制路径')}/></div>;
}
export function DirectoryField({ value, set, required = false }: {value: string; set: (s: string) => void; required?: boolean}) {
  const [choosing, busy] = useState(false);
  const [error, setError] = useState('');
  const pick = async () => {
    busy(true); setError('');
    try {
      const result = await request<{path: string}>('/pick-directory', {});
      if (result.path) set(result.path);
    } catch (err) { setError(describe(err)); } finally { busy(false); }
  };
  return <div className="field">
    <label htmlFor="repo">项目目录 {!required && <span className="optional">可稍后关联</span>}</label>
    <div className="combo">
      <input id="repo" aria-label="项目目录" required={required} value={value} placeholder="粘贴本机 Git 项目路径" autoComplete="off"
        onChange={e => set(e.target.value)}/>
      {navigator.platform.startsWith('Win') && <Btn icon="folder" onClick={pick} disabled={choosing}>{choosing ? '选择中' : '浏览'}</Btn>}
    </div>
    {error && <span className="field-error">{error}</span>}
  </div>;
}
