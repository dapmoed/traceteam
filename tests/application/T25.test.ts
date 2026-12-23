import { describe, expect, it } from 'vitest';
import { makeDemo } from '../../src/dev/demo';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore } from '../../src/application/store';
import {
  absenceTemplate,
  buildAbsences,
  previewAbsences,
  splitCsvLine,
} from '../../src/integrations/absences';
import { previewReplan } from '../../src/application/calendarChanges';
import { capacity } from '../../src/domain/calendar';
import type { Workspace } from '../../src/domain/model';

const demo = () => makeDemo(42, '2026-12-09');

const nameOf = (ws: Workspace, prefix: string) => ws.employees.find((e) => e.fullName.startsWith(prefix))!;
const typeOf = (ws: Workspace, code: string) => ws.absenceTypes.find((t) => t.code === code)!;
const taskByKey = (ws: Workspace, key: string) => ws.tasks.find((t) => t.jiraKey === key)!;

describe('T25 CSV import of absences', () => {
  it('T25 reads UTF-8 with and without BOM and quoted separators', () => {
    const ws = demo();
    const csv = 'employee;start_date;end_date;type;comment\n"Иванов Илья";2027-02-01;2027-02-14;vacation;\n';
    const withBom = previewAbsences(`\uFEFF${csv}`, ws);
    const withoutBom = previewAbsences(csv, ws);
    expect(withBom.rows[0].line).toBe(2);
    expect(withoutBom.rows[0].line).toBe(2);
    expect(withBom.rows[0].start).toBe('2027-02-01');
    expect(withBom.rows[0].end).toBe('2027-02-14');
    expect(withBom.rows[0].status).toBe('new');
    expect(withBom.applicable).toHaveLength(1);
    expect(splitCsvLine('a;"b;c";d')).toEqual(['a', 'b;c', 'd']);
  });

  it('T25 reports an unknown employee, an invalid date and an unknown type with the line number', () => {
    const ws = demo();
    const csv = [
      'employee;start_date;end_date;type;comment',
      'Петров Пётр;2027-02-01;2027-02-14;vacation;',
      'Иванов Илья;2027-13-40;2027-02-14;vacation;',
      'Иванов Илья;2027-02-01;2027-02-14;unknown_type;',
      'Иванов Илья;2027-02-14;2027-02-01;vacation;',
    ].join('\n');
    const preview = previewAbsences(csv, ws);
    expect(preview.rows.map((r) => r.line)).toEqual([2, 3, 4, 5]);
    expect(preview.rows[0].status).toBe('error');
    expect(preview.rows[0].message).toContain('не найден');
    expect(preview.rows[1].message).toContain('Некорректная дата');
    expect(preview.rows[2].message).toContain('Неизвестный тип');
    expect(preview.rows[3].message).toContain('раньше');
    expect(preview.errors.map((e) => e.line)).toEqual([2, 3, 4, 5]);
    expect(preview.applicable).toHaveLength(0);
  });

  it('T25 an exact repeat is skipped and an overlapping record is shown before the confirmation', () => {
    const ws = demo();
    const ivanov = nameOf(ws, 'Иванов');
    const vacation = typeOf(ws, 'vacation');
    ws.absences = [
      {
        id: 'a1',
        employeeId: ivanov.id,
        typeId: vacation.id,
        start: '2027-02-01',
        end: '2027-02-14',
        comment: null,
      },
    ];
    ws.calendar.absences = [...ws.absences];
    const csv = [
      'employee;start_date;end_date;type;comment',
      'Иванов Илья;2027-02-01;2027-02-14;vacation;',
      'Иванов Илья;2027-02-10;2027-02-20;vacation;',
    ].join('\n');
    const preview = previewAbsences(csv, ws);
    expect(preview.rows[0].status).toBe('duplicate');
    expect(preview.duplicates).toHaveLength(1);
    expect(preview.rows[1].status).toBe('overlap');
    expect(preview.applicable).toHaveLength(1);
    expect(preview.applicable[0].line).toBe(3);
  });

  it('T25 the same file applied twice does not create a second record', async () => {
    const ws = demo();
    const adapter = createFakeAdapter(ws);
    const store = new WorkspaceStore(adapter, ws);
    const csv = 'employee;start_date;end_date;type;comment\nИванов Илья;2027-02-01;2027-02-14;vacation;\n';
    const preview = previewAbsences(csv, ws);
    const records = buildAbsences(preview.applicable);
    expect(records).toHaveLength(1);
    const res = await store.dispatch({ type: 'applyAbsences', absences: records, moves: [] });
    expect(res.ok).toBe(true);
    expect(store.getWorkspace().absences).toHaveLength(ws.absences.length + 1);

    const again = previewAbsences(csv, store.getWorkspace());
    expect(again.rows[0].status).toBe('duplicate');
    expect(again.applicable).toHaveLength(0);
  });

  it('T25 the template contains the agreed header', () => {
    expect(absenceTemplate().split('\n')[0]).toBe('employee;start_date;end_date;type;comment');
  });

  it('T25 an ambiguous name asks for a manual choice', () => {
    const ws = demo();
    const twin = { ...ws.employees[0], id: 'twin-1', fullName: ws.employees[0].fullName };
    ws.employees = [...ws.employees, twin];
    const csv = `employee;start_date;end_date;type;comment\n${ws.employees[0].fullName};2027-02-01;2027-02-14;vacation;\n`;
    const preview = previewAbsences(csv, ws);
    expect(preview.rows[0].status).toBe('ambiguous');
    expect(preview.rows[0].candidates).toHaveLength(2);
    // Without a manual choice nothing is applied.
    expect(buildAbsences(preview.applicable, {})).toHaveLength(0);
    expect(buildAbsences(preview.applicable, { 2: 'twin-1' })).toHaveLength(1);
  });
});

