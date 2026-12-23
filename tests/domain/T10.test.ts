import { describe, expect, it } from 'vitest';
import { capacity, dayCapacity, shiftWorkday, validateCalendar, workingDays } from '../../src/domain/calendar';
import { addDays, type Absence, type WorkCalendar } from '../../src/domain/model';

function makeCal(overrides: Partial<WorkCalendar> = {}): WorkCalendar {
  return {
    weeklyMinutes: [480, 480, 480, 480, 480, 0, 0],
    imports: {},
    overrides: {},
    absences: [],
    ...overrides,
  };
}

function absence(id: string, typeId: string, start: string, end: string): Absence {
  return { id, employeeId: 'emp-1', typeId, start, end, comment: null };
}

describe('T10 working calendar and exceptions', () => {
  it('T10 day off gives zero capacity', () => {
    const cal = makeCal({ absences: [absence('a1', 'day_off', '2026-12-09', '2026-12-09')] });
    expect(capacity(cal, 'emp-1', '2026-12-09', ['day_off'])).toBe(0);
    expect(capacity(makeCal(), 'emp-1', '2026-12-09')).toBe(480);
    const days = workingDays(cal, 'emp-1', { start: '2026-12-07', end: '2026-12-11' }, ['day_off']);
    expect(days).toEqual(['2026-12-07', '2026-12-08', '2026-12-10', '2026-12-11']);
  });

  it('T10 non-unavailable absence type does not block planning', () => {
    const cal = makeCal({ absences: [absence('a1', 'other', '2026-12-09', '2026-12-09')] });
    expect(capacity(cal, 'emp-1', '2026-12-09', ['day_off'])).toBe(480);
    expect(capacity(cal, 'emp-1', '2026-12-09', ['other'])).toBe(0);
  });

  it('T10 holiday has zero capacity and is skipped by shiftWorkday', () => {
    const cal = makeCal({
      imports: {
        '2026-12-31': { day: '2026-12-31', kind: 'holiday', minutes: 0, label: 'Новый год', year: 2026, source: 'rf' },
      },
    });
    expect(capacity(cal, 'emp-1', '2026-12-31')).toBe(0);
    expect(dayCapacity(cal, '2026-12-31')).toBe(0);
    // Wednesday 30 Dec + 2 working days skips holiday 31 Dec and weekend -> Monday 4 Jan
    expect(shiftWorkday(cal, 'emp-1', '2026-12-30', 2)).toBe('2027-01-04');
  });

  it('T10 shortened day capacity is 420 minutes', () => {
    const withStored = makeCal({
      imports: { '2026-12-11': { day: '2026-12-11', kind: 'short', minutes: 420, label: null, year: 2026, source: 'rf' } },
    });
    expect(capacity(withStored, 'emp-1', '2026-12-11')).toBe(420);
    const withoutStored = makeCal({
      overrides: { '2026-12-11': { day: '2026-12-11', kind: 'short', minutes: 0, label: null } },
    });
    expect(capacity(withoutStored, 'emp-1', '2026-12-11')).toBe(420);
    // stored minutes can reduce the shortened day further, but not exceed standard − 60
    const smaller = makeCal({
      overrides: { '2026-12-11': { day: '2026-12-11', kind: 'short', minutes: 360, label: null } },
    });
    expect(capacity(smaller, 'emp-1', '2026-12-11')).toBe(360);
  });

  it('T10 working Saturday counts as a working day', () => {
    const cal = makeCal({
      overrides: { '2026-12-12': { day: '2026-12-12', kind: 'working_weekend', minutes: 480, label: null } },
      imports: { '2026-12-12': { day: '2026-12-12', kind: 'working_weekend', minutes: 480, label: null, year: 2026, source: 'rf' } },
    });
    expect(capacity(cal, 'emp-1', '2026-12-12')).toBe(480);
    expect(workingDays(cal, 'emp-1', { start: '2026-12-11', end: '2026-12-14' })).toEqual([
      '2026-12-11',
      '2026-12-12',
      '2026-12-14',
    ]);
    // Friday + 1 working day is Saturday, +2 is Monday
    expect(shiftWorkday(cal, 'emp-1', '2026-12-11', 1)).toBe('2026-12-12');
    expect(shiftWorkday(cal, 'emp-1', '2026-12-11', 2)).toBe('2026-12-14');
    expect(shiftWorkday(cal, 'emp-1', '2026-12-14', -1)).toBe('2026-12-12');
  });

  it('T10 leap day 2028-02-29 is a normal working day', () => {
    const cal = makeCal();
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2028-02-29', 1)).toBe('2028-03-01');
    expect(capacity(cal, 'emp-1', '2028-02-29')).toBe(480);
    // 2028-02-28 is Monday, so +1 working day from Monday is leap Tuesday
    expect(shiftWorkday(cal, 'emp-1', '2028-02-28', 1)).toBe('2028-02-29');
    expect(shiftWorkday(cal, 'emp-1', '2028-03-01', -1)).toBe('2028-02-29');
    expect(workingDays(cal, 'emp-1', { start: '2028-02-28', end: '2028-03-01' })).toEqual([
      '2028-02-28',
      '2028-02-29',
      '2028-03-01',
    ]);
  });

  it('T10 three working days from Friday end Tuesday; Monday vacation moves end to Wednesday; reverse shift works', () => {
    const friday = '2026-12-11';
    const plain = makeCal();
    // 3 working days starting Friday: Fri, Mon, Tue
    expect(shiftWorkday(plain, 'emp-1', friday, 2)).toBe('2026-12-15');
    expect(workingDays(plain, 'emp-1', { start: friday, end: '2026-12-15' })).toEqual([
      '2026-12-11',
      '2026-12-14',
      '2026-12-15',
    ]);
    expect(shiftWorkday(plain, 'emp-1', '2026-12-15', -2)).toBe(friday);
    expect(shiftWorkday(plain, 'emp-1', friday, 3)).toBe('2026-12-16');

    const vacation = makeCal({ absences: [absence('v1', 'vacation', '2026-12-14', '2026-12-14')] });
    // Fri, Tue, Wed => end Wednesday
    expect(shiftWorkday(vacation, 'emp-1', friday, 2)).toBe('2026-12-16');
    expect(workingDays(vacation, 'emp-1', { start: friday, end: '2026-12-16' }, ['vacation'])).toEqual([
      '2026-12-11',
      '2026-12-15',
      '2026-12-16',
    ]);
    expect(shiftWorkday(vacation, 'emp-1', '2026-12-16', -2)).toBe(friday);
    expect(shiftWorkday(vacation, 'emp-1', '2026-12-16', -1)).toBe('2026-12-15');
  });

  it('T10 fully disabled week is rejected by validator and shiftWorkday throws', () => {
    const disabled = makeCal({ weeklyMinutes: [0, 0, 0, 0, 0, 0, 0] });
    const issues = validateCalendar(disabled);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues[0]).toMatch(/выключен/i);
    expect(() => shiftWorkday(disabled, 'emp-1', '2026-12-11', 1)).toThrow();
    expect(workingDays(disabled, 'emp-1', { start: '2026-12-07', end: '2026-12-11' })).toEqual([]);
  });

  it('T10 precedence: absence > override > import > weekly mask', () => {
    const cal = makeCal({
      imports: { '2026-12-09': { day: '2026-12-09', kind: 'holiday', minutes: 0, label: null, year: 2026, source: 'rf' } },
      overrides: { '2026-12-09': { day: '2026-12-09', kind: 'workday', minutes: 480, label: null } },
      absences: [absence('a1', 'sick_leave', '2026-12-09', '2026-12-09')],
    });
    // manual override beats the imported holiday
    expect(capacity(cal, 'emp-1', '2026-12-09', ['vacation'])).toBe(480);
    // employee absence beats the manual override
    expect(capacity(cal, 'emp-1', '2026-12-09', ['sick_leave'])).toBe(0);

    const importedOnly = makeCal({
      imports: { '2026-12-09': { day: '2026-12-09', kind: 'holiday', minutes: 0, label: null, year: 2026, source: 'rf' } },
    });
    expect(capacity(importedOnly, 'emp-1', '2026-12-09')).toBe(0);
  });
});
