/** Plan-fact of the selected tasks: initial plan, current plan and known facts (T31, D2). */
import { useState } from 'react';
import type { AnalyticsView } from '../../application/analytics';
import type { DateOnly } from '../../domain/model';
import { formatDisplayDate as formatRu } from '../../platform/displayDate';

/** Range of a plan: "07.12.2026 — 08.12.2026", a single day or «Нет плана». */
export function planRangeText(start: DateOnly | null, end: DateOnly | null): string {
  if (!start || !end) return 'Нет плана';
  if (start === end) return formatRu(start);
  return `${formatRu(start)} — ${formatRu(end)}`;
}

/** Shift of the current plan against the initial one in calendar days. */
export function shiftDaysText(shiftDays: number | null): string {
  if (shiftDays === null) return '—';
  return `${shiftDays > 0 ? '+' : ''}${shiftDays} дн.`;
}

export interface PlanFactProps {
  view: AnalyticsView;
}

export function PlanFact({ view }: PlanFactProps) {
  const [limit, setLimit] = useState(50);
  const rows = view.report.planFact;
  return (
    <div className="an-planfact" data-testid="analytics-planfact">
      <h3>План-факт</h3>
      {rows.length === 0 ? (
        <p className="muted" data-testid="planfact-empty">
          Нет данных.
        </p>
      ) : (
        <div className="an-planfact-scroll">
          <table className="an-table" data-testid="planfact-table">
            <thead>
              <tr>
                <th>Задача</th>
                <th>Исходный план</th>
                <th>Текущий план</th>
                <th>Фактическое начало</th>
                <th>Фактическое закрытие</th>
                <th>Сдвиг</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, limit).map((row) => {
                const id = row.key ?? row.taskId;
                return (
                  <tr key={row.taskId} data-testid={`planfact-row-${id}`}>
                    <td>
                      {row.key ? `${row.key} ` : ''}
                      {row.title}
                    </td>
                    <td data-testid={`planfact-initial-${id}`}>
                      {planRangeText(row.initialStart, row.initialEnd)}
                    </td>
                    <td data-testid={`planfact-current-${id}`}>
                      {planRangeText(row.currentStart, row.currentEnd)}
                    </td>
                    <td data-testid={`planfact-start-${id}`}>
                      {row.actualStart ? formatRu(row.actualStart) : 'Неизвестно'}
                    </td>
                    <td data-testid={`planfact-close-${id}`}>
                      {row.actualClose ? formatRu(row.actualClose) : '—'}
                    </td>
                    <td data-testid={`planfact-shift-${id}`}>{shiftDaysText(row.shiftDays)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {rows.length > 50 ? (
            <button type="button" className="btn" onClick={() => setLimit(limit < rows.length ? limit + 50 : 50)}>
              {limit < rows.length ? `Показать ещё задачи (осталось ${rows.length - limit})` : 'Свернуть до 50 задач'}
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
}
