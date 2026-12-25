/** First stage of the daily: composite tasks of the lead analysts (T27). */
import { formatDisplayDate as formatRu } from '../../platform/displayDate';
import type { AgendaBlock } from '../../domain/agenda';

export interface AnalystStageProps {
  blocks: Array<AgendaBlock & { discussed: Set<string> }>;
  today: string;
  discussed: string[];
  onToggleDiscussed: (taskId: string) => void;
  onOpenTask: (taskId: string) => void;
  locked?: boolean;
}

const STATUS_LABEL: Record<string, string> = {
  open: 'Открыта',
  active: 'В работе',
  paused: 'На паузе',
  closed: 'Закрыта',
};

export function AnalystStage({
  blocks,
  today,
  discussed,
  onToggleDiscussed,
  onOpenTask,
  locked = false,
}: AnalystStageProps) {
  return (
    <div className="daily-blocks" data-testid="daily-analyst-stage">
      {blocks.length === 0 ? (
        <p className="muted" data-testid="daily-empty">
          Нет незакрытых составных задач.
        </p>
      ) : null}
      {blocks.map((block) => (
        <section key={block.leadId ?? 'no-lead'} className="daily-block" data-testid={`daily-block-${block.leadId ?? 'none'}`}>
          <h3 className="daily-block-title">{block.leadName}</h3>
          {block.parents.map((parent) => (
            <article key={parent.taskId} className="daily-parent" data-testid={`daily-parent-${parent.jiraKey ?? parent.taskId}`}>
              <header className="daily-parent-head">
                <button
                  type="button"
                  className="btn btn-ghost daily-title-button"
                  disabled={locked}
                  onClick={() => onOpenTask(parent.taskId)}
                >
                  {parent.jiraKey ? `${parent.jiraKey} ` : ''}
                  {parent.title}
                </button>
                <span className="daily-progress" data-testid={`daily-parent-progress-${parent.jiraKey ?? parent.taskId}`}>
                  {parent.closedCount} / {parent.totalCount} · {parent.percent}%
                </span>
                <span className={parent.overdue ? 'daily-deadline is-overdue' : 'daily-deadline'}>
                  Срок {parent.deadline ? formatRu(parent.deadline) : '—'}
                </span>
                <button
                  type="button"
                  className={`btn daily-discuss${block.discussed.has(parent.taskId) ? ' is-done' : ''}`}
                  aria-pressed={block.discussed.has(parent.taskId)}
                  data-testid={`daily-discuss-${parent.jiraKey ?? parent.taskId}`}
                  disabled={locked}
                  onClick={() => onToggleDiscussed(parent.taskId)}
                >
                  Обсудили
                </button>
              </header>
              <table className="calendar-table">
                <thead>
                  <tr>
                    <th>Работа</th>
                    <th>Исполнитель</th>
                    <th>Статус</th>
                    <th>Сроки</th>
                  </tr>
                </thead>
                <tbody>
                  {parent.children.map((child) => (
                    <tr key={child.taskId} data-testid={`daily-child-${child.jiraKey ?? child.taskId}`}>
                      <td>
                        <button type="button" className="btn btn-ghost daily-title-button" disabled={locked} onClick={() => onOpenTask(child.taskId)}>
                          {child.jiraKey ? `${child.jiraKey} ` : ''}
                          {child.title}
                        </button>
                      </td>
                      <td>{child.employeeName ?? '—'}</td>
                      <td>{STATUS_LABEL[child.status] ?? child.status}</td>
                      <td>
                        {child.start ? `${formatRu(child.start)} — ${formatRu(child.end ?? child.start)}` : 'Без плана'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </article>
          ))}
          {block.standalone.length > 0 ? (
            <section className="daily-standalone" data-testid={`daily-standalone-${block.leadId ?? 'none'}`}>
              <h4>Самостоятельные задачи</h4>
              <ul className="daily-list">
                {block.standalone.map((task) => (
                  <li key={task.taskId} data-testid={`daily-standalone-item-${task.jiraKey ?? task.taskId}`}>
                    <button type="button" className="btn btn-ghost daily-title-button" disabled={locked} onClick={() => onOpenTask(task.taskId)}>
                      {task.jiraKey ? `${task.jiraKey} ` : ''}
                      {task.title}
                    </button>
                    <span className="muted">{STATUS_LABEL[task.status] ?? task.status}</span>
                    <span className="muted">
                      {task.start ? `${formatRu(task.start)} — ${formatRu(task.end ?? task.start)}` : 'Без плана'}
                    </span>
                    <button
                      type="button"
                      className={`btn daily-discuss${discussed.includes(task.taskId) ? ' is-done' : ''}`}
                      aria-pressed={discussed.includes(task.taskId)}
                      data-testid={`daily-discuss-${task.jiraKey ?? task.taskId}`}
                      disabled={locked}
                      onClick={() => onToggleDiscussed(task.taskId)}
                    >
                      Обсудили
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <p className="muted daily-block-note">Дата встречи: {formatRu(today)}</p>
        </section>
      ))}
    </div>
  );
}
