import type { DateOnly } from '../domain/model';
import { loadPreferences, PREFERENCES_KEY, type DateFormat } from './preferences';

let cachedRaw: string | null | undefined;
let cachedFormat: DateFormat = 'dd.MM.yyyy';

function currentFormat(): DateFormat {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(PREFERENCES_KEY);
    if (raw !== cachedRaw) {
      cachedRaw = raw;
      cachedFormat = loadPreferences().general.dateFormat;
    }
  } catch {
    cachedFormat = 'dd.MM.yyyy';
  }
  return cachedFormat;
}

/** Date-only display follows the preference without changing stored dates or export formats. */
export function formatDisplayDate(day: DateOnly, short = false): string {
  const [year, month, date] = day.split('-');
  const format = currentFormat();
  if (format === 'yyyy-MM-dd') return short ? `${month}-${date}` : `${year}-${month}-${date}`;
  const separator = format === 'dd/MM/yyyy' ? '/' : '.';
  return short ? `${date}${separator}${month}` : `${date}${separator}${month}${separator}${year}`;
}

/** Preserve the timestamp's displayed clock time while formatting its date. */
export function formatDisplayTimestamp(value: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(value);
  return match ? `${formatDisplayDate(match[1])} ${match[2]}` : value;
}

export function formatLocalDate(date: Date): string {
  return formatDisplayDate(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`);
}

/** The local calendar day of the main machine (YYYY-MM-DD), never UTC. */
export function localDateString(date: Date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
