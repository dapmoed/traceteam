/** Scheduling rules: placement, periods, resize, split, gap and merge (C5.2, §8). */
import type { Cycle, DateOnly, Period, WorkCalendar } from './model.ts';
import { addDays, isDateOnly, sortPeriods } from './model.ts';
import { nextWorkday, prevWorkday, shiftWorkday, workingDays, workingDaysBetween } from './calendar.ts';

/**
 * Validates periods of one cycle (T15): non-empty valid ranges, positive whole
 * work days, non-negative gap, first gap 0, no overlap or shared boundary day.
 * Returns an error message or null when valid.
 */
export function validatePeriods(periods: readonly Period[]): string | null {
  if (periods.length === 0) return null;
  const sorted = sortPeriods([...periods]);
  for (const p of sorted) {
    if (typeof p.id !== 'string' || p.id.length === 0) return 'Период без идентификатора';
    if (!isDateOnly(p.start) || !isDateOnly(p.end)) return 'Некорректные даты периода';
    if (p.start > p.end) return 'Период должен содержать хотя бы один рабочий день';
    if (!Number.isInteger(p.workDays) || p.workDays <= 0) return 'Период должен содержать хотя бы один рабочий день';
    if (!Number.isInteger(p.gapBefore) || p.gapBefore < 0) return 'Промежуток не может быть отрицательным';
  }
  if (sorted[0].gapBefore !== 0) return 'У первого периода промежуток должен быть равен нулю';
  const ids = new Set<string>();
  for (let i = 0; i < sorted.length; i++) {
    if (ids.has(sorted[i].id)) return 'Периоды имеют одинаковый идентификатор';
    ids.add(sorted[i].id);
    if (i > 0) {
      const prev = sorted[i - 1];
      // Inclusive dates: equal boundary day belongs to both periods → overlap
      if (sorted[i].start <= prev.end) {
        return 'Периоды одной работы не должны пересекаться или иметь общий граничный день';
      }
    }
  }
  return null;
}

export function assertValidPeriods(periods: readonly Period[]): void {
  const issue = validatePeriods(periods);
  if (issue) throw new Error(issue);
}

/**
 * Duration in working days from explicit duration, otherwise from estimate,
 * otherwise one day. C2/T15: duration(5, 1440, 480) === 5, duration(null, 720, 480) === 2.
 */
export function duration(requestedDays: number | null, estimateMin: number | null, standardDayMinutes = 480): number {
  if (requestedDays !== null && requestedDays !== undefined) {
    if (!Number.isFinite(requestedDays) || requestedDays <= 0) throw new Error('Длительность должна быть положительной');
    return Math.ceil(requestedDays);
  }
  if (estimateMin !== null && estimateMin !== undefined) {
    if (!Number.isFinite(estimateMin) || estimateMin < 0 || !Number.isInteger(estimateMin)) throw new Error('Некорректная оценка');
    if (estimateMin === 0) return 1;
    return Math.max(1, Math.ceil(estimateMin / standardDayMinutes));
  }
  return 1;
}

export interface PeriodSequenceSegment {
  workDays: number;
  gapBefore: number;
}

export function periodSegments(cycle: Cycle, standardDayMinutes = 480): PeriodSequenceSegment[] {
  const sorted = sortPeriods(cycle.periods);
  if (sorted.length === 0) {
    return [{ workDays: duration(cycle.requestedDays, cycle.estimateMin, standardDayMinutes), gapBefore: 0 }];
  }
  return sorted.map((p, i) => ({ workDays: p.workDays, gapBefore: i === 0 ? 0 : p.gapBefore }));
}

function requireEmployee(cycle: Cycle, fallback?: string | null): string {
  const emp = fallback ?? cycle.employeeId;
  if (!emp) throw new Error('План без исполнителя запрещён');
  return emp;
}

function nextWorkable(cal: WorkCalendar, employeeId: string, day: DateOnly): DateOnly {
  return nextWorkday(cal, employeeId, day);
}

function countWorking(cal: WorkCalendar, employeeId: string, start: DateOnly, end: DateOnly): number {
  if (start > end) return 0;
  return workingDays(cal, employeeId, { start, end }).length;
}

function lastWorkableOfSegment(cal: WorkCalendar, employeeId: string, start: DateOnly, workDays: number): DateOnly {
  // start is already a working day; advance workDays-1 working days
  return shiftWorkday(cal, employeeId, start, workDays - 1);
}

function makePeriodId(cycle: Cycle, used: Set<string>): string {
  let i = cycle.periods.length + 1;
  let id = `${cycle.id}-p${i}`;
  while (used.has(id)) {
    i++;
    id = `${cycle.id}-p${i}`;
  }
  used.add(id);
  return id;
}

