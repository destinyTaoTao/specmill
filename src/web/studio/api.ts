import type { Board, TicketView } from '../../shared/studio';
import type { TestRunner } from '../../shared/studio-checks';

export type Fields = Record<string, unknown>;
export class ApiError extends Error {
  constructor(public code: string, message: string) { super(message); }
}
const url = '/api/v1/studio';
const pending = new Map<string, string>();
export async function request<T>(path: string, input?: Fields): Promise<T> {
  const key = input ? path + JSON.stringify(input) : '';
  if (input && !pending.has(key)) pending.set(key, crypto.randomUUID());
  const login = path === '/session';
  let result: Response;
  try {
    result = await fetch(login ? '/api/v1/session' : url + path, {
      method: input ? 'POST' : 'GET', redirect: 'error', cache: 'no-store',
      headers: input ? { 'Content-Type': 'application/json', 'X-SpecMill-Request': '1' } : {},
      body: input && JSON.stringify(login ? input : { requestId: pending.get(key), ...input }),
    });
  } catch {
    if (login) pending.delete(key);
    throw new ApiError('OFFLINE', '本机服务连接中断。请确认工作台正在运行，再刷新查看进度。');
  }
  const data = await result.json().catch(() => null);
  if (!data) throw new ApiError('OFFLINE', '无法读取服务响应，请刷新查看最新进度。');
  pending.delete(key);
  if (!result.ok) throw new ApiError(data.code, data.message ?? '操作没有完成。');
  return data as T;
}
export const getBoard = () => request<Board>('');
export const getTicket = (id: string) => request<TicketView>('/issues/' + encodeURIComponent(id));
export const describe = (e: unknown) => e instanceof Error ? e.message : '操作没有完成，请重试。';
export type Diff = { diff: string; target: string; base: string; files: string[] };
export type Catalog = {
  base: string; paths: string[]; dirty: boolean; limited: boolean;
  suggestedRunner?: TestRunner;
  continuation?: 'included' | 'different' | 'unavailable';
};
export function download(name: string, text: string) {
  const href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = href; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 15000);
}
export function ago(value: string) {
  const seconds = (Date.now() - Date.parse(value)) / 1000;
  if (seconds < 60) return '刚刚';
  if (seconds < 3600) return Math.floor(seconds / 60) + ' 分钟前';
  if (seconds < 86400) return Math.floor(seconds / 3600) + ' 小时前';
  return new Date(value).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
}
export const stamp = (date: string) => new Date(date).toLocaleString('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
});