describe('T25 replan after an availability change', () => {
  it('T25 a day off moves the first work and leaves the second with a warning', async () => {
    const ws = demo();
    const siderov = nameOf(ws, 'Сидоров');
    const first = taskByKey(ws, 'TT-127');
    const second = taskByKey(ws, 'TT-130');
    const cycle = ws.cycles.find((c) => c.taskId === first.id)!;
    expect(cycle.periods[0].start).toBe('2026-12-09');
    // The second work of the same employee also starts on Wednesday.
    const secondCycle0 = ws.cycles.find((c) => c.taskId === second.id)!;
    secondCycle0.periods = [{ ...secondCycle0.periods[0], start: '2026-12-09' }];
    const dayOff = typeOf(ws, 'day_off');

    const change = {
      employeeId: siderov.id,
      typeId: dayOff.id,
      start: '2026-12-09',
      end: '2026-12-09',
    };
    const plan = previewReplan(ws, [change]);
    expect(plan.conflicts.map((c) => c.taskId)).toContain(first.id);
    const firstConflict = plan.conflicts.find((c) => c.taskId === first.id)!;
    expect(firstConflict.day).toBe('2026-12-09');
    expect(firstConflict.suggestedDay).toBe('2026-12-10');
    expect(plan.moves.find((m) => m.taskId === first.id)?.targetDay).toBe('2026-12-10');
    // The second work of the same day is a separate conflict and is not moved silently.
    expect(plan.conflicts.find((c) => c.taskId === second.id)?.taskTitle).toBeTruthy();
    expect(plan.moves.find((m) => m.taskId === second.id)?.targetDay).toBe('2026-12-10');

    const adapter = createFakeAdapter(ws);
    const store = new WorkspaceStore(adapter, ws);
    const res = await store.dispatch({
      type: 'applyAbsences',
      absences: [{ employeeId: siderov.id, typeId: dayOff.id, start: '2026-12-09', end: '2026-12-09', comment: null }],
      moves: [
        { taskId: first.id, employeeId: siderov.id, grabbedDay: '2026-12-09', to: '2026-12-09', targetDay: '2026-12-10' },
      ],
    });
    expect(res.ok).toBe(true);
    const next = store.getWorkspace();
    const movedCycle = next.cycles.find((c) => c.taskId === first.id)!;
    expect(movedCycle.periods[0].start).toBe('2026-12-10');
    // The estimate is not counted twice and the second work keeps its plan.
    const secondCycle = next.cycles.find((c) => c.taskId === second.id)!;
    expect(secondCycle.periods[0].start).toBe('2026-12-09');
    expect(movedCycle.estimateMin).toBe(cycle.estimateMin);
    // The absence makes the day unavailable for the employee.
    const cal = { ...next.calendar, absences: next.absences };
    expect(capacity(cal, siderov.id, '2026-12-09')).toBe(0);
  });

  it('T25 a period crossing the absence keeps its working length', async () => {
    const ws = demo();
    const siderov = nameOf(ws, 'Сидоров');
    const first = taskByKey(ws, 'TT-127');
    const dayOff = typeOf(ws, 'day_off');
    const change = {
      employeeId: siderov.id,
      typeId: dayOff.id,
      start: '2026-12-09',
      end: '2026-12-11',
    };
    const plan = previewReplan(ws, [change]);
    const move = plan.moves.find((m) => m.taskId === first.id);
    expect(move).toBeTruthy();
    expect(move!.targetDay).toBe('2026-12-14');
    const cycle = ws.cycles.find((c) => c.taskId === first.id)!;
    expect(cycle.periods[0].workDays).toBe(3);
  });
});
