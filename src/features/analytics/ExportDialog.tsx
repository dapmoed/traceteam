/** Dialog of the export: the format, the files of the selection and the result (T32). */
import { useMemo, useState } from 'react';
import type { Workspace } from '../../domain/model';
import type { ReportFilter } from '../../domain/reportFilter';
import { buildExport, exportFiles, type ExportFormat } from '../../application/export';
import type { AnalyticsView } from '../../application/analytics';
import { saveExport } from '../../platform/export';

export interface ExportDialogProps {
  ws: Workspace;
  view: AnalyticsView;
  filter: ReportFilter;
  onClose: () => void;
}

export function ExportDialog({ ws, view, filter, onClose }: ExportDialogProps) {
  const [format, setFormat] = useState<ExportFormat>('xlsx');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const book = useMemo(() => buildExport(ws, view, filter), [filter, view, ws]);
  const files = useMemo(() => exportFiles(book, format), [book, format]);

  const run = async () => {
    setBusy(true);
    setError(null);
    setDone(null);
    const result = await saveExport(files, null);
    setBusy(false);
    if (result.ok) {
      setDone(result.value);
      return;
    }
    setDone(null);
    setError(result.error.message);
  };

  return (
    <div className="an-export-backdrop" data-testid="export-dialog">
      <div className="an-export" role="dialog" aria-label="Экспорт данных">
        <h3>Экспорт данных</h3>
        <p className="muted" data-testid="export-period">
          Период {book.from} — {book.to}. Личные заметки сотрудников в экспорт не входят.
        </p>
        <label className="an-export-field">
          Формат
          <select
            className="select"
            data-testid="export-format"
            value={format}
            onChange={(e) => {
              setFormat(e.target.value === 'csv' ? 'csv' : 'xlsx');
              setDone(null);
              setError(null);
            }}
          >
            <option value="xlsx">Excel (.xlsx)</option>
            <option value="csv">CSV</option>
          </select>
        </label>
        <ul className="an-export-files" data-testid="export-files">
          {files.map((file) => (
            <li key={file.name} data-testid={`export-file-${file.name}`}>
              {file.name}
            </li>
          ))}
        </ul>
        {done ? (
          <p className="an-export-done" data-testid="export-done">
            Файлы сохранены: {done.join(', ')}
          </p>
        ) : null}
        {error ? (
          <p className="form-error" data-testid="export-error">
            {error}
          </p>
        ) : null}
        <div className="an-export-actions">
          <button type="button" className="btn" data-testid="export-cancel" onClick={onClose}>
            Закрыть
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="export-confirm"
            disabled={busy}
            onClick={() => void run()}
          >
            Экспортировать
          </button>
        </div>
      </div>
    </div>
  );
}
