/** Daily retention purge of the trash (T23): runs at start-up and once a day. */
import type { Result } from './contracts';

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

export type PurgeDispatch = (command: {
  type: 'purgeDue';
  now: string;
}) => Promise<Result<{ rev: number }>>;

/**
 * Runs the retention purge if it is due. The moment of the purge is only
 * remembered after a confirmed result (review #12): a failure is retried on
 * the next run instead of being postponed for a day.
 */
export async function runPurgeIfDue(
  dispatch: PurgeDispatch,
  now: string,
  storage?: Storage | null,
): Promise<Result<{ rev: number }> | null> {
  if (!shouldPurge(now, storage)) return null;
  const result = await dispatch({ type: 'purgeDue', now });
  if (result.ok) markPurged(now, storage);
  return result;
}
