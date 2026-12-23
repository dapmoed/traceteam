import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { makeDemo } from '../../src/dev/demo';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore } from '../../src/application/store';
import {
  DAY_MARKERS,
  holidayName,
  importWrites,
  isKnownHolidayName,
  previewCalendar,
  RU_HOLIDAY_NAMES,
} from '../../src/integrations/xmlcalendar';
import { capacity } from '../../src/domain/calendar';
import type { Workspace } from '../../src/domain/model';

const fixture = (name = 'ru-2026.json') =>
  readFileSync(resolve(process.cwd(), 'tests/fixtures/calendar', name), 'utf8');

const demo = () => makeDemo(42, '2026-12-09');

function clone(value: Workspace): Workspace {
  return JSON.parse(JSON.stringify(value)) as Workspace;
}

describe('T24 preview of the Russian calendar', () => {
  it('T24 reads a complete year and marks holidays, shortened days and working Saturdays', () => {
    const ws = demo();
    const preview = previewCalendar(fixture(), 2026, 'ru', ws);
    expect(preview.issues).toEqual([]);
    expect(preview.regionConfirmed).toBe(true);
    expect(preview.summary.total).toBe(365);

    const nov3 = preview.changes.find((c) => c.day === '2026-11-03')!;
    expect(nov3.kind).toBe('short');
    expect(nov3.minutes).toBe(420);
    expect(nov3.marker).toBe('*');

    const nov4 = preview.changes.find((c) => c.day === '2026-11-04')!;
    expect(nov4.kind).toBe('holiday');
    expect(nov4.label).toBe('День народного единства');
    expect(nov4.minutes).toBe(0);

    const dec31 = preview.changes.find((c) => c.day === '2026-12-31')!;
    expect(dec31.kind).toBe('weekend');
    expect(dec31.minutes).toBe(0);

    // Saturdays that are not days off become working days of the year.
    const saturday = preview.changes.find((c) => c.day === '2026-06-13')!;
    expect(saturday.kind).toBe('working_weekend');
    expect(saturday.minutes).toBe(480);
    expect(preview.summary.workingSaturdays).toBeGreaterThanOrEqual(2);
  });

  it('T24 the imported shortened day changes the capacity of the working week', () => {
    const ws = demo();
    const preview = previewCalendar(fixture(), 2026, 'ru', ws);
    const cal = { ...ws.calendar, imports: Object.fromEntries(preview.days.map((d) => [d.day, d])) };
    const employee = ws.employees[0].id;
    expect(capacity(cal, employee, '2026-11-03')).toBe(420);
    expect(capacity(cal, employee, '2026-11-04')).toBe(0);
    expect(capacity(cal, employee, '2026-12-31')).toBe(0);
  });

  it('T24 the preview does not change the working database', () => {
    const ws = demo();
    const before = clone(ws);
    previewCalendar(fixture(), 2026, 'ru', ws);
    expect(ws).toEqual(before);
  });

  it('T24 reports a wrong year, a repeated month and an invalid day number', () => {
    const ws = demo();
    const wrongYear = previewCalendar(fixture(), 2027, 'ru', ws);
    expect(wrongYear.issues.join(' ')).toContain('2026');

    const parsed = JSON.parse(fixture()) as { months: unknown[] };
    parsed.months.push(parsed.months[0]);
    const duplicate = previewCalendar(JSON.stringify(parsed), 2026, 'ru', ws);
    expect(duplicate.issues.join(' ')).toContain('повторяется');

    const broken = JSON.parse(fixture()) as { months: Array<{ days: Array<{ day: number }> }> };
    broken.months[0].days[0].day = 45;
    const invalid = previewCalendar(JSON.stringify(broken), 2026, 'ru', ws);
    expect(invalid.issues.join(' ')).toContain('Недопустимое число дня');
  });

  it('T24 an unknown format and a file without a region are reported', () => {
    const ws = demo();
    const unknown = previewCalendar('<?xml version="1.0"?><calendar/>', 2026, 'ru', ws);
    expect(unknown.ok).toBe(false);
    expect(unknown.issues.join(' ')).toContain('Неизвестный формат');
    expect(unknown.days).toHaveLength(0);

    const parsed = JSON.parse(fixture()) as Record<string, unknown>;
    delete parsed.country;
    const withoutRegion = previewCalendar(JSON.stringify(parsed), 2026, 'ru', ws);
    expect(withoutRegion.regionConfirmed).toBe(false);
    expect(withoutRegion.issues.join(' ')).toContain('регион');
  });

  it('T24 the region of another country is not accepted silently', () => {
    const ws = demo();
    const preview = previewCalendar(fixture(), 2026, 'by', ws);
    expect(preview.regionConfirmed).toBe(false);
    expect(preview.issues.join(' ')).toContain('не совпадает');
  });

  it('T24 the holiday reference is verifiable and unknown names are kept as given', () => {
    expect(isKnownHolidayName('День Победы')).toBe(true);
    expect(isKnownHolidayName('день победы')).toBe(true);
    expect(isKnownHolidayName('День рождения команды')).toBe(false);
    expect(holidayName('День Победы')).toBe('День Победы');
    expect(holidayName('День рождения команды')).toBeNull();
    expect(RU_HOLIDAY_NAMES).toContain('День народного единства');
    expect(DAY_MARKERS.short).toBe('*');
  });

  it('T24 a manual correction keeps priority over the import', () => {
    const ws = demo();
    ws.calendar.overrides = {
      ...ws.calendar.overrides,
      '2026-11-04': { day: '2026-11-04', kind: 'workday', minutes: 480, label: 'Рабочий день по решению команды' },
    };
    const preview = previewCalendar(fixture(), 2026, 'ru', ws);
    const change = preview.changes.find((c) => c.day === '2026-11-04')!;
    expect(change.manual).toBe(true);
    const writes = importWrites(preview, 'import-1');
    expect(writes.find((w) => w.day === '2026-11-04')).toBeUndefined();
    expect(writes.length).toBe(preview.days.length - 1);
  });

  it('T24 the import is applied only by an explicit command and keeps the manual corrections', async () => {
    const ws = demo();
    ws.calendar.overrides = {
      ...ws.calendar.overrides,
      '2026-11-04': { day: '2026-11-04', kind: 'workday', minutes: 480, label: 'Рабочий день' },
    };
    const adapter = createFakeAdapter(ws);
    const store = new WorkspaceStore(adapter, ws);
    const preview = previewCalendar(fixture(), 2026, 'ru', ws);
    const res = await store.dispatch({
      type: 'importCalendar',
      year: 2026,
      country: 'ru',
      source: 'xmlcalendar.ru',
      importedAt: '2026-12-09T09:00:00.000Z',
      days: preview.days.map((d) => ({ day: d.day, kind: d.kind, minutes: d.minutes, label: d.label })),
    });
    expect(res.ok).toBe(true);
    const next = store.getWorkspace();
    expect(next.calendar.imports['2026-11-03']?.kind).toBe('short');
    expect(next.calendar.imports['2026-11-04']?.kind).toBe('holiday');
    // The manual correction is still the leading source for that day.
    expect(next.calendar.overrides['2026-11-04']?.kind).toBe('workday');
    expect(next.calendarImports).toHaveLength(1);
  });
});
