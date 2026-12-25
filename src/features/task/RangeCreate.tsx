/** Calendar range creation: a single atomic task prefilled from the selected range (T20). */
import { useMemo, useState, type FormEvent } from 'react';
import type { DateOnly, ID, Workspace } from '../../domain/model';
import { isDateOnly } from '../../domain/model';
import { effectiveCalendar, workingDays } from '../../domain/calendar';
import { OperationGate } from '../../application/store';
import type { Command } from '../../application/contracts';
import { type CreateDispatch } from './QuickCreate';
import './create.css';

export interface RangeSelectionInitial {
  employeeId: ID;
  startDay: DateOnly;
  endDay: DateOnly;
}

export interface RangeSelectionDefaults {
  start: DateOnly;
  durationDays: number;
  workingDaysCount: number;
}

/**
 * Derives the start day and duration from a calendar selection using the working
 * calendar (weekends, holidays, shortened days and unavailable absences).
 * A range without working days starts on the selection start and lasts one day.
 */
export function rangeSelectionDefaults(
  ws: Workspace,
  employeeId: ID,
  startDay: DateOnly,
  endDay: DateOnly,
): RangeSelectionDefaults {
  const start = startDay <= endDay ? startDay : endDay;
  const end = startDay <= endDay ? endDay : startDay;
  const employee = ws.employees.find((e) => e.id === employeeId);
  if (!employee) return { start, durationDays: 1, workingDaysCount: 0 };
  let days: DateOnly[] = [];
  try {
    days = workingDays(effectiveCalendar(ws), employeeId, { start, end });
  } catch {
    days = [];
  }
  if (days.length === 0) return { start, durationDays: 1, workingDaysCount: 0 };
  return { start: days[0], durationDays: days.length, workingDaysCount: days.length };
}

export interface RangeCreateProps {
  ws: Workspace;
  dispatch: CreateDispatch;
  initial: RangeSelectionInitial;
  onCreated?: () => void;
  onCancel?: () => void;
}

export function RangeCreate({ ws, dispatch, initial, onCreated, onCancel }: RangeCreateProps) {
  const employees = useMemo(() => ws.employees.filter((e) => !e.archivedAt), [ws.employees]);
  const workTypes = useMemo(() => ws.workTypes.filter((w) => !w.archivedAt), [ws.workTypes]);
  const defaults = useMemo(
    () => rangeSelectionDefaults(ws, initial.employeeId, initial.startDay, initial.endDay),
    [ws, initial.employeeId, initial.startDay, initial.endDay],
  );
  const [title, setTitle] = useState('');
  const [jiraKey, setJiraKey] = useState('');
  const [employeeId, setEmployeeId] = useState(initial.employeeId);
  const [start, setStart] = useState<DateOnly>(defaults.start);
  const [durationDays, setDurationDays] = useState(String(defaults.durationDays));
  const [workTypeId, setWorkTypeId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [gate] = useState(() => new OperationGate());

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError('Название не может быть пустым');
      return;
    }
    if (!employeeId || !employees.some((emp) => emp.id === employeeId)) {
      setError('Выберите исполнителя');
      return;
    }
    if (!isDateOnly(start)) {
      setError('Некорректная дата начала');
      return;
    }
    const trimmedDays = durationDays.trim();
    const parsedDays = Number(trimmedDays);
    if (trimmedDays === '' || !Number.isInteger(parsedDays) || parsedDays <= 0) {
      setError('Длительность должна быть положительным целым числом дней');
      return;
    }
    setBusy(true);
    const command: Command = {
      type: 'createTaskTree',
      input: {
        title: cleanTitle,
        jiraKey: jiraKey.trim() || null,
        workTypeId: workTypeId || null,
        employeeId,
        requestedDays: parsedDays,
        placement: { employeeId, start },
      },
    };
    const operationId = gate.begin(JSON.stringify(command));
    const res = await dispatch(command, { context: { operationId } });
    setBusy(false);
    if (!res.ok) {
      gate.failed(operationId, res.error.code);
      setError(res.error.message);
      return;
    }
    gate.done(operationId);
    setError(null);
    onCreated?.();
  };

  return (
    <form className="create-form" data-testid="range-create" noValidate onSubmit={(e) => void submit(e)}>
      <p className="form-hint">
        Создаётся одна атомарная задача. Исполнитель, начало и длительность подставлены из выделения с учётом
        рабочего календаря.
      </p>
      <div className="form-grid">
        <label className="form-field form-field-wide">
          Название
          <input
            data-testid="range-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Название задачи"
            autoComplete="off"
          />
        </label>
        <label className="form-field">
          Ключ Jira
          <input
            data-testid="range-jira"
            value={jiraKey}
            onChange={(e) => setJiraKey(e.target.value)}
            placeholder="TT-000"
            autoComplete="off"
          />
        </label>
        <label className="form-field">
          Тип работы
          <select data-testid="range-worktype" value={workTypeId} onChange={(e) => setWorkTypeId(e.target.value)}>
            <option value="">Без типа</option>
            {workTypes.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </label>
        <label className="form-field">
          Исполнитель
          <select data-testid="range-employee" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
            {employees.map((emp) => (
              <option key={emp.id} value={emp.id}>
                {emp.fullName}
              </option>
            ))}
          </select>
        </label>
        <label className="form-field">
          Начало
          <input type="date" data-testid="range-start" value={start} onChange={(e) => setStart(e.target.value)} />
        </label>
        <label className="form-field">
          Длительность, раб. дн.
          <input
            data-testid="range-duration"
            inputMode="numeric"
            value={durationDays}
            onChange={(e) => setDurationDays(e.target.value)}
          />
        </label>
      </div>
      {error ? (
        <p className="form-error" role="alert" data-testid="range-error">
          {error}
        </p>
      ) : null}
      <div className="form-actions">
        <button type="submit" className="btn btn-primary" data-testid="range-submit" disabled={busy}>
          Создать
        </button>
        <button type="button" className="btn" data-testid="range-cancel" onClick={onCancel} disabled={busy}>
          Отмена
        </button>
      </div>
    </form>
  );
}
