/** Graph of the transitions of the period with its numbers (T31). */
import { useState } from 'react';
import { formatDisplayDate as formatRu } from '../../platform/displayDate';
import type { AnalyticsView } from '../../application/analytics';
import type { ReportTimelinePoint } from '../../domain/statistics';

export interface TimelineProps {
  view: AnalyticsView;
  /** The actual period label of the report, not a hard-coded week. */
  periodText: string;
}

const WIDTH = 520;
const HEIGHT = 200;
const LEFT = 38;
const RIGHT = 16;
const TOP = 14;
const BOTTOM = 28;
const MAX_LABELS = 8;

export function Timeline({ view, periodText }: TimelineProps) {
  const [showNumbers, setShowNumbers] = useState(false);
  const points = view.report.timelines.atomic;
  // A month or a shorter period keeps the exact numbers on screen at once; a
  // longer period shows them on demand, so a year does not create 365 rows of
  // the table before the user asks for them.
  const collapsibleNumbers = points.length > 31;
  // Both series share one zero-based scale, so equal values have equal heights.
  const maxValue = Math.max(1, ...points.flatMap((point) => [point.created, point.closed]));
  const chartBottom = HEIGHT - BOTTOM;
  const chartTop = TOP;
  const yOf = (value: number) => chartBottom - (value / maxValue) * (chartBottom - chartTop);
  const xOf = (index: number) =>
    points.length > 1
      ? LEFT + ((WIDTH - LEFT - RIGHT) * index) / (points.length - 1)
      : (LEFT + WIDTH - RIGHT) / 2;
  const pathOf = (value: (point: ReportTimelinePoint) => number) =>
    points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${xOf(index)} ${yOf(value(point))}`).join(' ');
  const createdPath = pathOf((point) => point.created);
  const closedPath = pathOf((point) => point.closed);
  const totalCreated = points.reduce((sum, point) => sum + point.created, 0);
  const totalClosed = points.reduce((sum, point) => sum + point.closed, 0);

  // Thin the labels by the width of the axis: at most eight readable marks.
  const labelStep = Math.max(1, Math.ceil(points.length / MAX_LABELS));
  const labelIndexes = new Set<number>();
  if (points.length > 0) {
    labelIndexes.add(0);
    for (let index = labelStep; index <= points.length - 1 - labelStep; index += labelStep) {
      labelIndexes.add(index);
    }
    if (points.length > 1) labelIndexes.add(points.length - 1);
  }
  const ticks = [...new Set([0, Math.ceil(maxValue / 2), maxValue])].sort((a, b) => a - b);

  return (
    <div className="an-timeline" data-testid="analytics-timeline">
      <h3 data-testid="timeline-title">Атомарные задачи: {periodText}</h3>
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
      {points.length > 0 ? (
        <svg
          className="an-chart"
          data-testid="timeline-chart"
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          role="img"
          aria-label={`Созданные и закрытые задачи: ${periodText}`}
        >
          {ticks.map((tick) => (
            <g key={tick}>
              <line
                x1={LEFT}
                y1={yOf(tick)}
                x2={WIDTH - RIGHT}
                y2={yOf(tick)}
                className={tick === 0 ? 'an-axis' : 'an-grid-line'}
              />
              <text
                x={LEFT - 6}
                y={yOf(tick) + 3}
                className="an-axis-label an-tick-label"
                data-testid="timeline-tick"
                textAnchor="end"
              >
                {tick}
              </text>
            </g>
          ))}
          {points.length > 1 ? (
            <>
              <path d={createdPath} className="an-line an-line-created" fill="none" />
              <path d={closedPath} className="an-line an-line-closed" fill="none" />
            </>
          ) : null}
          {points.map((point, index) => (
            <g key={point.day}>
              <circle
                cx={xOf(index)}
                cy={yOf(point.created)}
                r="3"
                className="an-dot-created"
                data-day={point.day}
                data-series="created"
                data-value={point.created}
              />
              <circle
                cx={xOf(index)}
                cy={yOf(point.closed)}
                r="3"
                className="an-dot-closed"
                data-day={point.day}
                data-series="closed"
                data-value={point.closed}
              />
              {labelIndexes.has(index) ? (
                <text
                  x={xOf(index)}
                  y={HEIGHT - 9}
                  className="an-axis-label an-x-label"
                  data-testid="timeline-x-label"
                  textAnchor="middle"
                >
                  {formatRu(point.day, true)}
                </text>
              ) : null}
            </g>
          ))}
        </svg>
      ) : (
        <p className="muted">Нет данных.</p>
      )}
      {collapsibleNumbers ? (
        <div className="an-numbers-toggle">
          <button
            type="button"
            className="btn"
            aria-expanded={showNumbers}
            data-testid="timeline-numbers-toggle"
            onClick={() => setShowNumbers((value) => !value)}
          >
            {showNumbers ? 'Скрыть числа по дням' : `Показать числа по дням (${points.length})`}
          </button>
        </div>
      ) : null}
      {!collapsibleNumbers || showNumbers ? (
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
      ) : null}
    </div>
  );
}
