/**
 * T32 — the export of the data: the rules of the CSV and the sheets of the book.
 */
import { describe, expect, it } from 'vitest';
import { csvCell, fileNameOf, toCsv } from '../../src/integrations/csv';
import { buildExport, exportFiles, type ExportSheet } from '../../src/application/export';
import { analyticsView } from '../../src/application/analytics';
import { reportFilter } from '../../src/domain/reportFilter';
import { previewAbsences } from '../../src/integrations/absences';
import { makeDemo } from '../../src/dev/demo';
import { makeAnalyticsDemo } from '../../src/dev/analyticsDemo';
import type { Atomic, Cycle, Task, Workspace } from '../../src/domain/model';

const PRIVATE_NOTE = 'Личная заметка: обсудить SSO с отделом безопасности';

function workspaceWithNote(): Workspace {
  const ws = makeDemo(42, '2026-12-09');
  return {
    ...ws,
    notes: [
      ...ws.notes,
      {
        id: 'note-private-1',
        scope: 'employee_private',
        subjectId: ws.employees[0].id,
        meetingId: null,
        body: PRIVATE_NOTE,
        createdAt: '2026-12-08T09:00:00.000Z',
        updatedAt: '2026-12-08T09:00:00.000Z',
      },
    ],
  };
}


/** The task of D1 with 16 h of Ivanov and 4 h of Sidorov in the second cycle. */
function twoCycleWorkspace(): Workspace {
  const base = makeDemo(42, '2026-12-09');
  const ivanov = base.employees.find((e) => e.fullName.startsWith('Иванов'))!;
  const sidorov = base.employees.find((e) => e.fullName.startsWith('Сидоров'))!;
  const devType = base.workTypes.find((w) => w.name === 'Разработка')!;
  const task: Task = {
    id: 't-two-cycles',
    kind: 'atomic',
    parentId: null,
    title: 'Задача на два цикла',
    description: null,
    jiraKey: 'TT-900',
    position: 0,
    createdAt: '2026-12-01T09:00:00.000Z',
    trashGroupId: null,
  };
  const atomic: Atomic = {
    taskId: task.id,
    workTypeId: devType.id,
    status: 'active',
    firstStartedOn: '2026-12-07',
    firstPlan: [{ id: 'fp-1', start: '2026-12-07', end: '2026-12-08', workDays: 2, gapBefore: 0 }],
    latestCycleId: 'c2',
  };
  const cycles: Cycle[] = [
    {
      id: 'c1',
      taskId: task.id,
      sequence: 1,
      employeeId: ivanov.id,
      estimateMin: 960,
      requestedDays: null,
      periods: [{ id: 'p1', start: '2026-12-07', end: '2026-12-08', workDays: 2, gapBefore: 0 }],
      openedOn: '2026-12-07',
      closedOn: '2026-12-08',
      frozenAllocation: null,
    },
    {
      id: 'c2',
      taskId: task.id,
      sequence: 2,
      employeeId: sidorov.id,
      estimateMin: 240,
      requestedDays: null,
      periods: [{ id: 'p2', start: '2026-12-09', end: '2026-12-09', workDays: 1, gapBefore: 0 }],
      openedOn: '2026-12-09',
      closedOn: null,
      frozenAllocation: null,
    },
  ];
  return {
    ...base,
    calendar: { ...base.calendar, absences: [] },
    absences: [],
    tasks: [task],
    atomics: [atomic],
    composites: [],
    cycles,
    baselinePeriods: [],
    frozenDays: [
      { cycleId: 'c1', day: '2026-12-07', employeeId: ivanov.id, minutes: 480, overflowMin: 0, estimatedByDuration: false },
      { cycleId: 'c1', day: '2026-12-08', employeeId: ivanov.id, minutes: 480, overflowMin: 0, estimatedByDuration: false },
    ],
    events: [],
    notes: [],
    meetings: [],
    agendaItems: [],
    deadlineChanges: [],
    trashGroups: [],
    calendarImports: [],
    scheduleConflicts: [],
  };
}

function bookOf(ws: Workspace) {
  const filter = reportFilter({ from: '2026-12-07', to: '2026-12-13' });
  const view = analyticsView(ws, filter);
  return { filter, view, book: buildExport(ws, view, filter) };
}

describe('T32 the cell of the CSV', () => {
  it('T32 the text with Cyrillic and the separator is quoted', () => {
    expect(csvCell('Проверка адреса')).toBe('Проверка адреса');
    expect(csvCell('а;б')).toBe('"а;б"');
    expect(csvCell('а\nб')).toBe('"а\nб"');
    expect(csvCell('сказал "да"')).toBe('"сказал ""да"""');
    expect(csvCell(null)).toBe('');
    expect(csvCell(12)).toBe('12');
  });

  it('T32 a cell that starts like a formula is protected', () => {
    expect(csvCell('=A1+B1')).toBe("'=A1+B1");
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-1')).toBe("'-1");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('Обычный текст')).toBe('Обычный текст');
  });

  it('T32 the sheet becomes a CSV file with the header and the rows', () => {
    const sheet: ExportSheet = {
      name: 'Реестр задач',
      columns: ['Ключ', 'Название'],
      rows: [
        ['TT-114', 'Проверка адреса'],
        ['TT-109', 'Профиль; клиента'],
      ],
    };
    const csv = toCsv(sheet);
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe('Ключ;Название');
    expect(lines[1]).toBe('TT-114;Проверка адреса');
    expect(lines[2]).toBe('TT-109;"Профиль; клиента"');
    expect(lines[3]).toBe('');
  });

  it('T32 the name of a file has no path', () => {
    expect(fileNameOf('Реестр задач', 'csv')).toBe('Реестр задач.csv');
    expect(fileNameOf('  ', 'csv')).toBe('export.csv');
  });
});

