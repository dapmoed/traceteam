/** Import of employee absences from a CSV file (T25, §6 «Импорт и сохранность»). */
import type { Absence, DateOnly, ID, Workspace } from '../domain/model';
import { isDateOnly } from '../domain/model';

export const ABSENCE_HEADER = 'employee;start_date;end_date;type;comment';

export interface AbsenceRow {
  /** Line number in the file, the header is line 1. */
  line: number;
  employeeName: string;
  /** Matched employees by full name; more than one means a choice is needed. */
  candidates: Array<{ id: ID; fullName: string }>;
  start: DateOnly | null;
  end: DateOnly | null;
  typeCode: string;
  typeId: ID | null;
  comment: string;
  status: 'new' | 'duplicate' | 'overlap' | 'error' | 'ambiguous';
  message: string | null;
}

export interface AbsencePreview {
  ok: boolean;
  rows: AbsenceRow[];
  errors: Array<{ line: number; message: string }>;
  /** Rows that can be applied: new and overlapping records. */
  applicable: AbsenceRow[];
  /** Records that already exist with the same employee, type and dates. */
  duplicates: AbsenceRow[];
}

/** CSV template for the import (the header and one example line). */
export function absenceTemplate(): string {
  return `${ABSENCE_HEADER}\nИванов Илья;2027-02-01;2027-02-14;vacation;\n`;
}

/** Split a CSV line with support for quoted fields and a semicolon separator. */
export function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"') {
      quoted = true;
      continue;
    }
    if (ch === ';') {
      out.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  out.push(current);
  return out.map((value) => value.trim());
}

/** Employees with the same full name (ambiguous match). */
function candidatesByName(ws: Workspace, name: string): Array<{ id: ID; fullName: string }> {
  const target = name.trim().toLowerCase();
  if (!target) return [];
  return ws.employees
    .filter((e) => e.fullName.trim().toLowerCase() === target)
    .map((e) => ({ id: e.id, fullName: e.fullName }));
}

function typeByCode(ws: Workspace, code: string): ID | null {
  const target = code.trim().toLowerCase();
  if (!target) return null;
  const found = ws.absenceTypes.find((t) => t.code.toLowerCase() === target);
  return found ? found.id : null;
}

function overlaps(aStart: DateOnly, aEnd: DateOnly, bStart: DateOnly, bEnd: DateOnly): boolean {
  return aStart <= bEnd && bStart <= aEnd;
}

/**
 * Preview of the absence import. Unknown lines are reported with their line number,
 * exact repeats are skipped and overlapping records are shown before the confirmation.
 */
export function previewAbsences(csv: string, ws: Workspace): AbsencePreview {
  const text = csv.charCodeAt(0) === 0xfeff ? csv.slice(1) : csv;
  const lines = text.split(/\r\n|\n|\r/);
  const rows: AbsenceRow[] = [];
  const errors: Array<{ line: number; message: string }> = [];

  const existing: Absence[] = ws.absences ?? [];
  let startIndex = 0;
  const header = lines[0] ? splitCsvLine(lines[0]) : [];
  if (header.length >= 4 && header[0].toLowerCase() === 'employee') startIndex = 1;

  for (let index = startIndex; index < lines.length; index += 1) {
    const raw = lines[index];
    const line = index + 1;
    if (!raw || raw.trim().length === 0) continue;
    const cells = splitCsvLine(raw);
    const employeeName = cells[0] ?? '';
    const startRaw = cells[1] ?? '';
    const endRaw = cells[2] ?? '';
    const typeCode = cells[3] ?? '';
    const comment = cells[4] ?? '';

    const row: AbsenceRow = {
      line,
      employeeName,
      candidates: candidatesByName(ws, employeeName),
      start: isDateOnly(startRaw) ? startRaw : null,
      end: isDateOnly(endRaw) ? endRaw : null,
      typeCode,
      typeId: typeByCode(ws, typeCode),
      comment,
      status: 'new',
      message: null,
    };

    if (!employeeName) {
      row.status = 'error';
      row.message = 'Не указано имя сотрудника';
    } else if (row.candidates.length === 0) {
      row.status = 'error';
      row.message = 'Сотрудник не найден';
    } else if (row.candidates.length > 1) {
      row.status = 'ambiguous';
      row.message = 'Найдено несколько сотрудников с таким именем — выберите вручную';
    } else if (!row.start || !row.end) {
      row.status = 'error';
      row.message = 'Некорректная дата';
    } else if (row.start > row.end) {
      row.status = 'error';
      row.message = 'Дата окончания раньше даты начала';
    } else if (!row.typeId) {
      row.status = 'error';
      row.message = `Неизвестный тип отсутствия «${typeCode}»`;
    } else {
      const employeeId = row.candidates[0].id;
      const duplicate = existing.find(
        (a) => a.employeeId === employeeId && a.typeId === row.typeId && a.start === row.start && a.end === row.end,
      );
      if (duplicate) {
        row.status = 'duplicate';
        row.message = 'Такая запись уже есть';
      } else {
        const crossing = existing.find(
          (a) => a.employeeId === employeeId && a.typeId === row.typeId && overlaps(row.start!, row.end!, a.start, a.end),
        );
        if (crossing) {
          row.status = 'overlap';
          row.message = `Пересекается с записью ${crossing.start} — ${crossing.end}`;
        }
      }
    }
    if (row.status === 'error') errors.push({ line, message: row.message ?? 'Ошибка строки' });
    rows.push(row);
  }

  const applicable = rows.filter(
    (r) => r.status === 'new' || r.status === 'overlap' || r.status === 'ambiguous',
  );
  const duplicates = rows.filter((r) => r.status === 'duplicate');
  return {
    ok: rows.length > 0 && errors.length === 0,
    rows,
    errors,
    applicable,
    duplicates,
  };
}

/** Build the absence records of the selected rows (manual match wins). */
export function buildAbsences(
  rows: AbsenceRow[],
  matches: Record<number, ID> = {},
): Array<{ employeeId: ID; typeId: ID; start: DateOnly; end: DateOnly; comment: string }> {
  const out: Array<{ employeeId: ID; typeId: ID; start: DateOnly; end: DateOnly; comment: string }> = [];
  for (const row of rows) {
    if (row.status === 'error' || row.status === 'duplicate') continue;
    // An ambiguous name is applied only after a manual choice.
    const employeeId =
      row.status === 'ambiguous'
        ? matches[row.line] ?? null
        : (matches[row.line] ?? row.candidates[0]?.id ?? null);
    if (!employeeId || !row.typeId || !row.start || !row.end) continue;
    out.push({ employeeId, typeId: row.typeId, start: row.start, end: row.end, comment: row.comment });
  }
  return out;
}
