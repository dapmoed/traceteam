/** Nearest free windows and the comparison of the periods (T31). */
import type { Workspace } from '../../domain/model';
import { formatDisplayDate as formatRu } from '../../platform/displayDate';
import { hours } from '../../application/analytics';
import type { AnalyticsView } from '../../application/analytics';

export interface ForecastProps {
  ws: Workspace;
  view: AnalyticsView;
}

export function Forecast({ ws, view }: ForecastProps) {
  const nameOf = (employeeId: string) =>
    ws.employees.find((e) => e.id === employeeId)?.fullName ?? employeeId;
  const windows = new Map<string, typeof view.report.availability>();
  for (const item of view.report.availability) {
    const list = windows.get(item.employeeId) ?? [];
    list.push(item);
    windows.set(item.employeeId, list);
  }
  const rows = [...windows.entries()]
    .map(([employeeId, items]) => ({
      employeeId,
      items: [...items].sort((a, b) => (a.day < b.day ? -1 : 1)),
      freeMin: items.reduce((sum, i) => sum + i.freeMin, 0),
    }))
    .sort((a, b) => b.freeMin - a.freeMin);
  const comparison = view.comparison;

  return (
    <div className="an-forecast" data-testid="analytics-forecast">
      <h3>Ближайшие свободные интервалы</h3>
      {rows.length === 0 ? (
        <p className="muted" data-testid="forecast-empty">
          Свободных рабочих окон нет.
        </p>
      ) : (
        <ul className="an-forecast-list" data-testid="forecast-list">
          {rows.map((row) => (
            <li
              key={row.employeeId}
              className="an-forecast-row"
              data-testid={`forecast-row-${row.employeeId}`}
              data-employee={nameOf(row.employeeId)}
            >
              <span className="an-forecast-name">{nameOf(row.employeeId)}</span>
              <span className="an-forecast-days">
                {row.items.map((item) => (
                  <span
                    key={item.day}
                    className="an-forecast-day"
                    data-day={item.day}
                    data-testid={`forecast-day-${item.day}-${row.employeeId}`}
                  >
                    {formatRu(item.day)} · {hours(item.freeMin)} ч
                  </span>
                ))}
              </span>
            </li>
          ))}
        </ul>
      )}
      {comparison ? (
        <div className="an-comparison" data-testid="analytics-comparison">
          <h3>
            Сравнение с {formatRu(comparison.baseFrom)} — {formatRu(comparison.baseTo)}
          </h3>
          <ul className="an-comparison-list">
            <li data-testid="comparison-upper">
              Верхний уровень: {signed(comparison.upperMinutesDelta)} ч
              {comparison.upperMinutesPercent === null ? ' · нет базы' : ` · ${signed(comparison.upperMinutesPercent)} %`}
            </li>
            <li data-testid="comparison-atomic">
              Атомарные задачи: {signed(comparison.atomicMinutesDelta)} ч
              {comparison.atomicMinutesPercent === null ? ' · нет базы' : ` · ${signed(comparison.atomicMinutesPercent)} %`}
            </li>
            <li data-testid="comparison-tasks">
              Задач: {signed(comparison.upperTasksDelta)} верхнего уровня, {signed(comparison.atomicTasksDelta)} атомарных
            </li>
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/** Signed number with the sign of the change. */
function signed(value: number): string {
  if (value > 0) return `+${value}`;
  return String(value);
}
