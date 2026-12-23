/** Graph of the transitions of the period with its numbers (T31). */
import { formatDisplayDate as formatRu } from '../../platform/displayDate';
import type { AnalyticsView } from '../../application/analytics';
import type { ReportTimelinePoint } from '../../domain/statistics';

export interface TimelineProps {
  view: AnalyticsView;
}

const WIDTH = 520;
const HEIGHT = 200;
const PADDING = 28;

function scale(points: ReportTimelinePoint[], value: (p: ReportTimelinePoint) => number): number[] {
  const max = Math.max(1, ...points.map(value));
  return points.map((p) => {
    const ratio = value(p) / max;
    return HEIGHT - PADDING - ratio * (HEIGHT - PADDING * 2);
  });
}

export function Timeline({ view }: TimelineProps) {
  const points = view.report.timelines.atomic;
  const created = scale(points, (p) => p.created);
  const closed = scale(points, (p) => p.closed);
  const step = points.length > 1 ? (WIDTH - PADDING * 2) / (points.length - 1) : 0;
  const x = (index: number) => PADDING + step * index;
  const createdPath = created.map((y, i) => `${i === 0 ? 'M' : 'L'} ${x(i)} ${y}`).join(' ');
  const closedPath = closed.map((y, i) => `${i === 0 ? 'M' : 'L'} ${x(i)} ${y}`).join(' ');
  const totalCreated = points.reduce((sum, p) => sum + p.created, 0);
  const totalClosed = points.reduce((sum, p) => sum + p.closed, 0);

  return (
    <div className="an-timeline" data-testid="analytics-timeline">
      <h3>Атомарные задачи с начала недели</h3>
      <div className="an-legend">
        <span className="an-legend-item">
          <span className="an-dot" style={{ background: 'var(--accent)' }} aria-hidden="true" /> Создано
        </span>
        <span className="an-legend-item">
          <span className="an-dot" style={{ background: '#f59799' }} aria-hidden="true" /> Закрыто
        </span>
        <span className="muted" data-testid="timeline-summary">
          Создано {totalCreated}, закрыто {totalClosed}
        </span>
      </div>
      {points.length > 1 ? (
        <svg className="an-chart" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label="Созданные и закрытые задачи по дням">
          <line x1={PADDING} y1={HEIGHT - PADDING} x2={WIDTH - PADDING} y2={HEIGHT - PADDING} className="an-axis" />
          <path d={createdPath} className="an-line an-line-created" fill="none" />
          <path d={closedPath} className="an-line an-line-closed" fill="none" />
          {points.map((point, index) => (
            <g key={point.day}>
              <circle cx={x(index)} cy={created[index]} r="3" className="an-dot-created" />
              <circle cx={x(index)} cy={closed[index]} r="3" className="an-dot-closed" />
              <text x={x(index)} y={HEIGHT - 10} className="an-axis-label" textAnchor="middle">
                {formatRu(point.day, true)}
              </text>
            </g>
          ))}
        </svg>
      ) : (
        <p className="muted">Нет данных.</p>
      )}
      <table className="an-table an-table-numbers" data-testid="timeline-numbers">
        <thead>
          <tr>
            <th>День</th>
            <th>Создано</th>
            <th>Закрыто</th>
            <th>Возвращено</th>
          </tr>
        </thead>
        <tbody>
          {points.map((point) => (
            <tr key={point.day} data-testid={`timeline-day-${point.day}`}>
              <td>{formatRu(point.day)}</td>
              <td>{point.created}</td>
              <td>{point.closed}</td>
              <td>{point.reopened}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
