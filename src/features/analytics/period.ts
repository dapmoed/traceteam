/** The period of the analytics report: shared by the desktop dashboard and the phone (T31, R23). */
import type { DateOnly } from '../../domain/model';
import { addDays } from '../../domain/model';

export const MONTHS = [
  'января',
  'февраля',
  'марта',
  'апреля',
  'мая',
  'июня',
  'июля',
  'августа',
  'сентября',
  'октября',
  'ноября',
  'декабря',
];

/** Monday of the week of the day. */
export function startOfWeek(day: DateOnly): DateOnly {
  const weekday = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
  return addDays(day, -weekday);
}

export function isValidDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/** Length of the period in calendar days, both ends included. */
export function periodDays(from: DateOnly, to: DateOnly): number {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end)) return 1;
  return Math.max(1, Math.round((end - start) / 86_400_000) + 1);
}

/** Period of the screen: "7–13 декабря 2026", "8 декабря 2026". */
export function periodLabel(from: DateOnly, to: DateOnly): string {
  const [fromYear, fromMonth, fromDay] = from.split('-').map(Number);
  const [toYear, toMonth, toDay] = to.split('-').map(Number);
  const month = MONTHS[toMonth - 1] ?? '';
  const fromMonthName = MONTHS[fromMonth - 1] ?? '';
  if (from === to) {
    return `${fromDay} ${fromMonthName} ${fromYear}`;
  }
  if (fromMonth === toMonth && fromYear === toYear) {
    return `${fromDay}–${toDay} ${month} ${toYear}`;
  }
  if (fromYear === toYear) {
    return `${fromDay} ${fromMonthName} – ${toDay} ${month} ${toYear}`;
  }
  return `${fromDay}.${fromMonth}.${fromYear} — ${toDay}.${toMonth}.${toYear}`;
}

/** The previous non-overlapping interval of the same length. */
export function previousPeriod(from: DateOnly, to: DateOnly): { from: DateOnly; to: DateOnly } {
  const length = periodDays(from, to);
  return { from: addDays(from, -length), to: addDays(from, -1) };
}
