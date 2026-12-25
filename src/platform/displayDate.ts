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

/**
 * Formats an instant (ISO timestamp) as the local date of the device and the
 * local clock time, without changing the stored value (R22). The date part
 * follows the user preference; the time is converted to the given time zone
 * or to the time zone of the device.
 */
export function formatDisplayMoment(value: string, timeZone?: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('ru-RU', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
  } catch {
    return formatDisplayTimestamp(value);
  }
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const hour = get('hour');
  const minute = get('minute');
  if (!year || !month || !day || !hour || !minute) return value;
  const localDay = `${year}-${month}-${day}`;
  return `${formatDisplayDate(localDay)} ${hour}:${minute}`;
}

export function formatLocalDate(date: Date): string {
  return formatDisplayDate(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`);
}

/** The local calendar day of the main machine (YYYY-MM-DD), never UTC. */
export function localDateString(date: Date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
