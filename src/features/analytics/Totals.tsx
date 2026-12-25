/** Totals of both levels of the selection and the structure of the work (T31). */
import type { Workspace } from '../../domain/model';
import { hours } from '../../application/analytics';
import type { AnalyticsView } from '../../application/analytics';
import type { ReportLevelStatus, ReportTotals } from '../../domain/statistics';

export interface TotalsProps {
  ws: Workspace;
  view: AnalyticsView;
  /** The actual period label of the report, not a hard-coded week. */
  periodText: string;
}

interface LevelRow {
  id: 'upper' | 'atomic';
  title: string;
  totals: ReportTotals;
  statuses: ReportLevelStatus;
}

/** Ring of the structure of the hours by the work types. */
function Donut({ segments, total }: { segments: Array<{ id: string; name: string; minutes: number; color: string }>; total: number }) {
  const radius = 42;
  const circumference = 2 * Math.PI * radius;
  const arcs = segments.map((segment, index) => {
    const share = total > 0 ? segment.minutes / total : 0;
    const dash = share * circumference;
    const offset = segments
      .slice(0, index)
      .reduce((sum, prev) => sum + (total > 0 ? (prev.minutes / total) * circumference : 0), 0);
    return { id: segment.id, color: segment.color, dash, offset };
  });
  return (
    <svg className="an-donut" viewBox="0 0 120 120" role="img" aria-label="Структура плановых часов">
      <circle cx="60" cy="60" r={radius} className="an-donut-track" />
      {arcs.map((arc) => (
        <circle
          key={arc.id}
          cx="60"
          cy="60"
          r={radius}
          className="an-donut-seg"
          stroke={arc.color}
          strokeDasharray={`${arc.dash} ${circumference - arc.dash}`}
          strokeDashoffset={-arc.offset}
          transform="rotate(-90 60 60)"
        />
      ))}
      <text x="60" y="64" className="an-donut-total" textAnchor="middle">
        {hours(total)} ч
      </text>
    </svg>
  );
}

export function Totals({ view, periodText }: TotalsProps) {
  const rows: LevelRow[] = [
    { id: 'upper', title: 'Верхний уровень', totals: view.report.upper, statuses: view.report.levels.upper },
    { id: 'atomic', title: 'Атомарные задачи', totals: view.report.atomic, statuses: view.report.levels.atomic },
  ];

  return (
    <div className="an-totals" data-testid="analytics-totals">
      <p className="muted an-block-period" data-testid="totals-period">
        Период: {periodText}
      </p>
      <table className="an-table" data-testid="totals-table">
        <thead>
          <tr>
            <th>Уровень учёта</th>
            <th>Всего</th>
            <th>Открыто</th>
            <th>В работе</th>
            <th>На паузе</th>
            <th>Закрыто</th>
            <th>Создано за период</th>
            <th>Закрыто за период</th>
            <th>Плановые часы</th>
            <th>Дней задач</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} data-testid={`totals-row-${row.id}`}>
              <th scope="row">{row.title}</th>
              <td data-testid={`totals-${row.id}-total`}>{row.totals.tasks}</td>
              <td data-testid={`totals-${row.id}-open`}>{row.statuses.open}</td>
              <td data-testid={`totals-${row.id}-active`}>{row.statuses.active}</td>
              <td data-testid={`totals-${row.id}-paused`}>{row.statuses.paused}</td>
              <td data-testid={`totals-${row.id}-closed`}>{row.statuses.closed}</td>
              <td data-testid={`totals-${row.id}-created`}>{row.statuses.created}</td>
              <td data-testid={`totals-${row.id}-closed-period`}>{row.statuses.closedInPeriod}</td>
              <td data-testid={`totals-${row.id}-hours`}>{hours(row.totals.minutes)} ч</td>
              <td data-testid={`totals-${row.id}-days`}>{row.totals.workDays}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {view.report.withoutPlan.upper + view.report.withoutPlan.atomic > 0 ? (
        <p className="muted" data-testid="totals-without-plan">
          Без плана: {view.report.withoutPlan.upper} верхнего уровня, {view.report.withoutPlan.atomic} атомарных
        </p>
      ) : null}
    </div>
  );
}

/** Structure of the planned hours by the work types. */
export function WorkTypes({ ws, view }: { ws: Workspace; view: AnalyticsView }) {
  const segments = view.report.workTypes.map((type) => ({
    id: type.workTypeId,
    name: type.name,
    minutes: type.minutes,
    color: ws.workTypes.find((w) => w.id === type.workTypeId)?.color ?? '#98A6B6',
  }));
  const totalMinutes = segments.reduce((sum, segment) => sum + segment.minutes, 0);

  return (
    <div className="an-worktypes" data-testid="analytics-worktypes">
      <h3>Плановые часы по типам работ</h3>
      {totalMinutes > 0 ? (
        <Donut segments={segments} total={totalMinutes} />
      ) : (
        <p className="muted">Нет данных.</p>
      )}
      <ul className="an-worktypes-list">
        {segments.map((segment) => (
          <li key={segment.id} data-testid={`worktype-${segment.name}`}>
            <span className="an-dot" style={{ background: segment.color }} aria-hidden="true" />
            <span className="an-worktype-name">{segment.name}</span>
            <span className="an-worktype-hours" data-testid={`worktype-hours-${segment.name}`}>
              {hours(segment.minutes)} ч
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
