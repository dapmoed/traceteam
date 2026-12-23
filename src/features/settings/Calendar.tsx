/** Production calendar settings: import of the Russian calendar and manual corrections (T24). */
import { useCallback, useMemo, useRef, useState } from 'react';
import { formatDisplayDate } from '../../platform/displayDate';
import type { Workspace } from '../../domain/model';
import type { Command, Result } from '../../application/contracts';
import {
  DAY_MARKERS,
  previewCalendar,
  type CalendarPreview,
} from '../../integrations/xmlcalendar';

export interface CalendarProps {
  ws: Workspace;
  dispatch?: (command: Command) => Promise<Result<{ rev: number }>>;
}

const KINDS: Array<{ value: string; label: string }> = [
  { value: 'workday', label: 'Рабочий день' },
  { value: 'short', label: 'Сокращённый день' },
  { value: 'holiday', label: 'Праздник' },
  { value: 'weekend', label: 'Выходной' },
  { value: 'working_weekend', label: 'Рабочий выходной' },
];

export function Calendar({ ws, dispatch }: CalendarProps) {
  const [year, setYear] = useState(ws.asOfDay.slice(0, 4));
  const [preview, setPreview] = useState<CalendarPreview | null>(null);
  const [regionConfirmed, setRegionConfirmed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [manualDay, setManualDay] = useState('');
  const [manualKind, setManualKind] = useState('workday');
  const [manualMinutes, setManualMinutes] = useState('480');
  const [manualLabel, setManualLabel] = useState('');

  const standardMinutes = ws.settings.standardWorkdayMinutes;
  const overrides = useMemo(() => Object.values(ws.calendar.overrides ?? {}), [ws.calendar.overrides]);

  const handleFile = useCallback(
    async (file: File) => {
      setError(null);
      setNotice(null);
      setFileName(file.name);
      try {
        const text = await file.text();
        const result = previewCalendar(text, Number(year), 'ru', ws, { standardMinutes });
        setPreview(result);
        setRegionConfirmed(result.regionConfirmed);
      } catch (e) {
        setPreview(null);
        setError(e instanceof Error ? e.message : 'Не удалось прочитать файл');
      }
    },
    [standardMinutes, ws, year],
  );

  const handleApply = useCallback(() => {
    if (!preview || !dispatch) return;
    if (preview.issues.length > 0 && !regionConfirmed) {
      setError('Сначала устраните замечания или подтвердите регион');
      return;
    }
    const days = preview.days.map((d) => ({ day: d.day, kind: d.kind, minutes: d.minutes, label: d.label }));
    void dispatch({
      type: 'importCalendar',
      year: preview.year,
      country: 'ru',
      source: 'xmlcalendar.ru',
      importedAt: new Date().toISOString(),
      days,
    }).then((res) => {
      setError(res.ok ? null : res.error.message);
      setNotice(res.ok ? 'Календарь загружен' : null);
      if (res.ok) setPreview(null);
    });
  }, [dispatch, preview, regionConfirmed]);

  const handleManual = useCallback(() => {
    if (!dispatch || !manualDay) return;
    const minutes = Number(manualMinutes);
    void dispatch({
      type: 'setCalendarDay',
      day: manualDay,
      layer: 'override',
      kind: manualKind as never,
      minutes: Number.isFinite(minutes) ? minutes : 0,
      label: manualLabel.trim() || null,
    }).then((res) => {
      setError(res.ok ? null : res.error.message);
      if (res.ok) {
        setNotice('Ручная поправка сохранена');
        setManualDay('');
        setManualLabel('');
      }
    });
  }, [dispatch, manualDay, manualKind, manualLabel, manualMinutes]);

  return (
    <section className="calendar-screen" data-testid="calendar-screen">
      <h2 className="toolbar-title">Производственный календарь</h2>
      <p className="muted">
        Импорт годового JSON XMLCalendar из локального файла. Загрузка выполняется только по
        явной команде, приоритет имеют ручные поправки.
      </p>

      <div className="settings-card calendar-import"><h3>Загрузка календаря</h3><div className="calendar-toolbar">
        <label className="calendar-field">
          Год
          <input
            className="register-search"
            type="number"
            min={2000}
            max={2100}
            data-testid="calendar-year"
            value={year}
            onChange={(e) => setYear(e.target.value)}
          />
        </label>
        <div className="calendar-field">
          <span>Файл календаря</span>
          <label className="settings-file-picker">
          <span className="settings-file-name">{fileName || 'Файл не выбран'}</span><span className="settings-file-action">Выбрать файл</span>
          <input
            ref={fileRef}
            type="file"
            aria-label="Выбрать файл календаря"
            accept="application/json,.json"
            data-testid="calendar-file"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleFile(file);
            }}
          />
          </label>
        </div>
      </div></div>

      {fileName ? <p className="muted" data-testid="calendar-file-name">Файл: {fileName}</p> : null}
      {notice ? (
        <div className="register-notice" role="status" data-testid="calendar-notice">
          {notice}
        </div>
      ) : null}
      {error ? (
        <div className="trash-error" role="alert" data-testid="calendar-error">
          {error}
        </div>
      ) : null}

      {preview ? (
        <div className="calendar-preview" data-testid="calendar-preview">
          <h3>Предпросмотр: {preview.year}</h3>
          <ul className="calendar-summary">
            <li data-testid="calendar-summary-holidays">Праздников: {preview.summary.holidays}</li>
            <li data-testid="calendar-summary-days-off">Выходных: {preview.summary.daysOff}</li>
            <li data-testid="calendar-summary-short">Сокращённых: {preview.summary.shortened}</li>
            <li data-testid="calendar-summary-saturdays">Рабочих суббот: {preview.summary.workingSaturdays}</li>
            <li data-testid="calendar-summary-total">Дней в файле: {preview.summary.total}</li>
          </ul>
          {preview.issues.length > 0 ? (
            <ul className="calendar-issues" data-testid="calendar-issues">
              {preview.issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          ) : null}
          {!preview.regionConfirmed ? (
            <label className="calendar-confirm">
              <input
                type="checkbox"
                data-testid="calendar-region-confirm"
                checked={regionConfirmed}
                onChange={(e) => setRegionConfirmed(e.target.checked)}
              />
              Подтверждаю, что это календарь России
            </label>
          ) : null}
          <div className="calendar-table-wrap">
          <table className="calendar-table">
            <thead>
              <tr>
                <th>Дата</th>
                <th>Вид</th>
                <th>Минут</th>
                <th>Название</th>
                <th>Прежнее значение</th>
              </tr>
            </thead>
            <tbody>
              {preview.changes.map((change) => (
                <tr key={change.day} data-testid={`calendar-change-${change.day}`}>
                  <td>{formatDisplayDate(change.day)}</td>
                  <td>
                    {DAY_MARKERS[change.kind]}
                    {change.marker === '+' ? ' +' : ''}
                    {change.manual ? ' (ручная поправка)' : ''}
                  </td>
                  <td>{change.minutes}</td>
                  <td>{change.label ?? '—'}</td>
                  <td>{change.previous ? `${change.previous.kind}, ${change.previous.minutes} мин` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          <p className="muted">Изменений в предпросмотре: {preview.changes.length}.</p>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="calendar-apply"
            disabled={preview.days.length === 0}
            onClick={handleApply}
          >
            Загрузить календарь
          </button>
        </div>
      ) : null}

      <section className="calendar-manual" data-testid="calendar-manual">
        <h3>Ручная поправка</h3>
        <div className="calendar-toolbar">
          <label className="calendar-field">
            Дата
            <input
              className="register-search"
              type="date"
              data-testid="calendar-manual-day"
              value={manualDay}
              onChange={(e) => setManualDay(e.target.value)}
            />
          </label>
          <label className="calendar-field">
            Вид
            <select
              className="select"
              data-testid="calendar-manual-kind"
              value={manualKind}
              onChange={(e) => setManualKind(e.target.value)}
            >
              {KINDS.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </select>
          </label>
          <label className="calendar-field">
            Минут
            <input
              className="register-search"
              type="number"
              min={0}
              data-testid="calendar-manual-minutes"
              value={manualMinutes}
              onChange={(e) => setManualMinutes(e.target.value)}
            />
          </label>
          <label className="calendar-field">
            Название
            <input
              className="register-search"
              type="text"
              data-testid="calendar-manual-label"
              value={manualLabel}
              onChange={(e) => setManualLabel(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="btn"
            data-testid="calendar-manual-save"
            disabled={!manualDay}
            onClick={handleManual}
          >
            Сохранить поправку
          </button>
        </div>
        {overrides.length > 0 ? (
          <ul className="calendar-overrides" data-testid="calendar-overrides">
            {overrides.map((day) => (
              <li key={day.day}>
                {formatDisplayDate(day.day)} — {DAY_MARKERS[day.kind]} {day.minutes} мин {day.label ?? ''}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">Ручных поправок пока нет.</p>
        )}
      </section>
    </section>
  );
}
