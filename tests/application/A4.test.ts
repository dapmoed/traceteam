import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { makeDemo } from '../../src/dev/demo';
import { makeEmptyWorkspace, EMPTY_ROLE_IDS } from '../../src/dev/empty';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore } from '../../src/application/store';
import { previewCalendarImport } from '../../src/application/calendarChanges';
import {
  CALENDAR_SOURCE_UNAVAILABLE,
  calendarSourceUrl,
  fetchCalendarSource,
  isApprovedCalendarSourceUrl,
  previewCalendar,
} from '../../src/integrations/xmlcalendar';
import type { ImportedDay } from '../../src/domain/model';

const fixture = () => readFileSync(resolve(process.cwd(), 'tests/fixtures/calendar/ru-2026.json'), 'utf8');
const demo = () => makeDemo(42, '2026-12-09');

/** Synthetic year in the official compact XMLCalendar feed format. */
function compactYear(): string {
  const months = [];
  for (let month = 1; month <= 12; month += 1) {
    const limit = new Date(Date.UTC(2026, month, 0)).getUTCDate();
    const off: string[] = [];
    for (let day = 1; day <= limit; day += 1) {
      const weekday = new Date(Date.UTC(2026, month - 1, day)).getUTCDay();
      // June 13 stays a working Saturday in the synthetic complete year.
      if ((weekday === 0 || weekday === 6) && !(month === 6 && day === 13)) off.push(String(day));
    }
    if (month === 1) {
      for (let day = 1; day <= 8; day += 1) if (!off.includes(String(day))) off.push(String(day));
      off.push('9+');
      off.sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
    }
    if (month === 11) {
      off.push('3*');
      off.sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
    }
    months.push({ month, days: off.join(',') });
  }
  return JSON.stringify({ year: 2026, months, statistic: { workdays: 247, holidays: 118 } });
}

function day(dayValue: string, kind: ImportedDay['kind'], minutes: number): ImportedDay {
  return { day: dayValue, kind, minutes, label: null, year: 2026, source: 'xmlcalendar.ru' };
}

async function plannedWorkspace() {
  const ws = makeEmptyWorkspace('2026-01-12');
  const adapter = createFakeAdapter(ws);
  const store = new WorkspaceStore(adapter, ws, { today: () => '2026-01-12' });
  const res = await store.dispatch({
    type: 'createEmployee',
    fullName: 'Иванов Илья',
    roleId: EMPTY_ROLE_IDS.analyst,
    color: '#F59799',
  });
  expect(res.ok).toBe(true);
  const employee = store.getWorkspace().employees[0];
  return { store, adapter, employee };
}

async function addWork(store: WorkspaceStore, employeeId: string, title: string, estimateMin: number, requestedDays: number) {
  const created = await store.dispatch({
    type: 'createAtomic',
    input: { title, employeeId, estimateMin, requestedDays },
  });
  expect(created.ok).toBe(true);
  const task = store.getWorkspace().tasks.find((t) => t.title === title)!;
  const placed = await store.dispatch({
    type: 'placeCycle',
    taskId: task.id,
    employeeId,
    start: '2026-01-12',
  });
  expect(placed.ok).toBe(true);
  return task;
}

