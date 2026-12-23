/** Details panel of the registry: facts of the selected work and its sibling subtasks (T22). */
import { formatDisplayDate as formatRu } from '../../platform/displayDate';
import type { Workspace } from '../../domain/model';
import { subtasksForDetails, type TaskFacts } from '../../domain/taskQuery';
import { STATUS_LABEL } from './TreeGrid';

export interface DetailsProps {
  ws: Workspace;
  facts: TaskFacts | null;
  onOpenTask: (taskId: string) => void;
  onGoToPlanner?: (taskId: string) => void;
}

function hours(minutes: number | null): string {
  if (minutes === null) return '—';
  const h = minutes / 60;
  return `${Number.isInteger(h) ? h : h.toFixed(1)} ч`;
}

export function Details({ ws, facts, onOpenTask, onGoToPlanner }: DetailsProps) {
  if (!facts) {
    return (
      <aside className="register-details" data-testid="register-details">
        <p className="muted">Выберите строку, чтобы увидеть подробности.</p>
      </aside>
    );
  }
  const group = subtasksForDetails(ws, facts.taskId);
  const planned = facts.periods.length > 0;
  const firstPlan = facts.firstPlan && facts.firstPlan.length > 0 ? facts.firstPlan[0] : null;
  const duration = facts.workDays ?? null;
  const breadcrumb = facts.parentTask
    ? `${facts.parentTask.jiraKey ?? facts.parentTask.title} / ${facts.parentTask.title}`
    : (facts.jiraKey ?? facts.title);
  return (
    <aside className="register-details" data-testid="register-details">
      <div className="register-details-breadcrumb">
        <span className="register-details-parent">{breadcrumb}</span>
        <span className="register-details-kind">
          {facts.kind === 'composite' ? 'Составная задача' : 'Работа'}
        </span>
      </div>
      <div className="register-details-head">
        <h3 className="register-details-title" data-testid="register-details-title">
          {facts.title}
        </h3>
        <span className="register-status" data-status={facts.status} data-testid="register-details-status">
          {STATUS_LABEL[facts.status] ?? facts.status}
        </span>
      </div>
      {facts.jiraKey ? (
        <p className="register-details-key">
          <button
            type="button"
            className="btn btn-ghost register-details-key-button"
            data-testid="register-details-key"
            onClick={() => onOpenTask(facts.taskId)}
          >
            {facts.jiraKey} ↗
          </button>
        </p>
      ) : null}
      {facts.description ? (
        <p className="register-details-text" data-testid="register-details-description">
          {facts.description}
        </p>
      ) : (
        <p className="muted">Описание не задано.</p>
      )}
      <dl className="register-details-list">
        <div>
          <dt>Исполнитель</dt>
          <dd data-testid="register-details-owner">{facts.employeeName ?? '—'}</dd>
        </div>
        <div>
          <dt>Тип работы</dt>
          <dd data-testid="register-details-type">{facts.workTypeName ?? '—'}</dd>
        </div>
        <div>
          <dt>Оценка</dt>
          <dd data-testid="register-details-estimate">{hours(facts.estimateMin)}</dd>
        </div>
        <div>
          <dt>План</dt>
          <dd data-testid="register-details-plan">
            {planned ? `${formatRu(facts.periods[0].start)} — ${formatRu(facts.periods[facts.periods.length - 1].end)}` : '—'}
          </dd>
        </div>
        <div>
          <dt>Длительность</dt>
          <dd data-testid="register-details-duration">
            {duration === null ? '—' : `${duration} рабочих дней`}
          </dd>
        </div>
        <div>
          <dt>Первоначальный план</dt>
          <dd data-testid="register-details-first-plan">
            {firstPlan ? `${formatRu(firstPlan.start)} — ${formatRu(firstPlan.end)}` : '—'}
          </dd>
        </div>
        <div>
          <dt>Текущий срок</dt>
          <dd data-testid="register-details-deadline">{facts.deadline ? formatRu(facts.deadline) : '—'}</dd>
        </div>
        <div>
          <dt>Первоначальный срок</dt>
          <dd data-testid="register-details-initial-deadline">
            {facts.initialDeadline ? formatRu(facts.initialDeadline) : '—'}
          </dd>
        </div>
        <div>
          <dt>Прогресс</dt>
          <dd data-testid="register-details-progress">
            {facts.totalCount > 0 ? `${facts.percent}%` : '—'}
          </dd>
        </div>
      </dl>
      {group && group.rows.length > 0 ? (
        <section className="register-details-group">
          <h4>
            Подзадачи {group.parentLabel}
            <span className="register-details-group-count">
              Закрыто {group.summary.closed} из {group.summary.total}
            </span>
          </h4>
          <ul className="register-details-list-rows">
            {group.rows.map((row) => (
              <li key={row.taskId} className={row.taskId === facts.taskId ? 'is-current' : ''}>
                <button
                  type="button"
                  className="btn btn-ghost"
                  data-testid={`register-details-subtask-${row.jiraKey ?? row.taskId}`}
                  onClick={() => onOpenTask(row.taskId)}
                >
                  <span className="register-details-dot" data-status={row.status} aria-hidden="true" />
                  {row.jiraKey ? `${row.jiraKey} · ` : ''}
                  {row.title}
                </button>
                <span className="register-details-row-status">{row.employeeName ?? '—'}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <div className="register-details-actions">
        {onGoToPlanner ? (
          <button
            type="button"
            className="btn"
            data-testid="register-go-planner"
            onClick={() => onGoToPlanner(facts.taskId)}
          >
            {planned ? 'В планировщик' : 'В раздел «Без плана»'}
          </button>
        ) : null}
        <button
          type="button"
          className="btn btn-primary"
          data-testid="register-open-card"
          onClick={() => onOpenTask(facts.taskId)}
        >
          Открыть карточку
        </button>
      </div>
    </aside>
  );
}