/**
 * Materialize a sequence of (workDays, gapBefore) segments starting at `start`
 * for an employee. A non-working start snaps forward to the next available day.
 * Existing period ids are preserved in order when `idPool` is provided.
 */
export function materializePeriods(
  cycle: Cycle,
  segments: PeriodSequenceSegment[],
  employeeId: string,
  start: DateOnly,
  cal: WorkCalendar,
  idPool?: string[],
): Period[] {
  if (segments.length === 0) return [];
  const used = new Set(cycle.periods.map((p) => p.id));
  const startDay = nextWorkable(cal, employeeId, start);
  const periods: Period[] = [];
  let cursor = startDay;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (!Number.isInteger(seg.workDays) || seg.workDays <= 0) throw new Error('Период должен содержать хотя бы один рабочий день');
    if (!Number.isInteger(seg.gapBefore) || seg.gapBefore < 0) throw new Error('Промежуток не может быть отрицательным');
    const pStart = cursor;
    const pEnd = lastWorkableOfSegment(cal, employeeId, pStart, seg.workDays);
    const id = idPool && idPool[i] ? idPool[i] : makePeriodId(cycle, used);
    used.add(id);
    periods.push({
      id,
      start: pStart,
      end: pEnd,
      workDays: seg.workDays,
      gapBefore: i === 0 ? 0 : seg.gapBefore,
    });
    if (i < segments.length - 1) {
      const nextGap = segments[i + 1].gapBefore;
      cursor = shiftWorkday(cal, employeeId, pEnd, nextGap + 1);
    }
  }
  return periods;
}

/** Place a cycle on the first available working day at or after `start`. */
export function place(cycle: Cycle, employeeId: string, start: DateOnly, cal: WorkCalendar, standardDayMinutes = 480): Cycle {
  if (!employeeId) throw new Error('Не указан исполнитель');
  if (cycle.closedOn) throw new Error('Нельзя менять закрытый цикл');
  const segments = periodSegments(cycle, standardDayMinutes);
  const periods = materializePeriods(cycle, segments, employeeId, start, cal);
  assertValidPeriods(periods);
  return { ...cycle, employeeId, periods };
}

/** Split the period containing `day` into two parts, each at least one working day. */
export function split(cycle: Cycle, day: DateOnly, cal: WorkCalendar): Cycle {
  const employeeId = requireEmployee(cycle);
  if (cycle.closedOn) throw new Error('Нельзя менять закрытый цикл');
  const sorted = sortPeriods(cycle.periods);
  const idx = sorted.findIndex((p) => p.start <= day && p.end >= day);
  if (idx === -1) throw new Error('Нет периода на выбранной дате');
  const p = sorted[idx];
  const leftEnd = prevWorkday(cal, employeeId, addDays(day, -1));
  const rightStart = nextWorkday(cal, employeeId, day);
  if (leftEnd < p.start || rightStart > p.end) throw new Error('Нельзя разделить период: одна из частей пустая');
  const leftDays = countWorking(cal, employeeId, p.start, leftEnd);
  const rightDays = countWorking(cal, employeeId, rightStart, p.end);
  if (leftDays < 1 || rightDays < 1) throw new Error('Каждая часть периода должна содержать рабочий день');
  const used = new Set(sorted.map((x) => x.id));
  const newId = makePeriodId(cycle, used);
  const result: Period[] = [];
  sorted.forEach((cur, i) => {
    if (i !== idx) {
      result.push({ ...cur });
      return;
    }
    result.push({ ...cur, start: p.start, end: leftEnd, workDays: leftDays });
    result.push({
      id: newId,
      start: rightStart,
      end: p.end,
      workDays: rightDays,
      gapBefore: workingDaysBetween(cal, employeeId, leftEnd, rightStart),
    });
  });
  assertValidPeriods(result);
  return { ...cycle, periods: result };
}

/**
 * Resize only one edge of one period. Opposite edge and other periods stay put;
 * adjacent gaps are recalculated in working days. Zero-length and overlaps are rejected.
 */