describe('A4 review #04: order, atomicity and replacement of the calendar import', () => {
  it('writes calendar_import before its days and rejects one bad row without side effects', async () => {
    const ws = demo();
    const adapter = createFakeAdapter(ws);
    const store = new WorkspaceStore(adapter, ws, { today: () => '2026-12-09' });
    const preview = previewCalendar(fixture(), 2026, 'ru', ws);
    const before = store.getWorkspace();

    const bad = await store.dispatch({
      type: 'importCalendar',
      year: 2026,
      country: 'ru',
      source: 'xmlcalendar.ru',
      importedAt: '2026-12-09T09:00:00.000Z',
      days: [
        { day: '2026-11-03', kind: 'short', minutes: 420, label: null },
        { day: '2026-11-04', kind: 'holiday', minutes: 0, label: null },
        { day: '2026-11-05', kind: 'workday', minutes: -5, label: null },
      ],
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.code).toBe('VALIDATION_ERROR');
    expect(adapter.calls).toHaveLength(0);
    expect(store.getWorkspace()).toEqual(before);

    const ok = await store.dispatch({
      type: 'importCalendar',
      year: 2026,
      country: 'ru',
      source: 'xmlcalendar.ru',
      importedAt: '2026-12-09T09:00:00.000Z',
      days: preview.days.map((d) => ({ day: d.day, kind: d.kind, minutes: d.minutes, label: d.label })),
    });
    expect(ok.ok).toBe(true);
    const call = adapter.calls[0];
    expect(call.writes[0].entity).toBe('calendar_import');
    expect(call.writes[1].entity).toBe('calendar_day');
    expect(store.getWorkspace().calendar.imports['2026-11-03']?.kind).toBe('short');
  });

  it('a second version of the year removes missing import days and keeps overrides and other years', async () => {
    const ws = demo();
    ws.calendar.imports = {
      '2025-01-01': { day: '2025-01-01', kind: 'holiday', minutes: 0, label: 'Новый год', year: 2025, source: 'xmlcalendar.ru' },
    };
    ws.calendar.overrides = {
      '2026-11-04': { day: '2026-11-04', kind: 'workday', minutes: 480, label: 'Рабочий день' },
    };
    const adapter = createFakeAdapter(ws);
    const store = new WorkspaceStore(adapter, ws, { today: () => '2026-12-09' });
    const preview = previewCalendar(fixture(), 2026, 'ru', ws);
    const allDays = preview.days.map((d) => ({ day: d.day, kind: d.kind, minutes: d.minutes, label: d.label }));
    const first = await store.dispatch({
      type: 'importCalendar',
      year: 2026,
      country: 'ru',
      source: 'xmlcalendar.ru',
      importedAt: '2026-12-09T09:00:00.000Z',
      days: allDays,
    });
    expect(first.ok).toBe(true);
    expect(store.getWorkspace().calendar.imports['2026-11-04']?.kind).toBe('holiday');

    // The new version of the year no longer has the November 4 exception.
    const second = await store.dispatch({
      type: 'importCalendar',
      year: 2026,
      country: 'ru',
      source: 'xmlcalendar.ru',
      importedAt: '2026-12-09T10:00:00.000Z',
      days: allDays.filter((d) => d.day !== '2026-11-04'),
    });
    expect(second.ok).toBe(true);
    const next = store.getWorkspace();
    expect(next.calendar.imports['2026-11-04']).toBeUndefined();
    expect(next.calendar.imports['2026-11-03']?.kind).toBe('short');
    expect(next.calendar.imports['2025-01-01']?.year).toBe(2025);
    expect(next.calendar.overrides['2026-11-04']?.kind).toBe('workday');
    expect(next.calendarImports).toHaveLength(2);
    const secondCall = adapter.calls[1];
    expect(secondCall.writes.some((w) => w.entity === 'calendar_day' && w.op === 'delete' && w.id === '2026-11-04')).toBe(true);
  });
});

describe('A4 review #24: calendar conflicts and selected moves', () => {
  it('shows previous and recalculated bounds, moves only the selected work', async () => {
    const { store, employee } = await plannedWorkspace();
    const first = await addWork(store, employee.id, 'Первая работа', 480, 1);
    const second = await addWork(store, employee.id, 'Вторая работа', 480, 1);
    const before = store.getWorkspace();
    expect(before.cycles.find((c) => c.taskId === first.id)!.periods[0].start).toBe('2026-01-12');
    expect(before.cycles.find((c) => c.taskId === second.id)!.periods[0].start).toBe('2026-01-12');

    const holiday = day('2026-01-12', 'holiday', 0);
    const plan = previewCalendarImport(before, 2026, [holiday]);
    expect(plan.conflicts).toHaveLength(2);
    expect(plan.moves).toHaveLength(2);
    const firstConflict = plan.conflicts.find((c) => c.taskId === first.id)!;
    expect(firstConflict.resolvable).toBe(true);
    expect(firstConflict.beforePeriods[0].start).toBe('2026-01-12');
    expect(firstConflict.afterPeriods?.[0].start).toBe('2026-01-13');
    expect(firstConflict.suggestedDay).toBe('2026-01-13');
    expect(firstConflict.message).toContain('Первая работа');
    const selected = plan.moves.find((m) => m.taskId === first.id)!;

    const res = await store.dispatch({
      type: 'importCalendar',
      year: 2026,
      country: 'ru',
      source: 'xmlcalendar.ru',
      importedAt: '2026-01-12T09:00:00.000Z',
      days: [{ day: holiday.day, kind: holiday.kind, minutes: holiday.minutes, label: holiday.label }],
      moves: [selected],
    });
    expect(res.ok).toBe(true);
    const next = store.getWorkspace();
    expect(next.calendar.imports['2026-01-12']?.kind).toBe('holiday');
    expect(next.cycles.find((c) => c.taskId === first.id)!.periods[0].start).toBe('2026-01-13');
    // The unselected work keeps its previous bounds.
    expect(next.cycles.find((c) => c.taskId === second.id)!.periods[0].start).toBe('2026-01-12');
  });

  it('marks the move as not resolvable when no working day is available', async () => {
    const { store, employee } = await plannedWorkspace();
    await addWork(store, employee.id, 'Работа без дня', 480, 1);
    const ws = store.getWorkspace();
    // The old calendar had a working exception on that day; the new import
    // removes it and leaves no working day at all.
    ws.calendar.weeklyMinutes = [0, 0, 0, 0, 0, 0, 0];
    ws.calendar.imports = {
      ...ws.calendar.imports,
      '2026-01-12': { day: '2026-01-12', kind: 'workday', minutes: 480, label: null, year: 2026, source: 'xmlcalendar.ru' },
    };
    const plan = previewCalendarImport(ws, 2026, [day('2026-01-12', 'holiday', 0)]);
    expect(plan.conflicts).toHaveLength(1);
    expect(plan.conflicts[0].resolvable).toBe(false);
    expect(plan.conflicts[0].suggestedDay).toBeNull();
    expect(plan.conflicts[0].afterPeriods).toBeNull();
    expect(plan.moves).toHaveLength(0);
  });
});

describe('A4 review #25: working week and the approved online source', () => {
  it('changes the working week, rejects invalid values and keeps a no-op free of revisions', async () => {
    const ws = makeEmptyWorkspace('2026-01-12');
    const adapter = createFakeAdapter(ws);
    const store = new WorkspaceStore(adapter, ws, { today: () => '2026-01-12' });

    const saturday = await store.dispatch({ type: 'setCalendarWeek', weekday: 5, minutes: 240 });
    expect(saturday.ok).toBe(true);
    expect(store.getWorkspace().calendar.weeklyMinutes).toEqual([480, 480, 480, 480, 480, 240, 0]);
    expect(adapter.calls[0].writes[0].entity).toBe('calendar_weekly');
    const rev = store.getWorkspace().rev;

    const noop = await store.dispatch({ type: 'setCalendarWeek', weekday: 5, minutes: 240 });
    expect(noop.ok).toBe(true);
    expect(store.getWorkspace().rev).toBe(rev);
    expect(adapter.calls).toHaveLength(1);

    const badDay = await store.dispatch({ type: 'setCalendarWeek', weekday: 7, minutes: 480 });
    expect(badDay.ok).toBe(false);
    const badMinutes = await store.dispatch({ type: 'setCalendarWeek', weekday: 0, minutes: -10 });
    expect(badMinutes.ok).toBe(false);

    // Turning every day off is rejected before any partial write.
    for (let weekday = 0; weekday < 6; weekday += 1) {
      const off = await store.dispatch({ type: 'setCalendarWeek', weekday, minutes: 0 });
      if (weekday < 5) expect(off.ok).toBe(true);
      else expect(off.ok).toBe(false);
    }
    expect(store.getWorkspace().calendar.weeklyMinutes.slice(0, 5)).toEqual([0, 0, 0, 0, 0]);
    expect(store.getWorkspace().calendar.weeklyMinutes[5]).toBe(240);
  });

  it('parses the official compact XMLCalendar feed and reports unknown markers', () => {
    const ws = demo();
    const parsed = previewCalendar(compactYear(), 2026, 'ru', ws);
    expect(parsed.blockingIssues).toEqual([]);
    expect(parsed.issues.join(' ')).toContain('регион');
    expect(parsed.regionConfirmed).toBe(false);
    expect(parsed.summary.total).toBe(365);
    const transfer = parsed.days.find((d) => d.day === '2026-01-09')!;
    expect(transfer.kind).toBe('weekend');
    expect(transfer.label).toBe('Перенесённый выходной');
    const shortened = parsed.days.find((d) => d.day === '2026-11-03')!;
    expect(shortened.kind).toBe('short');
    expect(shortened.minutes).toBe(420);
    const workingSaturday = parsed.days.find((d) => d.day === '2026-06-13')!;
    expect(workingSaturday.kind).toBe('working_weekend');
    const changed = parsed.changes.find((c) => c.day === '2026-01-09')!;
    expect(changed.marker).toBe('+');

    const broken = JSON.parse(compactYear()) as { months: Array<{ month: number; days: string }> };
    broken.months[0].days = `${broken.months[0].days},9?`;
    const invalid = previewCalendar(JSON.stringify(broken), 2026, 'ru', ws);
    expect(invalid.blockingIssues.join(' ')).toContain('Неизвестный день или маркер');
    expect(invalid.ok).toBe(false);
  });

  it('loads only the approved URL and keeps an offline error clear', async () => {
    expect(calendarSourceUrl(2026)).toBe('https://xmlcalendar.ru/data/ru/2026/calendar.json');
    expect(isApprovedCalendarSourceUrl('https://xmlcalendar.ru/data/ru/2026/calendar.json')).toBe(true);
    expect(isApprovedCalendarSourceUrl('http://xmlcalendar.ru/data/ru/2026/calendar.json')).toBe(false);
    expect(isApprovedCalendarSourceUrl('https://example.com/data/ru/2026/calendar.json')).toBe(false);
    expect(isApprovedCalendarSourceUrl('https://xmlcalendar.ru/data/ru/2026/other.json')).toBe(false);
    expect(isApprovedCalendarSourceUrl('https://xmlcalendar.ru/data/ru/2026/calendar.json?x=1')).toBe(false);

    const fetcher = (async (url: string) => {
      expect(url).toBe('https://xmlcalendar.ru/data/ru/2026/calendar.json');
      return new Response(compactYear(), { status: 200 });
    }) as unknown as typeof fetch;
    const loaded = await fetchCalendarSource(2026, fetcher);
    expect(loaded.ok).toBe(true);
    if (loaded.ok) expect(loaded.text).toContain('"year":2026');

    const offline = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    const failed = await fetchCalendarSource(2026, offline);
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error).toBe(CALENDAR_SOURCE_UNAVAILABLE);

    const serverError = (async () => new Response('no', { status: 503 })) as unknown as typeof fetch;
    const rejected = await fetchCalendarSource(2026, serverError);
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.error).toContain('503');
  });
});
