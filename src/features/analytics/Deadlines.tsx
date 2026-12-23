/** Agreed deadlines, renegotiations, risk and the interruptions of the work (T31). */
import { formatDisplayDate as formatRu } from '../../platform/displayDate';
import type { AnalyticsView } from '../../application/analytics';

export interface DeadlinesProps {
  view: AnalyticsView;
}

/** Share of the closed parents completed in time; null without a base. */
function share(part: number, total: number): string {
  if (total === 0) return 'Нет данных';
  return `${Math.round((part / total) * 100)}% (${part} из ${total})`;
}

export function Deadlines({ view }: DeadlinesProps) {
  const deadlines = view.deadlines;
  const open = deadlines.details.filter((d) => !d.closed);

  return (
    <div className="an-deadlines" data-testid="analytics-deadlines">
      <h3>Согласованные сроки · Agreed deadline</h3>
      <div className="an-deadline-summary">
        <span className="an-deadline-current" data-testid="deadlines-current">
          В актуальный срок {share(deadlines.onTimeCurrent, deadlines.closedCount)}
        </span>
        <span className="muted" data-testid="deadlines-initial">
          В первоначальный {share(deadlines.onTimeInitial, deadlines.closedCount)}
        </span>
      </div>
      <table className="an-table" data-testid="deadlines-table">
        <thead>
          <tr>
            <th>Составная задача</th>
            <th>Первый срок</th>
            <th>Актуальный</th>
            <th>Закрыта</th>
            <th>Пересогласований</th>
          </tr>
        </thead>
        <tbody>
          {deadlines.details.map((detail) => (
            <tr key={detail.taskId} data-testid={`deadline-row-${detail.key ?? detail.taskId}`}>
              <td>
                {detail.key ? `${detail.key} ` : ''}
                {detail.title}
              </td>
              <td>{formatRu(detail.initialDeadline)}</td>
              <td>{formatRu(detail.deadline)}</td>
              <td>{detail.effectiveClose ? formatRu(detail.effectiveClose) : '—'}</td>
              <td>{detail.changes}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {deadlines.details.length === 0 ? <p className="muted">Нет данных.</p> : null}
      <div className="an-deadline-risk">
        <span data-testid="deadlines-overdue">Просрочено: {deadlines.overdue}</span>
        <span data-testid="deadlines-at-risk">В зоне риска: {deadlines.atRisk}</span>
        <span data-testid="deadlines-changes">
          Пересогласований: {deadlines.changes}
          {deadlines.meanShiftWorkdays === null ? '' : `, средний сдвиг ${deadlines.meanShiftWorkdays} раб. дн.`}
        </span>
      </div>
      {open.length > 0 ? (
        <ul className="an-deadline-open" data-testid="deadlines-open">
          {open.map((detail) => (
            <li key={detail.taskId} data-testid={`deadline-open-${detail.key ?? detail.taskId}`}>
              {detail.key ? `${detail.key} ` : ''}
              {detail.title} — срок {formatRu(detail.deadline)}
              {detail.overdue ? ' · просрочена' : detail.atRisk ? ' · в зоне риска' : ''}
            </li>
          ))}
        </ul>
      ) : null}

      <h3>Сроки и возвраты</h3>
      {view.report.returns.length === 0 ? (
        <p className="muted" data-testid="returns-empty">
          Пауз и возвратов нет.
        </p>
      ) : (
        <ul className="an-returns" data-testid="analytics-returns">
          {view.report.returns.map((item) => (
            <li key={`${item.taskId}-${item.at}-${item.kind}`} data-testid={`return-${item.key ?? item.taskId}`}>
              <span>{item.key ? `${item.key} ` : ''}</span>
              <span className="an-return-title">{item.title}</span>
              <span className="muted">{item.kind === 'paused' ? 'Пауза' : 'Возврат'}</span>
              <span className="muted">{formatRu(item.at)}</span>
              <span className="muted">{item.days === null ? 'не закончена' : `${item.days} дн.`}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