describe('T32 the book of the export', () => {
  it('T32 the book holds the sheets of the sections', () => {
    const { book } = bookOf(workspaceWithNote());
    const names = book.sheets.map((sheet) => sheet.name);
    expect(names).toContain('Реестр задач');
    expect(names).toContain('Загрузка сотрудников');
    expect(names).toContain('Справочник сотрудников');
    expect(names).toContain('График отпусков');
    expect(names).toContain('Планировщик');
    expect(names).toContain('Аналитика');
  });

  it('T32 the rows of the sheets are typed and hold the numbers of the report', () => {
    const { book, view } = bookOf(workspaceWithNote());
    const workload = book.sheets.find((sheet) => sheet.name === 'Загрузка сотрудников');
    const totals = workload?.rows.length ?? 0;
    expect(totals).toBe(view.report.utilization.length);
    const analytics = book.sheets.find((sheet) => sheet.name === 'Аналитика');
    expect(analytics?.rows.length).toBeGreaterThan(0);
    const register = book.sheets.find((sheet) => sheet.name === 'Реестр задач');
    expect((register?.rows.length ?? 0)).toBeGreaterThan(0);
  });

  it('T32 the personal note of an employee is not in the export', () => {
    const { book } = bookOf(workspaceWithNote());
    for (const sheet of book.sheets) {
      for (const row of sheet.rows) {
        for (const cell of row) {
          expect(String(cell)).not.toContain(PRIVATE_NOTE);
        }
      }
    }
    for (const file of exportFiles(book, 'csv')) {
      expect(file.content ?? '').not.toContain(PRIVATE_NOTE);
    }
    const xlsx = exportFiles(book, 'xlsx')[0];
    for (const sheet of xlsx.sheets ?? []) {
      for (const row of sheet.rows) {
        for (const cell of row) {
          expect(String(cell)).not.toContain(PRIVATE_NOTE);
        }
      }
    }
  });

  it('T32 the CSV export holds four files and the Excel export one book', () => {
    const { book } = bookOf(workspaceWithNote());
    const csv = exportFiles(book, 'csv');
    expect(csv.map((file) => file.name)).toEqual([
      'Реестр задач.csv',
      'Загрузка сотрудников.csv',
      'Справочник сотрудников.csv',
      'График отпусков.csv',
    ]);
    expect(csv.every((file) => typeof file.content === 'string')).toBe(true);
    const xlsx = exportFiles(book, 'xlsx');
    expect(xlsx.length).toBe(1);
    expect(xlsx[0].name).toBe('TraceTeam-2026-12-07_2026-12-13.xlsx');
    expect((xlsx[0].sheets?.length ?? 0)).toBe(book.sheets.length);
  });

  it('T32 the exported absences are loaded again by the import of T25', () => {
    const ws = workspaceWithNote();
    const filter = reportFilter({ from: '2026-12-07', to: '2026-12-13' });
    const view = analyticsView(ws, filter);
    const book = buildExport(ws, view, filter);
    const csv = exportFiles(book, 'csv').find((file) => file.name === 'График отпусков.csv');
    expect(csv).toBeTruthy();

    // The header of the import is the header of the exported file.
    const content = csv!.content as string;
    expect(content.split('\r\n')[0]).toBe('employee;start_date;end_date;type;comment');

    // The preview of the import accepts the file without an error.
    const preview = previewAbsences(content, ws);
    expect(preview.errors).toEqual([]);
    expect(preview.rows.length).toBeGreaterThan(0);
    expect(preview.rows.every((row) => row.status !== 'error')).toBe(true);
    expect(preview.rows.every((row) => row.candidates.length === 1)).toBe(true);
  });
  it('T32 the comparison export converts the difference to hours and says Нет базы at zero', () => {
    const ws = makeAnalyticsDemo();
    const filter = reportFilter({ from: '2026-12-07', to: '2026-12-13' });
    const base = reportFilter({ from: '2026-11-30', to: '2026-12-06' });
    const view = analyticsView(ws, filter, base);
    expect(view.comparison?.upperHoursDelta).toBe(308);
    expect(view.comparison?.atomicHoursDelta).toBe(308);
    const book = buildExport(ws, view, filter);
    const comparison = book.sheets.find((sheet) => sheet.name === 'Сравнение периодов');
    expect(comparison).toBeTruthy();
    expect(comparison!.columns).toContain('Разница, ч');
    const upper = comparison!.rows.find((row) => row[0] === 'Верхний уровень')!;
    expect(upper).toContain(308);
    expect(upper).not.toContain(18480);
    expect(upper[comparison!.columns.indexOf('Разница, ч')]).toBe(308);
    expect(upper[comparison!.columns.indexOf('Разница, %')]).toBe(855.6);

    // The reverse comparison keeps the negative sign.
    const reverse = analyticsView(ws, base, filter);
    expect(reverse.comparison?.upperHoursDelta).toBe(-308);
    const reverseBook = buildExport(ws, reverse, base);
    const reverseSheet = reverseBook.sheets.find((sheet) => sheet.name === 'Сравнение периодов')!;
    expect(reverseSheet.rows.find((row) => row[0] === 'Верхний уровень')![reverseSheet.columns.indexOf('Разница, ч')]).toBe(-308);

    // The empty base gives no percent instead of infinity.
    const emptyBase = reportFilter({ from: '2026-01-01', to: '2026-01-31' });
    const emptyView = analyticsView(ws, filter, emptyBase);
    expect(emptyView.comparison?.emptyBase).toBe(true);
    const emptyBook = buildExport(ws, emptyView, filter);
    const emptySheet = emptyBook.sheets.find((sheet) => sheet.name === 'Сравнение периодов')!;
    const emptyUpper = emptySheet.rows.find((row) => row[0] === 'Верхний уровень')!;
    expect(emptyUpper[emptySheet.columns.indexOf('Разница, %')]).toBe('Нет базы');
  });

  it('T32 the planner sheet carries the plan-fact of the report and keeps an unknown start', () => {
    const ws = makeAnalyticsDemo();
    const filter = reportFilter({ from: '2026-12-07', to: '2026-12-13' });
    const view = analyticsView(ws, filter);
    const row = view.report.planFact.find((item) => item.key === 'TT-206')!;
    expect(row).toBeTruthy();
    expect(row.actualStart).toBeNull();
    expect(row.currentStart).toBe('2026-12-11');
    const book = buildExport(ws, view, filter);
    const planner = book.sheets.find((sheet) => sheet.name === 'Планировщик')!;
    for (const column of ['Исходный план', 'Текущий план', 'Фактическое начало', 'Фактическое закрытие', 'Сдвиг, дн']) {
      expect(planner.columns).toContain(column);
    }
    const tt206 = planner.rows.find((item) => item[0] === 'TT-206')!;
    expect(tt206[planner.columns.indexOf('Фактическое начало')]).toBe('Неизвестно');
    expect(tt206[planner.columns.indexOf('Текущий план')]).toBe('11.12.2026');
    const closed = view.report.planFact.find((item) => item.key === 'TT-201')!;
    const tt201 = planner.rows.find((item) => item[0] === 'TT-201')!;
    expect(tt201[planner.columns.indexOf('Фактическое закрытие')]).toBe('08.12.2026');
    expect(tt201[planner.columns.indexOf('Фактическое начало')]).toBe('07.12.2026');
    expect(closed.actualClose).toBe('2026-12-08');
  });

  it('T32 the export uses the same filtered selection and hours as the report', () => {
    const ws = twoCycleWorkspace();
    const sidorov = ws.employees.find((e) => e.fullName.startsWith('Сидоров'))!;
    const filter = reportFilter({ from: '2026-12-07', to: '2026-12-09', employeeIds: [sidorov.id] });
    const view = analyticsView(ws, filter);
    expect(view.report.atomic).toEqual({ tasks: 1, minutes: 240, workDays: 1 });
    expect(view.report.upper).toEqual({ tasks: 1, minutes: 240, workDays: 1 });
    expect(view.load.minutes).toBe(240);
    const book = buildExport(ws, view, filter);

    const register = book.sheets.find((sheet) => sheet.name === 'Реестр задач')!;
    const atomicRow = register.rows.find((row) => row[0] === 'Атомарные задачи' && row[1] === 'TT-900')!;
    expect(atomicRow[register.columns.indexOf('Плановые часы за период')]).toBe('4');

    const workload = book.sheets.find((sheet) => sheet.name === 'Загрузка сотрудников')!;
    const sidorovRow = workload.rows.find((row) => row[0] === 'Сидоров Алексей')!;
    expect(sidorovRow[workload.columns.indexOf('Плановые часы')]).toBe('4');
    expect(sidorovRow[workload.columns.indexOf('Доступно ч')]).toBe('24');
    expect(sidorovRow[workload.columns.indexOf('Загрузка по часам, %')]).toBe(17);

    const planner = book.sheets.find((sheet) => sheet.name === 'Планировщик')!;
    const planRow = planner.rows.find((row) => row[0] === 'TT-900')!;
    const dayFrom = planner.columns.indexOf('07.12.2026');
    const dayTo = planner.columns.indexOf('09.12.2026');
    expect(planRow.slice(dayFrom, dayTo + 1)).toEqual(['', '', '4']);
  });

});
