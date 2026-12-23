/** Header block of a composite task card (T21): description, lead, deadlines and plan/actual dates. */
import { useState } from 'react';
import type { Composite, DateOnly, Task, Workspace } from '../../domain/model';
import { isDateOnly } from '../../domain/model';
import { formatDisplayDate as formatRu } from '../../platform/displayDate';
import type { Autosave } from '../../application/autosave';
import { effectiveClose } from '../../domain/deadlines';
import { JiraKeyInput, type RunAction } from './AtomicFields';

export interface CompositeHeaderProps {
  ws: Workspace;
  auto: Autosave;
  task: Task;
  composite: Composite;
  plannedEnd: DateOnly | null;
  readOnly?: boolean;
  runAction: RunAction;
  onOpenDeadline: () => void;
  onOpenJira: (key: string) => void;
}

export function CompositeHeader({
  ws,
  auto,
  task,
  composite,
  plannedEnd,
  readOnly,
  runAction,
  onOpenDeadline,
  onOpenJira,
}: CompositeHeaderProps) {
  const title = auto.resolve<string>('task', task.id, 'title', task.title);
  const description = auto.resolve<string | null>('task', task.id, 'description', task.description ?? '') ?? '';
  const leadAnalystId = auto.resolve<string | null>('composite', task.id, 'leadAnalystId', composite.leadAnalystId) ?? '';
  const actualClose = effectiveClose(composite);

  const [editingClosed, setEditingClosed] = useState(false);
  const [closedDraft, setClosedDraft] = useState<string>(actualClose ?? '');
  const [closedError, setClosedError] = useState<string | null>(null);

  const employees = ws.employees.filter((e) => !e.archivedAt || e.id === leadAnalystId);

  const saveClosedOn = () => {
    if (!isDateOnly(closedDraft)) {
      setClosedError('Некорректная дата закрытия');
      return;
    }
    setClosedError(null);
    void runAction({ type: 'correctClosedOn', taskId: task.id, day: closedDraft }).then((res) => {
      if (!res.ok) {
        setClosedError(res.error.message);
        return;
      }
      setEditingClosed(false);
    });
  };

  const resetClosedOn = () => {
    setClosedError(null);
    void runAction({ type: 'correctClosedOn', taskId: task.id, day: null }).then((res) => {
      if (!res.ok) {
        setClosedError(res.error.message);
        return;
      }
      setEditingClosed(false);
    });
  };

  return (
    <header className="task-card-header" data-testid="composite-header">
      <div className="task-card-kind-line">
        <JiraKeyInput
          ws={ws}
          auto={auto}
          task={task}
          testId="composite-key"
          readOnly={readOnly}
          onOpenJira={onOpenJira}
        />
        <span className="task-card-kind" data-testid="header-kind">
          Составная задача
        </span>
      </div>
      <input
        className="task-card-title-input"
        data-testid="composite-title"
        aria-label="Название задачи"
        value={title}
        readOnly={readOnly}
        onChange={(e) => auto.set('task', task.id, 'title', e.target.value)}
        onBlur={() => void auto.flush(task.id)}
      />
      <textarea
        className="task-card-description-input"
        data-testid="header-description"
        aria-label="Описание родителя"
        rows={2}
        value={description}
        readOnly={readOnly}
        onChange={(e) => auto.set('task', task.id, 'description', e.target.value)}
        onBlur={() => void auto.flush(task.id)}
      />

      <div className="header-lead-row">
        <label className="header-lead-field">
          Ведущий аналитик
          <select
            data-testid="header-lead"
            value={leadAnalystId}
            disabled={readOnly}
            onChange={(e) => auto.set('composite', task.id, 'leadAnalystId', e.target.value || null, { immediate: true })}
          >
            <option value="">Без ведущего</option>
            {employees.map((emp) => (
              <option key={emp.id} value={emp.id}>
                {emp.fullName}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="task-deadline-block" data-testid="header-deadlines">
        <div className="task-deadline-cell">
          <span className="task-deadline-label">Первоначальный срок</span>
          <span className="task-deadline-value" data-testid="header-initial-deadline">
            {formatRu(composite.initialDeadline)}
          </span>
        </div>
        <div className="task-deadline-cell">
          <span className="task-deadline-label">
            Agreed deadline <span className="required-mark">*</span>
          </span>
          <span className="task-deadline-value">
            <span data-testid="header-deadline">{formatRu(composite.deadline)}</span>
            {!readOnly ? (
              <button
                type="button"
                className="deadline-pencil"
                data-testid="header-deadline-edit"
                aria-label="Изменить Agreed deadline"
                title="Изменить Agreed deadline"
                onClick={onOpenDeadline}
              >
                ✎
              </button>
            ) : null}
          </span>
        </div>
        <div className="task-deadline-cell">
          <span className="task-deadline-label">Завершение по плану</span>
          <span className="task-deadline-value" data-testid="header-planned-end">
            {plannedEnd ? formatRu(plannedEnd) : 'Нет плана'}
          </span>
        </div>
        <div className="task-deadline-cell">
          <span className="task-deadline-label">Фактически закрыта</span>
          <span className="task-deadline-value">
            <span data-testid="header-actual-closed">{actualClose ? formatRu(actualClose) : '—'}</span>
            {composite.closedOn && !readOnly ? (
              <button
                type="button"
                className="deadline-pencil"
                data-testid="header-closed-on-edit"
                aria-label="Скорректировать фактическую дату закрытия"
                title="Скорректировать фактическую дату закрытия"
                onClick={() => {
                  setClosedDraft(actualClose ?? '');
                  setClosedError(null);
                  setEditingClosed(true);
                }}
              >
                ✎
              </button>
            ) : null}
          </span>
        </div>
      </div>

      {editingClosed && composite.closedOn && !readOnly ? (
        <div className="closed-on-form" data-testid="header-closed-on-form">
          <input
            type="date"
            data-testid="header-closed-on-input"
            value={closedDraft}
            onChange={(e) => setClosedDraft(e.target.value)}
            aria-label="Фактическая дата закрытия"
          />
          <button type="button" className="btn btn-primary" data-testid="header-closed-on-save" onClick={saveClosedOn}>
            Применить
          </button>
          {composite.correctedClosedOn ? (
            <button type="button" className="btn" data-testid="header-closed-on-reset" onClick={resetClosedOn}>
              Вернуть исходную
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="header-closed-on-cancel"
            onClick={() => {
              setEditingClosed(false);
              setClosedError(null);
            }}
          >
            Отмена
          </button>
          {closedError ? (
            <p className="form-error" role="alert" data-testid="header-closed-on-error">
              {closedError}
            </p>
          ) : null}
        </div>
      ) : null}
    </header>
  );
}
