const paths = {
  arrow: 'M4 12h16m-7-7 7 7-7 7',
  down: 'm6 9 6 6 6-6',
  compare: 'M3 7h17m-4-4 4 4-4 4M21 17H4m4-4-4 4 4 4',
  back: 'M20 12H4m7-7-7 7 7 7',
  add: 'M5 12h14M12 5v14',
  folder: 'M3 18V6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18',
  archive: 'M3 4h18v5H3zM5 9v11h14V9m-9 4h4',
  board: 'M3 5h18v14H3zM3 12h18M8 5v14',
  spec: 'M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h4',
  work: 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  tests: 'M9 3h6m-5 0v7L4 20q0 1 1 1h14q1 0 1-1l-6-10V3M8 14h8',
  review: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6M7 10l2 2 4-4',
  handoff: 'M3 12v8h18v-8M7 12h10m-4-4 4 4-4 4M3 8V4h18v4',
  check: 'm5 12 5 5 9-10',
  refresh: 'M20 10a8 8 0 1 0-1 6M20 4v6h-6',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 4v3',
};

export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg aria-hidden="true" className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]} />
  </svg>;
}

export function Brand() {
  return <h1 className="brand">
    <svg aria-hidden="true" viewBox="0 0 36 36" fill="none" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 14 14 4h16L18 16h-6L4 24" stroke="#91caff" />
      <path d="M32 22 22 32H6l12-12h6l8-8" stroke="currentColor" />
    </svg>SpecMill
  </h1>;
}
