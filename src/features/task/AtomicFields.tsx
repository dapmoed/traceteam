/** Atomic work fields of the task card: autosave T08, periods T15, status T13, Jira T12 (T21). */
import { useMemo, useState } from 'react';
import type { Atomic, AtomicStatus, Cycle, Employee, Period, Task, Workspace } from '../../domain/model';
import { isDateOnly, sortPeriods } from '../../domain/model';
import { formatDisplayDate as formatRu } from '../../platform/displayDate';
import type { Command, Result } from '../../application/contracts';
import type { Autosave } from '../../application/autosave';
import { effectiveCalendar, shiftWorkday } from '../../domain/calendar';
import { duplicateKeyWarning, normalizeIssueKey, parseIssue } from '../../integrations/jiraLink';

export type RunAction = (command: Command) => Promise<Result<{ rev: number }>>;

export const ATOMIC_STATUS_LABELS: Record<AtomicStatus, string> = {
  open: 'Открыта',
  active: 'В работе',
  paused: 'На паузе',
  closed: 'Закрыта',
};

export interface JiraKeyInputProps {
  ws: Workspace;
  auto: Autosave;
  task: Task;
  testId: string;
  label?: string;
  readOnly?: boolean;
  onOpenJira?: (key: string) => void;
}

/** Optional Jira key field: accepts bare keys and links of the configured Jira server only. */
export function JiraKeyInput({ ws, auto, task, testId, label, readOnly, onOpenJira }: JiraKeyInputProps) {
  const resolved = auto.resolve<string | null>('task', task.id, 'jiraKey', task.jiraKey) ?? '';
  const [text, setText] = useState(resolved);
  const [invalid, setInvalid] = useState<string | null>(null);
  const base = ws.settings.jiraBaseUrl;

  const parsedText = text.trim() ? parseIssue(text.trim(), base) : null;
  const duplicate = parsedText ? duplicateKeyWarning(ws, parsedText, task.id) : null;

  const onChange = (value: string) => {
    setText(value);
    const trimmed = value.trim();
    if (!trimmed) {
      setInvalid(null);
      auto.set('task', task.id, 'jiraKey', null);
      return;
    }
    const parsed = parseIssue(trimmed, base);
    if (parsed) {
      setInvalid(null);
      auto.set('task', task.id, 'jiraKey', parsed);
    } else {
      auto.discard('task', task.id, 'jiraKey');
    }
  };

  const onBlur = () => {
    const trimmed = text.trim();
    if (!trimmed) {
      setInvalid(null);
      void auto.flush(task.id);
      return;
    }
    const parsed = parseIssue(trimmed, base);
    if (!parsed) {
      setInvalid('Некорректный ключ Jira. Укажите ключ вида TT-127 или ссылку Jira');
      return;
    }
    setInvalid(null);
    setText(parsed);
    void auto.flush(task.id);
  };

  const open = () => {
    const trimmed = text.trim();
    const key = parseIssue(trimmed, base) ?? normalizeIssueKey(trimmed);
    if (!key) {
      setInvalid('Некорректный ключ Jira');
      return;
    }
    setInvalid(null);
    onOpenJira?.(key);
  };

  return (
    <div className="jira-key-field">
      {label ? <span className="field-label">{label}</span> : null}
      <div className="jira-key-row">
        <input
          data-testid={testId}
          value={text}
          readOnly={readOnly}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          placeholder="TT-127"
          aria-label={label ?? 'Ключ Jira'}
          autoComplete="off"
        />
        <button
          type="button"
          className="jira-open"
          data-testid={`${testId}-open`}
          onClick={open}
          title="Открыть в Jira"
        >
          Jira ↗
        </button>
      </div>
      {invalid ? (
        <p className="form-error" role="alert" data-testid={`${testId}-error`}>
          {invalid}
        </p>
      ) : null}
      {duplicate ? (
        <p className="field-warning" data-testid={`${testId}-duplicate`}>
          {duplicate}
        </p>
      ) : null}
    </div>
  );
}

function formatShortDay(day: string): string {
  const [, m, d] = day.split('-');
  return `${d}.${m}`;
}

