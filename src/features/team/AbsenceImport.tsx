/** Import of absences from CSV with a preview, manual matching and the replan conflicts (T25, §6). */
import { useCallback, useMemo, useState } from 'react';
import type { Workspace } from '../../domain/model';
import type { Command, Result } from '../../application/contracts';
import {
  absenceTemplate,
  buildAbsences,
  previewAbsences,
  type AbsencePreview,
} from '../../integrations/absences';
import { previewReplan, type ReplanPlan } from '../../application/calendarChanges';
import { ScheduleConflicts } from './ScheduleConflicts';

export interface AbsenceImportProps {
  ws: Workspace;
  dispatch?: (command: Command) => Promise<Result<{ rev: number }>>;
}

const STATUS_LABEL: Record<string, string> = {
  new: 'Новая',
  duplicate: 'Дубликат',
  overlap: 'Пересечение',
  error: 'Ошибка',
  ambiguous: 'Выбор сотрудника',
};

export function AbsenceImport({ ws, dispatch }: AbsenceImportProps) {
  const [csv, setCsv] = useState('');
  const [preview, setPreview] = useState<AbsencePreview | null>(null);
  const [matches, setMatches] = useState<Record<number, string>>({});
  const [plan, setPlan] = useState<ReplanPlan | null>(null);
  const [selectedMoves, setSelectedMoves] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runPreview = useCallback(
    (text: string) => {
      setError(null);
      setNotice(null);
      setMatches({});
      if (!text.trim()) {
        setPreview(null);
        setPlan(null);
        return;
      }
      const result = previewAbsences(text, ws);
      setPreview(result);
      const records = buildAbsences(result.applicable, matches);
      const replan = previewReplan(ws, records);
      setPlan(replan);
      setSelectedMoves(replan.moves.map((m) => m.taskId));
    },
    [matches, ws],
  );

  const handleFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        setCsv(text);
        runPreview(text);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Не удалось прочитать файл');
      }
    },
    [runPreview],
  );

  const handleTemplate = useCallback(() => {
    if (typeof document === 'undefined') return;
    const blob = new Blob([absenceTemplate()], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'traceteam-absence-template.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }, []);

  const handleApply = useCallback(() => {
    if (!preview || !dispatch) return;
    const records = buildAbsences(preview.applicable, matches);
    const moves = (plan?.moves ?? []).filter((m) => selectedMoves.includes(m.taskId));
    void dispatch({
      type: 'applyAbsences',
      absences: records,
      moves: moves.map((m) => ({
        taskId: m.taskId,
        employeeId: m.employeeId,
        grabbedDay: m.grabbedDay,
        to: m.to,
        targetDay: m.targetDay,
      })),
    }).then((res) => {
      setError(res.ok ? null : res.error.message);
      setNotice(res.ok ? 'Отсутствия сохранены' : null);
      if (res.ok) {
        setPreview(null);
        setPlan(null);
        setCsv('');
      }
    });
  }, [dispatch, matches, plan, preview, selectedMoves]);

  const rows = useMemo(() => preview?.rows ?? [], [preview]);

  return (
    <section className="absence-import" data-testid="absence-import">
      <h3>Импорт отпусков из CSV</h3>
      <p className="muted">
        Формат: <code>employee;start_date;end_date;type;comment</code>. Даты включительные, тип
        берётся из справочника отсутствий. Старые записи из-за отсутствия строки в файле не
        удаляются.
      </p>
      <div className="calendar-toolbar">
        <label className="calendar-field">
          Файл CSV
          <input
            type="file"
            accept="text/csv,.csv"
            data-testid="absence-file"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleFile(file);
            }}
          />
        </label>
        <button type="button" className="btn" data-testid="absence-template" onClick={handleTemplate}>
          Скачать шаблон
        </button>
      </div>
      <label className="calendar-field">
        Данные CSV
        <textarea
          className="register-search"
          rows={4}
          data-testid="absence-text"
          value={csv}
          onChange={(e) => setCsv(e.target.value)}
          onBlur={(e) => runPreview(e.target.value)}
        />
      </label>

      {notice ? (
        <div className="register-notice" role="status" data-testid="absence-notice">
          {notice}
        </div>
      ) : null}
      {error ? (
        <div className="trash-error" role="alert" data-testid="absence-error">
          {error}
        </div>
      ) : null}

      {preview ? (
        <>
          <table className="calendar-table" data-testid="absence-preview">
            <thead>
              <tr>
                <th>Строка</th>
                <th>Сотрудник</th>
                <th>Период</th>
                <th>Тип</th>
                <th>Статус</th>
                <th>Комментарий</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.line} data-testid={`absence-row-${row.line}`} data-status={row.status}>
                  <td>{row.line}</td>
                  <td>
                    {row.candidates.length > 1 ? (
                      <select
                        data-testid={`absence-match-${row.line}`}
                        value={matches[row.line] ?? ''}
                        onChange={(e) => setMatches((prev) => ({ ...prev, [row.line]: e.target.value }))}
                      >
                        <option value="">Выберите сотрудника</option>
                        {row.candidates.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.fullName}
                          </option>
                        ))}
                      </select>
                    ) : (
                      row.employeeName
                    )}
                  </td>
                  <td>
                    {row.start ?? '—'} — {row.end ?? '—'}
                  </td>
                  <td>{row.typeCode || '—'}</td>
                  <td>
                    {STATUS_LABEL[row.status]}
                    {row.message ? ` (${row.message})` : ''}
                  </td>
                  <td>{row.comment || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {plan ? (
            <section data-testid="absence-replan">
              <h4>Пересчёт расписания</h4>
              <ScheduleConflicts
                conflicts={plan.conflicts}
                selected={selectedMoves}
                onToggle={(taskId) =>
                  setSelectedMoves((prev) =>
                    prev.includes(taskId) ? prev.filter((id) => id !== taskId) : [...prev, taskId],
                  )
                }
              />
            </section>
          ) : null}
          <button
            type="button"
            className="btn btn-primary"
            data-testid="absence-apply"
            disabled={preview.applicable.length === 0}
            onClick={handleApply}
          >
            Применить ({preview.applicable.length})
          </button>
        </>
      ) : null}
    </section>
  );
}
