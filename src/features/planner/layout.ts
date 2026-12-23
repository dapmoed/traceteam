/** Planner lane packing (C5.3) and date-range helpers. */
import type { DateOnly, Period, Range } from '../../domain/model';
import { eachDay } from '../../domain/model';

export interface Lane {
  periodId: string;
  row: number;
}

export interface PackablePeriod extends Period {
  taskId?: string;
}

/**
 * Pack periods of one employee into non-overlapping sub-rows.
 * Sorted by start, end, taskId, periodId. A period takes the first row whose
 * previous end is strictly before its start, otherwise opens a new row.
 */
export function pack(periods: PackablePeriod[]): Lane[] {
  const sorted = [...periods].sort((a, b) => {
    if (a.start !== b.start) return a.start < b.start ? -1 : 1;
    if (a.end !== b.end) return a.end < b.end ? -1 : 1;
    const ta = a.taskId ?? '';
    const tb = b.taskId ?? '';
    if (ta !== tb) return ta < tb ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const rowEnds: DateOnly[] = [];
  const lanes: Lane[] = [];
  for (const p of sorted) {
    let row = rowEnds.findIndex((end) => end < p.start);
    if (row === -1) {
      row = rowEnds.length;
      rowEnds.push(p.end);
    } else {
      rowEnds[row] = p.end;
    }
    lanes.push({ periodId: p.id, row });
  }
  return lanes;
}

export function laneCount(periods: PackablePeriod[]): number {
  const lanes = pack(periods);
  return lanes.reduce((m, l) => Math.max(m, l.row + 1), 0);
}

const MONTHS_GENITIVE = [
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

const MONTHS_NOMINATIVE = [
  'Январь',
  'Февраль',
  'Март',
  'Апрель',
  'Май',
  'Июнь',
  'Июль',
  'Август',
  'Сентябрь',
  'Октябрь',
  'Ноябрь',
  'Декабрь',
];

export function monthName(month: number, style: 'nominative' | 'genitive' = 'nominative'): string {
  return (style === 'nominative' ? MONTHS_NOMINATIVE : MONTHS_GENITIVE)[month - 1] ?? '';
}

export interface MonthSpan {
  year: number;
  month: number;
  label: string;
  days: DateOnly[];
  startIndex: number;
}

export function monthsInRange(range: Range): MonthSpan[] {
  const days = eachDay(range.start, range.end);
  const spans: MonthSpan[] = [];
  let current: MonthSpan | null = null;
  days.forEach((day, index) => {
    const [y, m] = day.split('-').map(Number);
    if (!current || current.year !== y || current.month !== m) {
      current = { year: y, month: m, label: `${monthName(m)} ${y}`, days: [], startIndex: index };
      spans.push(current);
    }
    current.days.push(day);
  });
  return spans;
}

/** Title like «Ноябрь — декабрь 2026». */
export function rangeTitle(range: Range): string {
  const spans = monthsInRange(range);
  if (spans.length === 0) return '';
  const first = spans[0];
  const last = spans[spans.length - 1];
  if (spans.length === 1) return `${first.label}`;
  if (first.year === last.year) {
    const a = MONTHS_NOMINATIVE[first.month - 1];
    const b = MONTHS_NOMINATIVE[last.month - 1].toLowerCase();
    return `${a} — ${b} ${last.year}`;
  }
  return `${first.label} — ${MONTHS_NOMINATIVE[last.month - 1].toLowerCase()} ${last.year}`;
}

export function stripForRuDate(day: DateOnly): string {
  const [, m, d] = day.split('-').map(Number);
  return `${d} ${MONTHS_GENITIVE[m - 1]}`;
}

/** Two-month range ending with the month containing `anchor` (previous + current month). */
export function twoMonthRange(anchor: DateOnly): Range {
  const [y, m] = anchor.split('-').map(Number);
  const prevM = m === 1 ? 12 : m - 1;
  const prevY = m === 1 ? y - 1 : y;
  const start = `${String(prevY).padStart(4, '0')}-${String(prevM).padStart(2, '0')}-01`;
  const endMonthDays = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const end = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(endMonthDays).padStart(2, '0')}`;
  return { start, end };
}

export function shiftMonths(range: Range, delta: number): Range {
  const [y, m] = range.start.split('-').map(Number);
  const total = y * 12 + (m - 1) + delta;
  const y1 = Math.floor(total / 12);
  const m1 = (total % 12) + 1;
  const total2 = y1 * 12 + (m1 - 1) + 1;
  const y2 = Math.floor(total2 / 12);
  const m2 = (total2 % 12) + 1;
  const start = `${String(y1).padStart(4, '0')}-${String(m1).padStart(2, '0')}-01`;
  const endDays = new Date(Date.UTC(y2, m2, 0)).getUTCDate();
  const end = `${String(y2).padStart(4, '0')}-${String(m2).padStart(2, '0')}-${String(endDays).padStart(2, '0')}`;
  return { start, end };
}
