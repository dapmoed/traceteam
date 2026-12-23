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
import type { Workspace } from '../../src/domain/model';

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
});
