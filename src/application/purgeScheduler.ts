/** Daily retention purge of the trash (T23): runs at start-up and once a day. */
export const TRASH_PURGE_KEY = 'traceteam.trash.lastPurge';
const DAY_MS = 24 * 60 * 60 * 1000;

function resolveStorage(storage?: Storage | null): Storage | null {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/** True when the last purge is older than a day (or was never run). */
export function shouldPurge(now: string, storage?: Storage | null): boolean {
  const store = resolveStorage(storage);
  if (!store) return true;
  let raw: string | null = null;
  try {
    raw = store.getItem(TRASH_PURGE_KEY);
  } catch {
    return true;
  }
  if (!raw) return true;
  const last = Date.parse(raw);
  if (Number.isNaN(last)) return true;
  return Date.parse(now) - last >= DAY_MS;
}

/** Remember the moment of the last purge. */
export function markPurged(now: string, storage?: Storage | null): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    store.setItem(TRASH_PURGE_KEY, now);
  } catch {
    /* local preferences are optional */
  }
}
