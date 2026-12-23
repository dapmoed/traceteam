import { describe, expect, it } from 'vitest';
import { hitTest, type GridGeometry } from '../../src/features/planner/coordinates';
import { applyDragToCell, beginDrag, cancelDrag, committedCycle, edgeFromOffset } from '../../src/features/planner/gestures';
import type { Cycle, WorkCalendar } from '../../src/domain/model';

const cal: WorkCalendar = { weeklyMinutes: [480, 480, 480, 480, 480, 0, 0], imports: {}, overrides: {}, absences: [] };

const geometry: GridGeometry = {
  trackLeft: 166,
  viewport: { left: 166, right: 1000, top: 100, bottom: 700 },
  dayWidth: 20,
  days: ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11'],
  rows: [
    { employeeId: 'e1', top: 130, bottom: 190 },
    { employeeId: 'e2', top: 190, bottom: 250 },
  ],
};

describe('T05 coordinates and hitTest', () => {
  it('T05 hitTest returns cell for row and day', () => {
    expect(hitTest({ x: 166 + 2 * 20 + 5, y: 150 }, geometry)).toEqual({ employeeId: 'e1', day: '2026-12-09' });
    expect(hitTest({ x: 166 + 1 * 20 + 5, y: 210 }, geometry)).toEqual({ employeeId: 'e2', day: '2026-12-08' });
  });

  it('T05 hitTest returns null over sticky names, outside rows and after range', () => {
    expect(hitTest({ x: 100, y: 150 }, geometry)).toBeNull();
    expect(hitTest({ x: 400, y: 80 }, geometry)).toBeNull();
    expect(hitTest({ x: 400, y: 300 }, geometry)).toBeNull();
    expect(hitTest({ x: 166 + 5 * 20 + 1, y: 150 }, geometry)).toBeNull();
  });

  it('T05 hitTest accounts for horizontal scroll', () => {
    const scrolled: GridGeometry = { ...geometry, trackLeft: 166 - 40 }; // scrolled by two day columns
    expect(hitTest({ x: 166 + 5, y: 150 }, scrolled)?.day).toBe('2026-12-09');
  });

  it('T05 edge zones separate body and two edges', () => {
    expect(edgeFromOffset(2, 100)).toBe('start');
    expect(edgeFromOffset(50, 100)).toBe('move');
    expect(edgeFromOffset(98, 100)).toBe('end');
  });
});

function splitCycle(): Cycle {
  return {
    id: 'c1',
    taskId: 't1',
    sequence: 1,
    employeeId: 'e1',
    estimateMin: 960,
    requestedDays: null,
    periods: [
      { id: 'p1', start: '2026-12-07', end: '2026-12-07', workDays: 1, gapBefore: 0 },
      { id: 'p2', start: '2026-12-09', end: '2026-12-09', workDays: 1, gapBefore: 1 },
    ],
    openedOn: '2026-12-01',
    closedOn: null,
    frozenAllocation: null,
  };
}

describe('T05 drag session', () => {
  it('T05 dragging second part Wed→Thu shifts first Mon→Tue', () => {
    const cycle = splitCycle();
    let s = beginDrag({ kind: 'move', taskId: 't1', cycleId: 'c1', periodId: 'p2', grabbedDay: '2026-12-09', cell: { employeeId: 'e1', day: '2026-12-09' }, cycle });
    s = applyDragToCell(s, { employeeId: 'e1', day: '2026-12-10' }, cal);
    expect(s.error).toBeNull();
    expect(s.preview.periods.map((p) => p.start)).toEqual(['2026-12-08', '2026-12-10']);
    expect(s.preview.periods[1].gapBefore).toBe(1);
    const committed = committedCycle(s);
    expect(committed?.periods.map((p) => p.start)).toEqual(['2026-12-08', '2026-12-10']);
  });

  it('T05 Escape returns both parts to the original state', () => {
    const cycle = splitCycle();
    let s = beginDrag({ kind: 'move', taskId: 't1', cycleId: 'c1', periodId: 'p2', grabbedDay: '2026-12-09', cell: { employeeId: 'e1', day: '2026-12-09' }, cycle });
    s = applyDragToCell(s, { employeeId: 'e1', day: '2026-12-10' }, cal);
    s = cancelDrag(s);
    expect(s.preview).toEqual(cycle);
    expect(committedCycle(s)).toBeNull();
  });

  it('T05 resize moves only selected edge and never shifts neighbor', () => {
    const cycle: Cycle = {
      ...splitCycle(),
      periods: [
        { id: 'p1', start: '2026-12-07', end: '2026-12-08', workDays: 2, gapBefore: 0 },
        { id: 'p2', start: '2026-12-10', end: '2026-12-10', workDays: 1, gapBefore: 1 },
      ],
    };
    let s = beginDrag({ kind: 'end', taskId: 't1', cycleId: 'c1', periodId: 'p1', grabbedDay: '2026-12-08', cell: { employeeId: 'e1', day: '2026-12-08' }, cycle });
    s = applyDragToCell(s, { employeeId: 'e1', day: '2026-12-09' }, cal);
    expect(s.preview.periods[0].end).toBe('2026-12-09');
    expect(s.preview.periods[1].start).toBe('2026-12-10');
    expect(s.preview.periods[1].gapBefore).toBe(0);
    // overlap attempt shows error and does not corrupt the original
    let bad = beginDrag({ kind: 'end', taskId: 't1', cycleId: 'c1', periodId: 'p1', grabbedDay: '2026-12-08', cell: { employeeId: 'e1', day: '2026-12-08' }, cycle });
    bad = applyDragToCell(bad, { employeeId: 'e1', day: '2026-12-10' }, cal);
    expect(bad.error).toBeTruthy();
    expect(committedCycle(bad)).toBeNull();
  });

  it('T05 vertical drag moves work to another employee', () => {
    const cycle = splitCycle();
    let s = beginDrag({ kind: 'move', taskId: 't1', cycleId: 'c1', periodId: 'p1', grabbedDay: '2026-12-07', cell: { employeeId: 'e1', day: '2026-12-07' }, cycle });
    s = applyDragToCell(s, { employeeId: 'e2', day: '2026-12-08' }, cal);
    expect(s.error).toBeNull();
    expect(s.preview.employeeId).toBe('e2');
    expect(s.preview.periods.map((p) => p.start)).toEqual(['2026-12-08', '2026-12-10']);
  });
});
