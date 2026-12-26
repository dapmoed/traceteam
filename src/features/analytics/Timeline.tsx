/** Graph of the transitions of the period with its numbers (T31). */
import { useMemo, useState } from 'react';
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
/**
 * The markers of the graph are thinned by the visible width of the chart: a
 * year would create two thousand points and slow the screen down. The exact
 * numbers stay in the table under the graph and in the export (F19).
 */
const MIN_MARKER_GAP = 6;
const MAX_MARKERS = Math.max(2, Math.floor((WIDTH - LEFT - RIGHT) / MIN_MARKER_GAP) + 1);

/**
 * The maximum of both series by one pass: the values of a long period are not
 * unpacked into the arguments of Math.max (F19).
 */
export function chartMaxValue(points: ReportTimelinePoint[]): number {
  let max = 1;
  for (const point of points) {
    if (point.created > max) max = point.created;
    if (point.closed > max) max = point.closed;
  }
  return max;
}

/**
 * The indexes of the markers of the graph: the ends, the extremes of both
 * series and the even spacing by the visible width of the chart. The exact
 * numbers of every day stay in the table and in the export (F19).
 */
export function markerIndexes(points: ReportTimelinePoint[], limit: number): number[] {
  const total = points.length;
  if (total === 0) return [];
  if (total <= limit) return points.map((_, index) => index);
  const step = (total - 1) / (limit - 1);
  const indexes = new Set<number>();
  for (let index = 0; index < limit; index += 1) indexes.add(Math.round(index * step));
  indexes.add(total - 1);
  let maxCreated = 0;
  let maxClosed = 0;
  for (let index = 0; index < total; index += 1) {
    if (points[index].created > points[maxCreated].created) maxCreated = index;
    if (points[index].closed > points[maxClosed].closed) maxClosed = index;
  }
  indexes.add(maxCreated);
  indexes.add(maxClosed);
  return [...indexes].sort((a, b) => a - b);
}

export function Timeline({ view, periodText }: TimelineProps) {
  const [showNumbers, setShowNumbers] = useState(false);
  const points = view.report.timelines.atomic;
  // A month or a shorter period keeps the exact numbers on screen at once; a
  // longer period shows them on demand, so a year does not create 365 rows of
  // the table before the user asks for them.
  const collapsibleNumbers = points.length > 31;
  // Both series share one zero-based scale, so equal values have equal heights.
  const maxValue = chartMaxValue(points);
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
  // The markers of the graph: the ends, the extremes of both series and the
  // even spacing by the visible width of the chart (F19).
  const markers = useMemo(() => markerIndexes(points, MAX_MARKERS), [points]);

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
          {markers.map((index) => {
            const point = points[index];
            return (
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
              </g>
            );
          })}
          {[...labelIndexes].map((index) => (
            <text
              key={points[index].day}
              x={xOf(index)}
              y={HEIGHT - 9}
              className="an-axis-label an-x-label"
              data-testid="timeline-x-label"
              textAnchor="middle"
            >
              {formatRu(points[index].day, true)}
            </text>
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
        <DayNumbers key={`${points[0]?.day}-${points.length}`} points={points} />
      ) : null}
    </div>
  );
}

// Keep a whole year readable while bounding the DOM for multi-year reports.
function DayNumbers({ points }: { points: ReportTimelinePoint[] }) {
  const [start, setStart] = useState(0);
  const pageSize = 365;
  const end = Math.min(points.length, start + pageSize);
  return (
    <>
      {points.length > pageSize && (
        <div className="an-numbers-toggle">
          <button type="button" className="btn" disabled={!start}
            onClick={() => setStart(start - pageSize)}>Предыдущие дни</button>
          <span aria-live="polite">{start + 1}–{end} из {points.length}</span>
          <button type="button" className="btn" disabled={end === points.length}
            onClick={() => setStart(end)}>Следующие дни</button>
        </div>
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
          {points.slice(start, end).map((point) => (
            <tr key={point.day} data-testid={`timeline-day-${point.day}`}>
              <td>{formatRu(point.day)}</td>
              <td>{point.created}</td>
              <td>{point.closed}</td>
              <td>{point.reopened}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
