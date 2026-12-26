/** Nearest free windows and the comparison of the periods (T31). */
import { useMemo, useState } from 'react';
import type { Workspace } from '../../domain/model';
import type { ReportAvailability } from '../../domain/statistics';
import { formatDisplayDate as formatRu } from '../../platform/displayDate';
import { formatSignedHours, formatSignedPercent, hours } from '../../application/analytics';
import type { AnalyticsView } from '../../application/analytics';

export interface ForecastProps {
  ws: Workspace;
  view: AnalyticsView;
}

interface ForecastGroup {
  /** First day of the interval, the stable key of the group. */
  day: string;
  items: ReportAvailability[];
  freeMin: number;
  selectionFreeMin: number;
}

function isNextDay(previous: string, next: string): boolean {
  const a = Date.parse(`${previous}T00:00:00Z`);
  const b = Date.parse(`${next}T00:00:00Z`);
  return !Number.isNaN(a) && !Number.isNaN(b) && b - a === 86_400_000;
}

/**
 * Consecutive free days of an employee become one interval. A weekend, an
 * absence or a fully occupied day breaks the interval, so a collapsed group
 * never stands for a non-working day and its first day is always a free one.
 */
function groupWindows(items: ReportAvailability[]): ForecastGroup[] {
  const sorted = [...items].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  const groups: ForecastGroup[] = [];
  for (const item of sorted) {
    const last = groups[groups.length - 1];
    if (last) {
      const previous = last.items[last.items.length - 1];
      if (isNextDay(previous.day, item.day)) {
        last.items.push(item);
        last.freeMin += item.freeMin;
        last.selectionFreeMin += item.selectionFreeMin;
        continue;
      }
    }
    groups.push({
      day: item.day,
      items: [item],
      freeMin: item.freeMin,
      selectionFreeMin: item.selectionFreeMin,
    });
  }
  return groups;
}

export function Forecast({ ws, view }: ForecastProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const nameOf = (employeeId: string) =>
    ws.employees.find((e) => e.id === employeeId)?.fullName ?? employeeId;
  const [limits, setLimits] = useState<Record<string, number>>({});
  const rows = useMemo(() => {
    const windows = new Map<string, ReportAvailability[]>();
    for (const item of view.report.availability) {
      const list = windows.get(item.employeeId) ?? [];
      list.push(item);
      windows.set(item.employeeId, list);
    }
    return [...windows.entries()]
      .map(([employeeId, items]) => {
        const groups = groupWindows(items);
        return {
          employeeId,
          groups,
          freeMin: groups.reduce((sum, group) => sum + group.freeMin, 0),
        };
      })
      .sort((a, b) => b.freeMin - a.freeMin);
  }, [view.report.availability]);
  const comparison = view.comparison;

  const toggle = (key: string) => {
    setExpanded((previous) => ({ ...previous, [key]: !previous[key] }));
  };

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
                {row.groups.slice(0, limits[row.employeeId] ?? 8).map((group) => {
                  const key = `${row.employeeId}|${group.day}`;
                  if (group.items.length === 1) {
                    const item = group.items[0];
                    return (
                      <span
                        key={key}
                        className="an-forecast-day"
                        data-day={item.day}
                        data-free-min={item.freeMin}
                        data-selection-free-min={item.selectionFreeMin}
                        data-testid={`forecast-day-${item.day}-${row.employeeId}`}
                      >
                        {formatRu(item.day)} · {hours(item.freeMin)} ч
                        {item.selectionFreeMin !== item.freeMin
                          ? ` · по выборке ${hours(item.selectionFreeMin)} ч`
                          : ''}
                      </span>
                    );
                  }
                  const first = group.items[0];
                  const last = group.items[group.items.length - 1];
                  const open = expanded[key] === true;
                  return (
                    <span key={key} className="an-forecast-interval">
                      <button
                        type="button"
                        className="an-forecast-group"
                        aria-expanded={open}
                        data-testid={`forecast-group-${first.day}-${row.employeeId}`}
                        data-day={first.day}
                        data-end-day={last.day}
                        data-days={group.items.length}
                        data-free-min={group.freeMin}
                        data-selection-free-min={group.selectionFreeMin}
                        onClick={() => toggle(key)}
                      >
                        {formatRu(first.day)} — {formatRu(last.day)} · {hours(group.freeMin)} ч
                        {group.selectionFreeMin !== group.freeMin
                          ? ` · по выборке ${hours(group.selectionFreeMin)} ч`
                          : ''}
                      </button>
                      {open ? (
                        <span className="an-forecast-details">
                          {group.items.map((item) => (
                            <span
                              key={item.day}
                              className="an-forecast-day"
                              data-day={item.day}
                              data-free-min={item.freeMin}
                              data-selection-free-min={item.selectionFreeMin}
                              data-testid={`forecast-day-${item.day}-${row.employeeId}`}
                            >
                              {formatRu(item.day)} · {hours(item.freeMin)} ч
                              {item.selectionFreeMin !== item.freeMin
                                ? ` · по выборке ${hours(item.selectionFreeMin)} ч`
                                : ''}
                            </span>
                          ))}
                        </span>
                      ) : null}
                    </span>
                  );
                })}
                {row.groups.length > 8 ? (
                  <button type="button" className="btn" aria-label={`Интервалы · ${nameOf(row.employeeId)}`}
                    onClick={() => setLimits(previous => {
                      const count = previous[row.employeeId] ?? 8;
                      return { ...previous, [row.employeeId]: count >= row.groups.length ? 8 : count + 24 };
                    })}>
                    {(limits[row.employeeId] ?? 8) >= row.groups.length ? 'Свернуть' :
                      `Ещё интервалы (${row.groups.length - (limits[row.employeeId] ?? 8)})`}
                  </button>
                ) : null}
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
              Верхний уровень: {formatSignedHours(comparison.upperHoursDelta)} ч ·{' '}
              {formatSignedPercent(comparison.upperMinutesPercent)}
            </li>
            <li data-testid="comparison-atomic">
              Атомарные задачи: {formatSignedHours(comparison.atomicHoursDelta)} ч ·{' '}
              {formatSignedPercent(comparison.atomicMinutesPercent)}
            </li>
            <li data-testid="comparison-tasks">
              Задач: {signed(comparison.upperTasksDelta)} верхнего уровня,{' '}
              {signed(comparison.atomicTasksDelta)} атомарных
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
