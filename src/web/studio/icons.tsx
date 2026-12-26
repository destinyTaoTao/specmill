const paths = {
  board: 'M3 4h18v16H3z M9 4v16 M15 4v16 M3 8h18',
  list: 'M8 5h13M8 12h13M8 19h13M3 5h.5M3 12h.5M3 19h.5',
  inbox: 'M3 13l3-9h12l3 9v7H3z M3 13h5l2 3h4l2-3h5',
  settings: 'M9 3l.5-1h5L15 5l2 .9 2.6-1 2.3 4-2.3 2v2.2l2.3 2-2.3 4-2.6-1-2 1-1 3h-4l-1-3-2-1-2.6 1-2.3-4 2.3-2V11L2 9l2.4-4L7 6l2-1z M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  file: 'M5 3h9l5 5v13H5z M14 3v6h5 M9 13h6M9 17h5',
  files: 'M7 3h9l4 4v11H7zM15 3v5h5M4 6v15h12M11 12h5',
  folder: 'M3 6a2 2 0 0 1 2-2h4l3 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M3 10h18',
  branch: 'M6 3v12m0 0a3 3 0 1 0 0 6 3 3 0 0 0 0-6m0 0c7 0 12-2 12-6m-3-3a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  code: 'M7 7l-5 5 5 5M17 7l5 5-5 5M14 4l-4 16',
  plus: 'M5 12h14M12 5v14',
  minus: 'M5 12h14',
  close: 'M6 6l12 12M6 18 18 6',
  more: 'M5 12h.2M12 12h.2M19 12h.2',
  panel: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2M9 4v16',
  search: 'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0M15.5 15.5 21 21',
  filter: 'M3 7h4M11 7h10M3 17h10M17 17h4M11 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
  agent: 'M12 2v4M5 6h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2M8.5 11v3M15.5 11v3M1 11v4M23 11v4',
  user: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 21a8 7 0 0 1 16 0',
  chevrons: 'M8 9l4-4 4 4M8 15l4 4 4-4',
  down: 'M6 9l6 6 6-6',
  next: 'M9 6l6 6-6 6',
  arrow: 'M4 12h16M13 5l7 7-7 7',
  back: 'M20 12H4M11 5l-7 7 7 7',
  external: 'M6 18 18 6H8M18 6v10',
  reload: 'M20 9a8.5 8.5 0 1 0 .3 5M20 4v5h-5',
  home: 'M3 10l9-7 9 7v10h-7v-6h-4v6H3z',
  check: 'M4.5 12l5 5 10-11',
  checked: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M8 12l3 3 5-6',
  tasks: 'M8 4h11v16H4V6M3 10h2M3 15h2M9 12l2 2 5-5',
  test: 'M8 3h8m-6 0v6L4 18a2 2 0 0 0 2 3h12a2 2 0 0 0 2-3L14 9V3M7 14h10',
  review: 'M2 12Q12-4 22 12 12 28 2 12 M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  chat: 'M4 18v-2a8 8 0 0 1-1-4c0-5 4-9 9-9s9 4 9 9-4 9-9 9a10 10 0 0 1-5-1l-5 1z M8 10h8M8 14h5',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2',
  history: 'M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v6l4 2',
  copy: 'M9 9h11v12H9zM15 6V3H4v12h2',
  download: 'M12 3v12M6 9l6 6 6-6M4 16v5h16v-5',
  pause: 'M7 5h2v14H7zM15 5h2v14h-2z',
  play: 'M7 4l13 8-13 8z',
  spark: 'M10 3C9 10 8 11 2 12c6 1 7 2 8 9 1-7 2-8 8-9-6-1-7-2-8-9M18 2v6M15 5h6M19 16v5M16.5 18.5h5',
  archive: 'M3 3h18v5H3zM5 8v13h14V8M10 12h4',
  pencil: 'M4 16 16 4a3 3 0 0 1 4 4L8 20l-5 1zM14 6l4 4',
  warning: 'M12 3 2 21h20zM12 10v4M12 17h.1',
  info: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 16v-5M12 8h.01',
  help: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M9 9q.5-3 3-3c4 0 4 4 1 5.5q-1 .5-1 2M12 17h.1',
  box: 'M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10M7 5l9 5',
  terminal: 'M4 6l6 6-6 6M12 18h8',
  send: 'M3 10 21 3l-7 18-3-8zM11 13 21 3',
  link: 'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
  monitor: 'M4 4h16v13H4zM12 17v4M8 21h8',
};
export type IconName = keyof typeof paths;
export function Icon({ name, size = 17 }: { name: IconName; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth={name === 'more' ? 3.6 : 1.75} strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]}/></svg>;
}
export function Logo({ size = 30 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 36 36" aria-hidden="true" fill="none">
    <rect width="36" height="36" rx="10" fill="#5146D9"/>
    <path d="m7 12 11-6 11 6-11 6z" fill="#fff"/>
    <path d="m7 17.5 4-2.2 7 3.8 7-3.8 4 2.2-11 6z" fill="#cbc6ff"/>
    <path d="m7 23 4-2.2 7 3.8 7-3.8 4 2.2-11 6z" fill="#fff"/>
  </svg>;
}