function formatFirstPlan(periods: Period[] | null): string {
  if (!periods || periods.length === 0) return '—';
  return sortPeriods(periods)
    .map((p) => `${formatShortDay(p.start)} – ${formatShortDay(p.end)}`)
    .join(', ');
}

interface PeriodRowProps {
  ws: Workspace;
  taskId: string;
  period: Period;
  index: number;
  showTitle: boolean;
  employeeId: string | null;
  readOnly: boolean;
  locked: boolean;
  runAction: RunAction;
  onError: (message: string | null) => void;
}

function PeriodRow({
  ws,
  taskId,
  period,
  index,
  showTitle,
  employeeId,
  readOnly,
  locked,
  runAction,
  onError,
}: PeriodRowProps) {
  const [durationText, setDurationText] = useState(String(period.workDays));
  const [prevWorkDays, setPrevWorkDays] = useState(period.workDays);
  if (prevWorkDays !== period.workDays) {
    setPrevWorkDays(period.workDays);
    setDurationText(String(period.workDays));
  }
  const [gapText, setGapText] = useState(String(period.gapBefore));
  const [prevGap, setPrevGap] = useState(period.gapBefore);
  if (prevGap !== period.gapBefore) {
    setPrevGap(period.gapBefore);
    setGapText(String(period.gapBefore));
  }
  const isFirst = index === 0;
  const disabled = readOnly || locked;

  const resizeEdge = (edge: 'start' | 'end', day: string) => {
    if (!isDateOnly(day)) return;
    void runAction({ type: 'resizePeriod', taskId, periodId: period.id, edge, day }).then((res) => {
      onError(res.ok ? null : res.error.message);
    });
  };

  const changeDuration = (value: string) => {
    setDurationText(value);
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed) || Number(trimmed) <= 0) {
      onError('Длительность должна быть положительным целым числом дней');
      return;
    }
    if (!employeeId) {
      onError('Сначала выберите исполнителя');
      return;
    }
    try {
      const target = shiftWorkday(effectiveCalendar(ws), employeeId, period.start, Number(trimmed) - 1);
      onError(null);
      void runAction({ type: 'resizePeriod', taskId, periodId: period.id, edge: 'end', day: target }).then((res) => {
        onError(res.ok ? null : res.error.message);
      });
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Не удалось изменить длительность');
    }
  };

  const changeGap = (value: string) => {
    setGapText(value);
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) {
      onError('Промежуток не может быть отрицательным');
      return;
    }
    onError(null);
    void runAction({ type: 'setGap', taskId, periodId: period.id, gapBefore: Number(trimmed) }).then((res) => {
      onError(res.ok ? null : res.error.message);
    });
  };

  return (
    <div className="period-row" data-testid={`period-row-${isFirst ? 'first' : period.id}`}>
      {showTitle ? (
        <div className="period-row-title">
          <span>Период {index + 1}</span>
          {!isFirst && period.gapBefore === 0 && !disabled ? (
            <button
              type="button"
              className="link-like"
              data-testid={`period-merge-${period.id}`}
              onClick={() => {
                void runAction({ type: 'mergePeriods', taskId, periodId: period.id }).then((res) => {
                  onError(res.ok ? null : res.error.message);
                });
              }}
            >
              Объединить
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="period-row-grid">
        <label className="card-field">
          Начало
          <input
            type="date"
            data-testid={isFirst ? 'atomic-start' : `period-start-${period.id}`}
            value={period.start}
            disabled={disabled}
            onChange={(e) => resizeEdge('start', e.target.value)}
            aria-label="Начало периода"
          />
        </label>
        <label className="card-field">
          Окончание
          <input
            type="date"
            data-testid={isFirst ? 'atomic-end' : `period-end-${period.id}`}
            value={period.end}
            disabled={disabled}
            onChange={(e) => resizeEdge('end', e.target.value)}
            aria-label="Окончание периода"
          />
        </label>
        <label className="card-field">
          Длительность
          <div className="input-with-suffix">
            <input
              type="text"
              inputMode="numeric"
              data-testid={isFirst ? 'atomic-duration' : `period-duration-${period.id}`}
              value={durationText}
              disabled={disabled}
              onChange={(e) => changeDuration(e.target.value)}
              aria-label="Длительность периода в рабочих днях"
            />
            <span className="input-suffix">раб. дн.</span>
          </div>
        </label>
        {!isFirst ? (
          <label className="card-field">
            Промежуток
            <input
              type="text"
              inputMode="numeric"
              data-testid={`period-gap-${period.id}`}
              value={gapText}
              disabled={disabled}
              onChange={(e) => changeGap(e.target.value)}
              aria-label="Промежуток перед периодом в рабочих днях"
            />
          </label>
        ) : null}
      </div>
    </div>
  );
}

export interface AtomicFieldsProps {
  ws: Workspace;
  auto: Autosave;
  runAction: RunAction;
  task: Task;
  atomic: Atomic;
  cycle: Cycle;
  readOnly?: boolean;
  onOpenJira: (key: string) => void;
}

/** Fields of the selected atomic work (also used by a standalone atomic card). */
export function AtomicFields(props: AtomicFieldsProps) {
  return <AtomicFieldsInner key={`${props.task.id}:${props.cycle.id}`} {...props} />;
}

function AtomicFieldsInner({ ws, auto, runAction, task, atomic, cycle, readOnly, onOpenJira }: AtomicFieldsProps) {
  const locked = Boolean(cycle.closedOn) || atomic.status === 'closed';
  const sortedPeriods = useMemo(() => sortPeriods(cycle.periods), [cycle.periods]);
  const periodCount = sortedPeriods.length;
  const firstPeriod = sortedPeriods[0] ?? null;
  const firstWorkDays = firstPeriod?.workDays ?? null;
  const totalWorkDays = sortedPeriods.reduce((sum, p) => sum + p.workDays, 0);

  const [statusError, setStatusError] = useState<string | null>(null);
  const [pausePrompt, setPausePrompt] = useState(false);
  const [pauseComment, setPauseComment] = useState('');
  const [pauseError, setPauseError] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [estimateText, setEstimateText] = useState(cycle.estimateMin === null ? '' : String(cycle.estimateMin));
  const [estimateFocused, setEstimateFocused] = useState(false);
  const [prevEstimate, setPrevEstimate] = useState(cycle.estimateMin);
  if (!estimateFocused && prevEstimate !== cycle.estimateMin) {
    setPrevEstimate(cycle.estimateMin);
    setEstimateText(cycle.estimateMin === null ? '' : String(cycle.estimateMin));
  }
  const [durationText, setDurationText] = useState(
    periodCount === 0
      ? cycle.requestedDays === null
        ? ''
        : String(cycle.requestedDays)
      : periodCount === 1
        ? String(firstPeriod?.workDays ?? '')
        : String(totalWorkDays),
  );
  const [durationFocused, setDurationFocused] = useState(false);
  const [prevDurationKey, setPrevDurationKey] = useState(
    `${cycle.requestedDays ?? ''}|${periodCount}|${firstWorkDays ?? ''}|${totalWorkDays}`,
  );
  const durationKey = `${cycle.requestedDays ?? ''}|${periodCount}|${firstWorkDays ?? ''}|${totalWorkDays}`;
  if (!durationFocused && prevDurationKey !== durationKey) {
    setPrevDurationKey(durationKey);
    if (periodCount === 0) setDurationText(cycle.requestedDays === null ? '' : String(cycle.requestedDays));
    else if (periodCount === 1) setDurationText(firstWorkDays === null ? '' : String(firstWorkDays));
    else setDurationText(String(totalWorkDays));
  }
  const [addPeriodOpen, setAddPeriodOpen] = useState(false);
  const [addPeriodDate, setAddPeriodDate] = useState('');
  const [addPeriodError, setAddPeriodError] = useState<string | null>(null);

  const title = auto.resolve<string>('task', task.id, 'title', task.title);
  const description = auto.resolve<string | null>('task', task.id, 'description', task.description ?? '') ?? '';
  const workTypeId = auto.resolve<string | null>('atomic', task.id, 'workTypeId', atomic.workTypeId) ?? '';
  const employeeId = auto.resolve<string | null>('cycle', cycle.id, 'employeeId', cycle.employeeId) ?? '';

  const workTypes = useMemo(() => {
    const list = ws.workTypes.filter((w) => !w.archivedAt || w.id === workTypeId);
    return list;
  }, [ws.workTypes, workTypeId]);

  const employees = useMemo(() => {
    const list = ws.employees.filter((e) => !e.archivedAt || e.id === employeeId);
    return list;
  }, [ws.employees, employeeId]);

  const selectStatus = (next: AtomicStatus) => {
    if (readOnly) return;
    setStatusError(null);
    if (next === 'paused') {
      setPausePrompt(true);
      setPauseComment('');
      setPauseError(null);
      return;
    }
    setPausePrompt(false);
    void runAction({ type: 'changeStatus', taskId: task.id, to: next }).then((res) => {
      setStatusError(res.ok ? null : res.error.message);
    });
  };

  const confirmPause = () => {
    setPauseError(null);
    void runAction({
      type: 'changeStatus',
      taskId: task.id,
      to: 'paused',
      comment: pauseComment.trim() ? pauseComment.trim() : null,
    }).then((res) => {
      if (!res.ok) {
        setPauseError(res.error.message);
        return;
      }
      setPausePrompt(false);
      setPauseComment('');
      setStatusError(null);
    });
  };

  const changeEmployee = (next: string) => {
    const employee = next || null;
    if (sortedPeriods.length > 0) {
      if (!employee) {
        setLocalError('План без исполнителя запрещён');
        return;
      }
      if (employee === cycle.employeeId) return;
      void runAction({
        type: 'moveCycle',
        taskId: task.id,
        grabbedDay: sortedPeriods[0].start,
        targetDay: sortedPeriods[0].start,
        targetEmployeeId: employee,
      }).then((res) => setLocalError(res.ok ? null : res.error.message));
      return;
    }
    auto.set('cycle', cycle.id, 'employeeId', employee, { immediate: true });
  };

  const changeStart = (day: string) => {
    if (!isDateOnly(day)) return;
    if (!cycle.employeeId) {
      setLocalError('Сначала выберите исполнителя');
      return;
    }
    setLocalError(null);
    void runAction({ type: 'placeCycle', taskId: task.id, employeeId: cycle.employeeId, start: day }).then((res) => {
      setLocalError(res.ok ? null : res.error.message);
    });
  };

  const changeEstimate = (value: string) => {
    setEstimateText(value);
    const trimmed = value.trim();
    if (trimmed === '') {
      setLocalError(null);
      auto.set('cycle', cycle.id, 'estimateMin', null);
      return;
    }
    if (!/^\d+$/.test(trimmed)) {
      auto.discard('cycle', cycle.id, 'estimateMin');
      setLocalError('Оценка должна быть неотрицательным целым числом минут');
      return;
    }
    setLocalError(null);
    auto.set('cycle', cycle.id, 'estimateMin', Number(trimmed));
  };

  const changeDuration = (value: string) => {
    setDurationText(value);
    if (periodCount > 1) return;
    const trimmed = value.trim();
    if (periodCount === 0) {
      if (trimmed === '') {
        setLocalError(null);
        auto.set('cycle', cycle.id, 'requestedDays', null);
        return;
      }
      if (!/^\d+$/.test(trimmed) || Number(trimmed) <= 0) {
        auto.discard('cycle', cycle.id, 'requestedDays');
        setLocalError('Длительность должна быть положительным целым числом дней');
        return;
      }
      setLocalError(null);
      auto.set('cycle', cycle.id, 'requestedDays', Number(trimmed));
      return;
    }
    if (!firstPeriod) return;
    if (!/^\d+$/.test(trimmed) || Number(trimmed) <= 0) {
      setLocalError('Длительность должна быть положительным целым числом дней');
      return;
    }
    if (!cycle.employeeId) {
      setLocalError('Сначала выберите исполнителя');
      return;
    }
    try {
      const target = shiftWorkday(effectiveCalendar(ws), cycle.employeeId, firstPeriod.start, Number(trimmed) - 1);
      setLocalError(null);
      void runAction({ type: 'resizePeriod', taskId: task.id, periodId: firstPeriod.id, edge: 'end', day: target }).then((res) => {
        setLocalError(res.ok ? null : res.error.message);
      });
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : 'Не удалось изменить длительность');
    }
  };

  const confirmAddPeriod = () => {
    if (!isDateOnly(addPeriodDate)) {
      setAddPeriodError('Укажите дату разделения периода');
      return;
    }
    setAddPeriodError(null);
    void runAction({ type: 'splitPeriod', taskId: task.id, day: addPeriodDate }).then((res) => {
      if (!res.ok) {
        setAddPeriodError(res.error.message);
        return;
      }
      setAddPeriodOpen(false);
      setAddPeriodDate('');
    });
  };

  const unplan = () => {
    setLocalError(null);
    void runAction({ type: 'unplanTask', taskId: task.id }).then((res) => {
      setLocalError(res.ok ? null : res.error.message);
    });
  };

  return (
    <div className="atomic-fields" data-testid="atomic-fields">
      <div className="card-form-grid">
        <label className="card-field">
          {task.parentId ? 'Название подзадачи' : 'Название задачи'}
          <input
            data-testid="atomic-title"
            value={title}
            readOnly={readOnly}
            onChange={(e) => auto.set('task', task.id, 'title', e.target.value)}
            onBlur={() => void auto.flush(task.id)}
          />
        </label>
        <JiraKeyInput
          ws={ws}
          auto={auto}
          task={task}
          testId="atomic-key"
          label={task.parentId ? 'Ключ Jira подзадачи' : 'Ключ Jira'}
          readOnly={readOnly}
          onOpenJira={onOpenJira}
        />
        <label className="card-field">
          Тип работы
          <select
            data-testid="atomic-worktype"
            value={workTypeId}
            disabled={readOnly}
            onChange={(e) => auto.set('atomic', task.id, 'workTypeId', e.target.value || null, { immediate: true })}
          >
            <option value="">Не выбран</option>
            {workTypes.map((wt) => (
              <option key={wt.id} value={wt.id}>
                {wt.name}
              </option>
            ))}
          </select>
        </label>
        <label className="card-field">
          Статус
          <select
            data-testid="atomic-status"
            value={atomic.status}
            disabled={readOnly}
            onChange={(e) => selectStatus(e.target.value as AtomicStatus)}
          >
            {(Object.keys(ATOMIC_STATUS_LABELS) as AtomicStatus[]).map((status) => (
              <option key={status} value={status}>
                {ATOMIC_STATUS_LABELS[status]}
              </option>
            ))}
          </select>
        </label>
        {statusError ? (
          <p className="form-error card-field-wide" role="alert" data-testid="atomic-status-error">
            {statusError}
          </p>
        ) : null}
        {pausePrompt ? (
          <div className="atomic-pause card-field-wide" data-testid="atomic-pause">
            <label className="card-field">
              Причина паузы
              <textarea
                data-testid="pause-comment"
                value={pauseComment}
                rows={2}
                placeholder="Комментарий к паузе (необязательно)"
                onChange={(e) => setPauseComment(e.target.value)}
              />
            </label>
            {pauseError ? (
              <p className="form-error" role="alert" data-testid="pause-error">
                {pauseError}
              </p>
            ) : null}
            <div className="card-pause-actions">
              <button type="button" className="btn btn-primary" data-testid="pause-confirm" onClick={confirmPause}>
                Поставить на паузу
              </button>
              <button
                type="button"
                className="btn"
                data-testid="pause-cancel"
                onClick={() => {
                  setPausePrompt(false);
                  setPauseComment('');
                  setPauseError(null);
                }}
              >
                Отмена
              </button>
            </div>
          </div>
        ) : null}
        <label className="card-field">
          Исполнитель
          <select
            data-testid="atomic-employee"
            value={employeeId}
            disabled={readOnly || locked}
            onChange={(e) => changeEmployee(e.target.value)}
          >
            <option value="" disabled={sortedPeriods.length > 0}>
              Не назначен
            </option>
            {employees.map((emp: Employee) => (
              <option key={emp.id} value={emp.id}>
                {emp.fullName}
              </option>
            ))}
          </select>
        </label>
        <label className="card-field">
          Оценка
          <div className="input-with-suffix">
            <input
              type="text"
              inputMode="numeric"
              data-testid="atomic-estimate"
              value={estimateText}
              disabled={readOnly || locked}
              onFocus={() => setEstimateFocused(true)}
              onChange={(e) => changeEstimate(e.target.value)}
              onBlur={() => {
                setEstimateFocused(false);
                void auto.flush(cycle.id);
              }}
            />
            <span className="input-suffix">мин</span>
          </div>
        </label>
      </div>

      <section className="card-periods" data-testid="atomic-periods">
        {periodCount === 0 ? (
          <>
            <div className="period-row-grid period-empty-grid">
              <label className="card-field">
                Начало
                <input
                  type="date"
                  data-testid="atomic-start"
                  value=""
                  disabled={readOnly || locked}
                  onChange={(e) => changeStart(e.target.value)}
                  aria-label="Начало периода"
                />
              </label>
              <label className="card-field">
                Окончание
                <input type="date" data-testid="atomic-end" value="" disabled aria-label="Окончание периода" />
              </label>
              <label className="card-field">
                Длительность
                <div className="input-with-suffix">
                  <input
                    type="text"
                    inputMode="numeric"
                    data-testid="atomic-duration"
                    value={durationText}
                    disabled={readOnly || locked}
                    onFocus={() => setDurationFocused(true)}
                    onChange={(e) => changeDuration(e.target.value)}
                    onBlur={() => {
                      setDurationFocused(false);
                      void auto.flush(cycle.id);
                    }}
                    aria-label="Длительность в рабочих днях"
                  />
                  <span className="input-suffix">раб. дн.</span>
                </div>
              </label>
            </div>
            <p className="muted card-period-none" data-testid="atomic-plan-empty">
              Нет плана
            </p>
          </>
        ) : (
          <div className="period-rows">
            {sortedPeriods.map((period, index) => (
              <PeriodRow
                key={period.id}
                ws={ws}
                taskId={task.id}
                period={period}
                index={index}
                showTitle={periodCount > 1}
                employeeId={cycle.employeeId}
                readOnly={Boolean(readOnly)}
                locked={locked}
                runAction={runAction}
                onError={setLocalError}
              />
            ))}
          </div>
        )}

        <div className="card-periods-actions">
          <button
            type="button"
            className="link-like"
            data-testid="atomic-add-period"
            disabled={readOnly || locked || periodCount === 0}
            onClick={() => {
              setAddPeriodOpen((open) => !open);
              setAddPeriodError(null);
            }}
          >
            + Добавить период
          </button>
          {periodCount > 0 && !readOnly && !locked ? (
            <button type="button" className="link-like card-unplan" data-testid="atomic-unplan" onClick={unplan}>
              Снять с календаря
            </button>
          ) : null}
          <p className="card-first-plan" data-testid="atomic-first-plan">
            <span className="card-first-plan-label">Первый план</span>{' '}
            <span>{formatFirstPlan(atomic.firstPlan)}</span>
          </p>
        </div>
        {addPeriodOpen ? (
          <div className="add-period-form" data-testid="atomic-add-period-form">
            <input
              type="date"
              data-testid="atomic-add-period-date"
              value={addPeriodDate}
              onChange={(e) => setAddPeriodDate(e.target.value)}
              aria-label="Дата разделения периода"
            />
            <button type="button" className="btn btn-primary" data-testid="atomic-add-period-confirm" onClick={confirmAddPeriod}>
              Добавить
            </button>
            <button
              type="button"
              className="btn"
              data-testid="atomic-add-period-cancel"
              onClick={() => {
                setAddPeriodOpen(false);
                setAddPeriodDate('');
                setAddPeriodError(null);
              }}
            >
              Отмена
            </button>
            {addPeriodError ? (
              <p className="form-error" role="alert" data-testid="atomic-add-period-error">
                {addPeriodError}
              </p>
            ) : null}
          </div>
        ) : null}
      </section>

      {localError ? (
        <p className="form-error" role="alert" data-testid="atomic-error">
          {localError}
        </p>
      ) : null}

      <label className="card-field card-field-wide card-description-field">
        {task.parentId ? 'Описание подзадачи' : 'Описание задачи'}
        <textarea
          data-testid="atomic-description"
          value={description}
          readOnly={readOnly}
          rows={3}
          onChange={(e) => auto.set('task', task.id, 'description', e.target.value)}
          onBlur={() => void auto.flush(task.id)}
        />
      </label>
      {firstPeriod ? (
        <p className="sr-only" data-testid="atomic-period-range">
          {formatRu(firstPeriod.start)}–{formatRu(firstPeriod.end)}
        </p>
      ) : null}
    </div>
  );
}
