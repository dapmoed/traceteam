/**
 * Saving of the export files (T32).
 *
 * Inside Tauri the native side writes the files into the folder chosen by
 * the user and publishes them only after a successful write. In the browser
 * preview the CSV files are downloaded; the Excel file is written by the
 * native side only.
 */
import { invoke } from '@tauri-apps/api/core';
import type { ExportFile } from '../application/export';
import type { Result } from '../application/contracts';
import { err, ok } from '../application/contracts';
import { normalizeNativeError } from '../application/tauriAdapter';
import { isTauriRuntime } from './runtime';

export interface ExportFileDto {
  name: string;
  format: 'csv' | 'xlsx';
  content?: string;
  sheets?: Array<{ name: string; columns: string[]; rows: Array<Array<string | number | null>> }>;
}

/** Files of the export as the native side expects them. */
export function toDto(files: ExportFile[]): ExportFileDto[] {
  return files.map((file) => ({
    name: file.name,
    format: file.format,
    content: file.content,
    sheets: file.sheets,
  }));
}

function download(name: string, content: string): void {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/**
 * Saves the files of the export. The folder is chosen by the user when it is
 * not given; the cancellation of the native dialog leaves the state unchanged.
 */
export async function saveExport(files: ExportFile[], folder: string | null): Promise<Result<string[]>> {
  if (isTauriRuntime()) {
    try {
      const paths = await invoke<string[]>('export_files', { folder, files: toDto(files) });
      return ok(paths);
    } catch (e) {
      return { ok: false, error: normalizeNativeError(e) };
    }
  }
  const csv = files.filter((file) => file.format === 'csv' && typeof file.content === 'string');
  if (csv.length !== files.length) {
    return err({
      code: 'EXPORT_NOT_SUPPORTED',
      message: 'Экспорт в Excel доступен только в настольном приложении',
      retryable: false,
    });
  }
  try {
    for (const file of csv) download(file.name, file.content as string);
  } catch (e) {
    return { ok: false, error: normalizeNativeError(e) };
  }
  return ok(csv.map((file) => file.name));
}