export function resize(
  cycle: Cycle,
  periodId: string,
  edge: 'start' | 'end',
  day: DateOnly,
  cal: WorkCalendar,
): Cycle {
  const employeeId = requireEmployee(cycle);
  if (cycle.closedOn) throw new Error('Нельзя менять закрытый цикл');
  const sorted = sortPeriods(cycle.periods);
  const idx = sorted.findIndex((p) => p.id === periodId);
  if (idx === -1) throw new Error('Период не найден');
  const p = { ...sorted[idx] };
  if (edge === 'start') {
    const newStart = nextWorkday(cal, employeeId, day);
    if (newStart > p.end) throw new Error('Период должен содержать хотя бы один рабочий день');
    if (idx > 0 && newStart <= sorted[idx - 1].end) throw new Error('Периоды одной работы не должны пересекаться');
    p.start = newStart;
    p.workDays = countWorking(cal, employeeId, newStart, p.end);
    p.gapBefore = idx > 0 ? workingDaysBetween(cal, employeeId, sorted[idx - 1].end, newStart) : 0;
  } else {
    const newEnd = prevWorkday(cal, employeeId, day);
    if (newEnd < p.start) throw new Error('Период должен содержать хотя бы один рабочий день');
    if (idx < sorted.length - 1 && newEnd >= sorted[idx + 1].start) throw new Error('Периоды одной работы не должны пересекаться');
    p.end = newEnd;
    p.workDays = countWorking(cal, employeeId, p.start, newEnd);
    if (idx < sorted.length - 1) {
      sorted[idx + 1] = {
        ...sorted[idx + 1],
        gapBefore: workingDaysBetween(cal, employeeId, newEnd, sorted[idx + 1].start),
      };
    }
  }
  sorted[idx] = p;
  assertValidPeriods(sorted);
  return { ...cycle, periods: sorted };
}

/** Merge adjacent periods with zero gap (for manual gap editing). */
export function mergeAdjacent(cycle: Cycle, cal: WorkCalendar): Cycle {
  const employeeId = requireEmployee(cycle);
  const sorted = sortPeriods(cycle.periods);
  const out: Period[] = [];
  for (const p of sorted) {
    const prev = out[out.length - 1];
    if (prev) {
      const expectedNext = shiftWorkday(cal, employeeId, prev.end, 1);
      if (p.gapBefore === 0 && p.start === expectedNext) {
        prev.end = p.end;
        prev.workDays = countWorking(cal, employeeId, prev.start, prev.end);
        continue;
      }
    }
    out.push({ ...p });
  }
  assertValidPeriods(out);
  return { ...cycle, periods: out };
}

/** Merge one period with its immediately preceding adjacent period (gap 0). */
export function mergeWithPrevious(cycle: Cycle, periodId: string, cal: WorkCalendar): Cycle {
  const employeeId = requireEmployee(cycle);
  if (cycle.closedOn) throw new Error('Нельзя менять закрытый цикл');
  const sorted = sortPeriods(cycle.periods);
  const idx = sorted.findIndex((p) => p.id === periodId);
  if (idx === -1) throw new Error('Период не найден');
  if (idx === 0) throw new Error('Нельзя объединить первый период с предыдущим');
  const prev = sorted[idx - 1];
  const cur = sorted[idx];
  const expectedNext = shiftWorkday(cal, employeeId, prev.end, 1);
  if (cur.gapBefore !== 0 || cur.start !== expectedNext) {
    throw new Error('Объединять можно только соседние участки без перерыва');
  }
  const merged: Period = {
    ...prev,
    end: cur.end,
    workDays: prev.workDays + cur.workDays,
  };
  const periods = [...sorted.slice(0, idx - 1), merged, ...sorted.slice(idx + 1)];
  assertValidPeriods(periods);
  return { ...cycle, periods };
}

/**
 * Change the gap before a period (not the first), shifting it and following
 * periods. Setting gap 0 merges adjacent pieces back into one period; the
 * estimate and task identity never change.
 */
export function setGap(cycle: Cycle, periodId: string, gapBefore: number, cal: WorkCalendar): Cycle {
  if (!Number.isInteger(gapBefore) || gapBefore < 0) throw new Error('Некорректный промежуток');
  const employeeId = requireEmployee(cycle);
  if (cycle.closedOn) throw new Error('Нельзя менять закрытый цикл');
  const sorted = sortPeriods(cycle.periods);
  const idx = sorted.findIndex((p) => p.id === periodId);
  if (idx <= 0) throw new Error('Нельзя изменить промежуток перед первым периодом');
  const prev = sorted[idx - 1];
  const tail = sorted.slice(idx).map((x, j) => ({
    workDays: x.workDays,
    gapBefore: j === 0 ? gapBefore : x.gapBefore,
  }));
  const firstTailStart = shiftWorkday(cal, employeeId, prev.end, gapBefore + 1);
  const rebuilt = materializePeriods(
    cycle,
    tail,
    employeeId,
    firstTailStart,
    cal,
    sorted.slice(idx).map((x) => x.id),
  );
  rebuilt[0] = { ...rebuilt[0], gapBefore };
  if (gapBefore === 0) {
    // Adjacent pieces without a gap become one period again
    const merged: Period = {
      ...prev,
      end: rebuilt[0].end,
      workDays: prev.workDays + rebuilt[0].workDays,
    };
    const periods = [...sorted.slice(0, idx - 1), merged, ...rebuilt.slice(1)];
    assertValidPeriods(periods);
    return { ...cycle, periods };
  }
  const periods = [...sorted.slice(0, idx), ...rebuilt];
  assertValidPeriods(periods);
  return { ...cycle, periods };
}
