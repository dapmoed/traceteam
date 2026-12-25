/** Production calendar settings: import of the Russian calendar and manual corrections (T24). */
import { useCallback, useMemo, useRef, useState } from 'react';
import { formatDisplayDate } from '../../platform/displayDate';
import type { Period, Workspace } from '../../domain/model';
import { validateCalendar } from '../../domain/calendar';
import type { Command, Result } from '../../application/contracts';
import { previewCalendarImport } from '../../application/calendarChanges';
import { loadCalendarSource } from '../../platform/calendarSource';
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

const WEEK_DAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const DURATION_HOURS = [4, 5, 6, 7, 8, 9, 10, 11, 12];

function hoursLabel(hours: number): string {
  const word = hours === 1 ? 'час' : hours >= 2 && hours <= 4 ? 'часа' : 'часов';
  return `${hours} ${word}`;
}

function describePeriods(periods: Period[]): string {
  return periods
    .map((p) => `${formatDisplayDate(p.start)} — ${formatDisplayDate(p.end)} (${p.workDays} раб. дн.)`)
    .join('; ');
}

export function Calendar({ ws, dispatch }: CalendarProps) {
  const [year, setYear] = useState(ws.asOfDay.slice(0, 4));
  const [preview, setPreview] = useState<CalendarPreview | null>(null);
  const [regionConfirmed, setRegionConfirmed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [selectedConflicts, setSelectedConflicts] = useState<string[]>([]);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [weekDraft, setWeekDraft] = useState<number[]>(() => [...ws.calendar.weeklyMinutes]);
  const [durationDraft, setDurationDraft] = useState<number>(() => ws.settings.standardWorkdayMinutes);
  const [weekSaving, setWeekSaving] = useState(false);

  const [manualDay, setManualDay] = useState('');
  const [manualKind, setManualKind] = useState('workday');
  const [manualMinutes, setManualMinutes] = useState('480');
  const [manualLabel, setManualLabel] = useState('');

  const standardMinutes = ws.settings.standardWorkdayMinutes;
  const overrides = useMemo(() => Object.values(ws.calendar.overrides ?? {}), [ws.calendar.overrides]);
  const importPlan = useMemo(
    () => (preview ? previewCalendarImport(ws, preview.year, preview.days, 'xmlcalendar.ru') : null),
    [preview, ws],
  );
  const durationOptions = useMemo(() => {
    const values = new Set(DURATION_HOURS.map((h) => h * 60));
    values.add(durationDraft);
    return [...values].sort((a, b) => a - b).map((minutes) => ({
      minutes,
      label: hoursLabel(Math.round((minutes / 60) * 10) / 10),
    }));
  }, [durationDraft]);

  const openPreview = useCallback(
    (result: CalendarPreview, name: string | null) => {
      setPreview(result);
      setRegionConfirmed(result.regionConfirmed);
      setFileName(name);
      const plan = previewCalendarImport(ws, result.year, result.days, 'xmlcalendar.ru');
      setSelectedConflicts(plan.moves.map((move) => move.taskId));
    },
    [ws],
  );

  const handleFile = useCallback(
    async (file: File) => {
      setError(null);
      setNotice(null);
      try {
        const text = await file.text();
        const result = previewCalendar(text, Number(year), 'ru', ws, { standardMinutes });
        openPreview(result, file.name);
      } catch (e) {
        setPreview(null);
        setSelectedConflicts([]);
        setFileName(null);
        setError(e instanceof Error ? e.message : 'Не удалось прочитать файл');
      }
    },
    [openPreview, standardMinutes, ws, year],
  );

  const handleSourceLoad = useCallback(async () => {
    if (sourceLoading) return;
    setError(null);
    setNotice(null);
    setSourceLoading(true);
    try {
      const loaded = await loadCalendarSource(Number(year));
      if (!loaded.ok) {
        setPreview(null);
        setSelectedConflicts([]);
        setFileName(null);
        setError(loaded.error);
        return;
      }
      const result = previewCalendar(loaded.text, Number(year), 'ru', ws, {
        standardMinutes,
        source: 'xmlcalendar.ru',
      });
      openPreview(result, 'calendar.json (xmlcalendar.ru)');
    } finally {
      setSourceLoading(false);
    }
  }, [openPreview, sourceLoading, standardMinutes, ws, year]);

  const handleApply = useCallback(() => {
    if (!preview || !dispatch) return;
    if (preview.blockingIssues.length > 0) {
      setError(preview.blockingIssues[0]);
      return;
    }
    if (!preview.regionConfirmed && !regionConfirmed) {
      setError('Сначала подтвердите регион календаря');
      return;
    }
    const days = preview.days.map((d) => ({ day: d.day, kind: d.kind, minutes: d.minutes, label: d.label }));
    const moves = (importPlan?.moves ?? [])
      .filter((move) => selectedConflicts.includes(move.taskId))
      .map((move) => ({
        taskId: move.taskId,
        employeeId: move.employeeId,
        grabbedDay: move.grabbedDay,
        to: move.to,
        targetDay: move.targetDay,
      }));
    void dispatch({
      type: 'importCalendar',
      year: preview.year,
      country: 'ru',
      source: 'xmlcalendar.ru',
      importedAt: new Date().toISOString(),
      days,
      moves,
    }).then((res) => {
      setError(res.ok ? null : res.error.message);
      setNotice(res.ok ? 'Календарь загружен' : null);
      if (res.ok) {
        setPreview(null);
        setSelectedConflicts([]);
      }
    });
  }, [dispatch, importPlan, preview, regionConfirmed, selectedConflicts]);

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

  const toggleWeekDay = useCallback((weekday: number) => {
    setWeekDraft((prev) =>
      prev.map((minutes, index) => (index === weekday ? (minutes > 0 ? 0 : durationDraft) : minutes)),
    );
  }, [durationDraft]);

  const changeDuration = useCallback((minutes: number) => {
    setDurationDraft(minutes);
    setWeekDraft((prev) => prev.map((value) => (value > 0 ? minutes : 0)));
  }, []);

  const cancelWeek = useCallback(() => {
    setWeekDraft([...ws.calendar.weeklyMinutes]);
    setDurationDraft(ws.settings.standardWorkdayMinutes);
    setError(null);
    setNotice(null);
  }, [ws.calendar.weeklyMinutes, ws.settings.standardWorkdayMinutes]);

  const saveWeek = useCallback(async () => {
    if (!dispatch || weekSaving) return;
    setError(null);
    setNotice(null);
    const issues = validateCalendar({ ...ws.calendar, weeklyMinutes: weekDraft });
    if (issues.length > 0) {
      setError(issues[0]);
      return;
    }
    setWeekSaving(true);
    try {
      let failed: string | null = null;
      for (let weekday = 0; weekday < 7; weekday += 1) {
        if ((ws.calendar.weeklyMinutes[weekday] ?? 0) === weekDraft[weekday]) continue;
        const res = await dispatch({ type: 'setCalendarWeek', weekday, minutes: weekDraft[weekday] });
        if (!res.ok) {
          failed = res.error.message;
          break;
        }
      }
      if (!failed && ws.settings.standardWorkdayMinutes !== durationDraft) {
        const res = await dispatch({
          type: 'setField',
          entity: 'setting',
          id: 'workspace-settings',
          field: 'standardWorkdayMinutes',
          value: durationDraft,
        });
        if (!res.ok) failed = res.error.message;
      }
      if (failed) {
        setError(failed);
        return;
      }
      setNotice('Рабочая неделя сохранена');
    } finally {
      setWeekSaving(false);
    }
  }, [dispatch, durationDraft, weekDraft, weekSaving, ws.calendar, ws.settings.standardWorkdayMinutes]);

  const toggleConflict = useCallback((taskId: string) => {
    setSelectedConflicts((prev) =>
      prev.includes(taskId) ? prev.filter((id) => id !== taskId) : [...prev, taskId],
    );
  }, []);

  const regionReady = Boolean(preview?.regionConfirmed) || regionConfirmed;
  const applyDisabled =
    !preview || preview.days.length === 0 || preview.blockingIssues.length > 0 || !regionReady;

  return (
    <section className="calendar-screen" data-testid="calendar-screen">
      <h2 className="toolbar-title">Рабочий календарь</h2>
      <p className="muted">
        Расписание команды учитывает выходные, праздники и переносы рабочих дней. Ручная поправка
        имеет приоритет над импортом, импорт — над обычной рабочей неделей.
      </p>

      <div className="settings-card calendar-week" data-testid="calendar-week">
        <h3>Рабочее время</h3>
        <div className="calendar-week-row">
          <div className="calendar-week-label">
            <strong>Рабочие дни</strong>
            <span className="muted">До применения исключений календаря</span>
          </div>
          <div className="calendar-week-days" role="group" aria-label="Рабочие дни">
            {WEEK_DAYS.map((label, index) => (
              <button
                key={label}
                type="button"
                className={`calendar-week-day${weekDraft[index] > 0 ? ' is-active' : ''}`}
                aria-pressed={weekDraft[index] > 0}
                data-testid={`calendar-week-day-${index}`}
                onClick={() => toggleWeekDay(index)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="calendar-week-row">
          <div className="calendar-week-label">
            <strong>Продолжительность рабочего дня</strong>
            <span className="muted">Для планирования и расчёта загрузки</span>
          </div>
          <select
            className="select"
            data-testid="calendar-week-duration"
            value={durationDraft}
            onChange={(e) => changeDuration(Number(e.target.value))}
          >
            {durationOptions.map((option) => (
              <option key={option.minutes} value={option.minutes}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div className="calendar-week-actions">
          <button type="button" className="btn" data-testid="calendar-week-cancel" onClick={cancelWeek}>
            Отмена
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="calendar-week-save"
            disabled={weekSaving}
            onClick={() => void saveWeek()}
          >
            Сохранить
          </button>
        </div>
      </div>

      <div className="settings-card calendar-import">
        <h3>Производственный календарь РФ</h3>
        <div className="calendar-toolbar">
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
              <span className="settings-file-name">{fileName || 'Файл не выбран'}</span>
              <span className="settings-file-action">Выбрать файл</span>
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
        </div>
        <div className="calendar-source-actions">
          <button
            type="button"
            className="btn"
            data-testid="calendar-source-load"
            disabled={sourceLoading}
            onClick={() => void handleSourceLoad()}
          >
            {sourceLoading ? 'Загрузка…' : 'Загрузить календарь'}
          </button>
          <span className="muted">
            Загрузка с xmlcalendar.ru только по запросу. Без сети выберите локальный файл.
          </span>
        </div>
      </div>

      {fileName ? (
        <p className="muted" data-testid="calendar-file-name">
          Файл: {fileName}
        </p>
      ) : null}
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

          {importPlan && importPlan.conflicts.length > 0 ? (
            <div className="calendar-conflicts" data-testid="calendar-conflicts">
              <h4>Конфликты с расписанием</h4>
              <p className="muted">
                Отметьте работы, которые нужно перенести после изменения календаря. Невыбранные
                работы сохранят прежние границы.
              </p>
              <ul className="conflicts-list">
                {importPlan.conflicts.map((conflict) => (
                  <li
                    key={conflict.taskId}
                    className="conflicts-item"
                    data-testid={`calendar-conflict-${conflict.taskId}`}
                  >
                    <label className="conflicts-label">
                      <input
                        type="checkbox"
                        data-testid={`calendar-conflict-select-${conflict.taskId}`}
                        checked={selectedConflicts.includes(conflict.taskId)}
                        disabled={!conflict.resolvable}
                        onChange={() => toggleConflict(conflict.taskId)}
                      />
                      <span>
                        <strong>{conflict.taskTitle}</strong> — {conflict.employeeName},{' '}
                        {formatDisplayDate(conflict.day)}
                      </span>
                    </label>
                    <span className={conflict.resolvable ? 'conflicts-message' : 'conflicts-message is-error'}>
                      {conflict.message}
                    </span>
                    <span className="conflicts-bounds" data-testid={`calendar-conflict-before-${conflict.taskId}`}>
                      Прежние границы: {describePeriods(conflict.beforePeriods)}
                    </span>
                    {conflict.afterPeriods ? (
                      <span className="conflicts-bounds" data-testid={`calendar-conflict-after-${conflict.taskId}`}>
                        После переноса: {describePeriods(conflict.afterPeriods)}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
              <p className="muted" data-testid="calendar-conflict-selected">
                Выбрано к переносу: {selectedConflicts.length}
              </p>
            </div>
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
            disabled={applyDisabled}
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
