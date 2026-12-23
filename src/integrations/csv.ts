/**
 * CSV of the export (T32).
 *
 * The format is UTF-8 with an optional BOM, the separator is a semicolon, the
 * line ending is CRLF — the shape a spreadsheet expects. A cell that starts
 * like a formula is protected with a leading apostrophe, so the spreadsheet
 * shows the text instead of calculating it.
 */
import type { ExportSheet } from '../application/export';

/** Separator of the export files. */
export const CSV_DELIMITER = ';';

/** Line ending of the export files. */
export const CSV_NEWLINE = '\r\n';

/** Characters that make a spreadsheet treat the cell as a formula. */
const FORMULA_STARTS = ['=', '+', '-', '@', '\t', '\r'];

/**
 * One cell of the CSV file. The value is quoted when it holds the separator,
 * a quote or a line break; the quotes inside are doubled.
 */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  const protectedText = FORMULA_STARTS.includes(text.charAt(0)) ? `'${text}` : text;
  const needsQuotes =
    protectedText.includes(CSV_DELIMITER) ||
    protectedText.includes('"') ||
    protectedText.includes('\n') ||
    protectedText.includes('\r');
  if (!needsQuotes) return protectedText;
  return `"${protectedText.replace(/"/g, '""')}"`;
}

/** One line of the CSV file. */
export function csvLine(cells: Array<string | number | null | undefined>): string {
  return cells.map((cell) => csvCell(cell)).join(CSV_DELIMITER);
}

/** The whole sheet as the text of a CSV file. */
export function toCsv(sheet: ExportSheet): string {
  const lines = [csvLine(sheet.columns), ...sheet.rows.map((row) => csvLine(row))];
  return lines.join(CSV_NEWLINE) + CSV_NEWLINE;
}

/** Name of the file of a sheet: a safe name without the path and the extension. */
export function fileNameOf(title: string, extension: string): string {
  const safe = title
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return `${safe || 'export'}.${extension}`;
}
