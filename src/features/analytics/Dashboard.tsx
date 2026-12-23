/**
 * The single dashboard of the analytics (T31).
 *
 * One selection serves every block: the totals, the graph of the transitions,
 * the load, the agreed deadlines, the structure of the hours and the free
 * windows. The comparison uses the same filters of another period.
 */
import { useMemo, useState } from 'react';
import type { DateOnly, Workspace } from '../../domain/model';
import { addDays } from '../../domain/model';
import { formatDisplayDate as formatRu } from '../../platform/displayDate';
import { analyticsView, hours } from '../../application/analytics';
import { reportFilter, type ReportFilter } from '../../domain/reportFilter';
import { Filters } from './Filters';
import { Totals, WorkTypes } from './Totals';
import { Timeline } from './Timeline';
import { Workload } from './Workload';
import { Deadlines } from './Deadlines';
import { Forecast } from './Forecast';
import { ExportDialog } from './ExportDialog';
import './analytics.css';

export interface DashboardProps {
  ws: Workspace;
}

const MONTHS = [
  'января',
  'февраля',
  'марта',
  'апреля',
  'мая',
  'июня',
  'июля',
  'августа',
  'сентября',
  'октября',
  'ноября',
  'декабря',
];

function startOfWeek(day: DateOnly): DateOnly {
  const weekday = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
  return addDays(day, -weekday);
}

/** Period of the screen: "7–13 декабря 2026". */
function periodLabel(from: DateOnly, to: DateOnly): string {
  const [fromYear, fromMonth, fromDay] = from.split('-').map(Number);
  const [toYear, toMonth, toDay] = to.split('-').map(Number);
  const month = MONTHS[toMonth - 1] ?? '';
  const fromMonthName = MONTHS[fromMonth - 1] ?? '';
  if (fromMonth === toMonth && fromYear === toYear) {
    return `${fromDay}–${toDay} ${month} ${toYear}`;
  }
  if (fromYear === toYear) {
    return `${fromDay} ${fromMonthName} – ${toDay} ${month} ${toYear}`;
  }
  return `${fromDay}.${fromMonth}.${fromYear} — ${toDay}.${toMonth}.${toYear}`;
}

export function Dashboard({ ws }: DashboardProps) {
  const [from, setFrom] = useState<DateOnly>(() => startOfWeek(ws.asOfDay));
  const [to, setTo] = useState<DateOnly>(() => addDays(startOfWeek(ws.asOfDay), 6));
  const [compare, setCompare] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [filter, setFilter] = useState<ReportFilter>(() => reportFilter({ from, to }));

  // The filters always belong to the current period of the screen.
  const currentFilter = useMemo<ReportFilter>(
    () => ({ ...filter, from, to }),
    [filter, from, to],
  );
  const baseFilter = useMemo<ReportFilter | null>(
    () => (compare ? { ...currentFilter, from: addDays(from, -7), to: addDays(to, -7) } : null),
    [compare, currentFilter, from, to],
  );
  const view = useMemo(
    () => analyticsView(ws, currentFilter, baseFilter),
    [baseFilter, currentFilter, ws],
  );

  const shiftWeek = (days: number) => {
    const nextFrom = addDays(from, days);
    const nextTo = addDays(to, days);
    setFrom(nextFrom);
    setTo(nextTo);
  };

  return (
    <section className="an-screen" data-testid="analytics-screen">
      <header className="an-header">
        <h2 className="toolbar-title">Аналитика</h2>
        <div className="an-header-actions">
          <div className="an-period">
            <button
              type="button"
              className="btn"
              aria-label="Предыдущая неделя"
              data-testid="analytics-period-prev"
              onClick={() => shiftWeek(-7)}
            >
              ‹
            </button>
            <span className="an-period-label" data-testid="analytics-period">
              {periodLabel(from, to)}
            </span>
            <button
              type="button"
              className="btn"
              aria-label="Следующая неделя"
              data-testid="analytics-period-next"
              onClick={() => shiftWeek(7)}
            >
              ›
            </button>
            <input
              type="date"
              className="an-date"
              aria-label="Начало периода"
              data-testid="analytics-period-from"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
            <input
              type="date"
              className="an-date"
              aria-label="Конец периода"
              data-testid="analytics-period-to"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </div>
          <label className="an-compare">
            <select
              className="select"
              aria-label="Сравнение периодов"
              data-testid="analytics-comparison-select"
              value={compare ? 'previous' : 'none'}
              onChange={(e) => setCompare(e.target.value === 'previous')}
            >
              <option value="none">Без сравнения</option>
              <option value="previous">Сравнить с {periodLabel(addDays(from, -7), addDays(to, -7))}</option>
            </select>
          </label>
          <button
            type="button"
            className="btn"
            data-testid="analytics-export"
            onClick={() => setExportOpen(true)}
          >
            Экспорт в Excel
          </button>
        </div>
      </header>

      <div className="an-toolbar">
        <Filters ws={ws} filter={currentFilter} onChange={setFilter} />
        <div className="an-summary">
          <span data-testid="analytics-load-hours">
            Загрузка по часам {hours(view.load.minutes)} из {hours(view.load.availableMin)} ч ·{' '}
            {view.load.percent ?? 0}%
          </span>
          <span data-testid="analytics-above-norm">
            Выше нормы {view.load.aboveNorm} из {view.load.employees} сотрудников
          </span>
        </div>
      </div>

      <Totals ws={ws} view={view} />

      <div className="an-grid">
        <Timeline view={view} />
        <Workload ws={ws} view={view} />
        <Deadlines view={view} />
        <WorkTypes ws={ws} view={view} />
        <Forecast ws={ws} view={view} />
      </div>

      <footer className="an-footer muted">
        Период {formatRu(from)} — {formatRu(to)}. Данные считаются по одной выборке: фильтры, итоги, графики и
        экспорт используют один и тот же отчёт.
      </footer>

      {exportOpen ? (
        <ExportDialog
          ws={ws}
          view={view}
          filter={currentFilter}
          onClose={() => setExportOpen(false)}
        />
      ) : null}
    </section>
  );
}
