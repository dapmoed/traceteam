import { describe, expect, it } from 'vitest';
import { pack } from '../../src/features/planner/layout';
import { eachDay, type Period } from '../../src/domain/model';
import { monthsInRange, rangeTitle, shiftMonths, twoMonthRange } from '../../src/features/planner/layout';

const p = (id: string, start: string, end: string): Period => ({ id, start, end, workDays: 1, gapBefore: 0 });

describe('T04 grid and packing', () => {
  it('T04 November and December 2026 give 61 columns', () => {
    const range = twoMonthRange('2026-12-09');
    expect(range).toEqual({ start: '2026-11-01', end: '2026-12-31' });
    expect(eachDay(range.start, range.end)).toHaveLength(61);
    expect(rangeTitle(range)).toBe('Ноябрь — декабрь 2026');
    expect(monthsInRange(range).map((m) => m.label)).toEqual(['Ноябрь 2026', 'Декабрь 2026']);
  });

  it('T04 three intersecting bands take three sub-rows and non-intersecting share one', () => {
    const lanes = pack([p('a', '2026-12-09', '2026-12-11'), p('b', '2026-12-10', '2026-12-14'), p('c', '2026-12-11', '2026-12-11')]);
    expect(lanes.find((l) => l.periodId === 'a')!.row).toBe(0);
    expect(lanes.find((l) => l.periodId === 'b')!.row).toBe(1);
    expect(lanes.find((l) => l.periodId === 'c')!.row).toBe(2);
    const separate = pack([p('x', '2026-12-01', '2026-12-02'), p('y', '2026-12-07', '2026-12-09')]);
    expect(separate.map((l) => l.row)).toEqual([0, 0]);
  });

  it('T04 common boundary day counts as intersection', () => {
    const lanes = pack([p('a', '2026-12-07', '2026-12-09'), p('b', '2026-12-09', '2026-12-10')]);
    expect(lanes.find((l) => l.periodId === 'a')!.row).toBe(0);
    expect(lanes.find((l) => l.periodId === 'b')!.row).toBe(1);
    // next day after boundary can reuse the free row
    const lanes2 = pack([
      p('a', '2026-12-07', '2026-12-09'),
      p('b', '2026-12-09', '2026-12-10'),
      p('c', '2026-12-10', '2026-12-11'),
    ]);
    expect(lanes2.find((l) => l.periodId === 'c')!.row).toBe(0);
  });

  it('T04 sorting and reuse of free sub-rows', () => {
    const lanes = pack([
      p('late', '2026-12-14', '2026-12-15'),
      p('first', '2026-12-01', '2026-12-05'),
      p('mid', '2026-12-03', '2026-12-04'),
      p('reuse', '2026-12-10', '2026-12-11'),
    ]);
    // 'reuse' and 'late' reuse the free first sub-row after earlier periods end
    expect(lanes.find((l) => l.periodId === 'reuse')!.row).toBe(0);
    expect(lanes.find((l) => l.periodId === 'late')!.row).toBe(0);
    expect(lanes.find((l) => l.periodId === 'mid')!.row).toBe(1);
  });

  it('T04 month navigation shifting', () => {
    const next = shiftMonths(twoMonthRange('2026-12-09'), 1);
    expect(next).toEqual({ start: '2026-12-01', end: '2027-01-31' });
    const prev = shiftMonths(twoMonthRange('2026-12-09'), -1);
    expect(prev).toEqual({ start: '2026-10-01', end: '2026-11-30' });
  });
});
