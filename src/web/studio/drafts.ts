import { useState } from 'react';

type Draft<T> = { basedOn: string; value: T };
const memory = new Map<string, string>();
export function clearDraft(key: string) {
  const name = 'studio:draft:' + key;
  memory.delete(name);
  try { sessionStorage.removeItem(name); } catch { /* No persistent draft storage. */ }
}
// Draft text lives only in the current tab. It is not a progress record until
// a version-checked command succeeds. Never cache credentials or model output here.
export function useDraft<T extends object>(key: string, current: T) {
  const name = 'studio:draft:' + key;
  const [ephemeral, flag] = useState(false);
  const [saved, change] = useState<Draft<T> | null>(() => {
    try {
      const text = memory.get(name) ?? sessionStorage.getItem(name);
      if (!text) return null;
      const entry = JSON.parse(text);
      if (typeof entry?.basedOn !== 'string' || !entry.value || typeof entry.value !== 'object' ||
        Object.keys(current).some(key => !Object.hasOwn(entry.value, key))) return null;
      return entry;
    } catch { return null; }
  });
  const version = JSON.stringify(current);
  const dirty = !!saved && JSON.stringify(saved.value) !== version;
  const conflict = dirty && saved.basedOn !== version;
  const value = dirty ? saved.value : current;
  function store(entry: Draft<T> | null) {
    change(entry);
    const text = entry && JSON.stringify(entry);
    if (text) memory.set(name, text);
    else memory.delete(name);
    try {
      if (text) sessionStorage.setItem(name, text);
      else sessionStorage.removeItem(name);
      flag(false);
    } catch { flag(true); }
  }
  function edit(patch: Partial<T>) {
    const next = { ...value, ...patch };
    store(JSON.stringify(next) === version ? null : { basedOn: dirty ? saved.basedOn : version, value: next });
  }
  return { value, edit, dirty, conflict, ephemeral, reset: () => store(null) };
}
export function preference(key: string) {
  try { return localStorage.getItem('studio:' + key); } catch { return null; }
}
export function remember(key: string, value: string) {
  try { localStorage.setItem('studio:' + key, value); } catch { /* Presentation preferences are optional. */ }
}
