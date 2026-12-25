/**
 * The single dashboard of the analytics (T31).
 *
 * One selection serves every block: the totals, the graph of the transitions,
 * the load, the agreed deadlines, the structure of the hours and the free
 * windows. The comparison uses the same filters of the previous non-overlapping
 * interval of the same length.
 */
import { useMemo, useState } from 'react';
import type { DateOnly, Workspace } from '../../domain/model';
import { addDays } from '../../domain/model';
import { formatDisplayDate as formatRu } from '../../platform/displayDate';
import { analyticsView, hours } from '../../application/analytics';
import { percentText } from '../../domain/capacityReport';
import { reportFilter, type ReportFilter } from '../../domain/reportFilter';
import { Filters } from './Filters';
import { Totals, WorkTypes } from './Totals';
import { Timeline } from './Timeline';
import { Workload } from './Workload';
import { Deadlines } from './Deadlines';
import { Forecast } from './Forecast';
import { PlanFact } from './PlanFact';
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

function isValidDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/** Length of the period in calendar days, both ends included. */
function periodDays(from: DateOnly, to: DateOnly): number {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end)) return 1;
  return Math.max(1, Math.round((end - start) / 86_400_000) + 1);
}

/** Period of the screen: "7–13 декабря 2026", "8 декабря 2026". */
function periodLabel(from: DateOnly, to: DateOnly): string {
  const [fromYear, fromMonth, fromDay] = from.split('-').map(Number);
  const [toYear, toMonth, toDay] = to.split('-').map(Number);
  const month = MONTHS[toMonth - 1] ?? '';
  const fromMonthName = MONTHS[fromMonth - 1] ?? '';
  if (from === to) {
    return `${fromDay} ${fromMonthName} ${fromYear}`;
  }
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
  // The inputs keep the draft; only a valid ordered pair becomes the report period.
  const [fromDraft, setFromDraft] = useState<string>(() => from);
  const [toDraft, setToDraft] = useState<string>(() => to);
  const [periodError, setPeriodError] = useState<string | null>(null);
  const [compare, setCompare] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [filter, setFilter] = useState<ReportFilter>(() => reportFilter({ from, to }));

  // The filters always belong to the current period of the screen.
  const currentFilter = useMemo<ReportFilter>(
    () => ({ ...filter, from, to }),
    [filter, from, to],
  );
  // The previous interval of the same length never overlaps the selected one.
  const base = useMemo(() => {
    const length = periodDays(from, to);
    return { from: addDays(from, -length), to: addDays(from, -1) };
  }, [from, to]);
  const baseFilter = useMemo<ReportFilter | null>(
    () => (compare ? { ...currentFilter, from: base.from, to: base.to } : null),
    [base, compare, currentFilter],
  );
  const view = useMemo(
    () => analyticsView(ws, currentFilter, baseFilter),
    [baseFilter, currentFilter, ws],
  );
  const shownPeriod = periodLabel(from, to);

  const changePeriod = (nextFrom: string, nextTo: string) => {
    setFromDraft(nextFrom);
    setToDraft(nextTo);
    if (!isValidDateOnly(nextFrom) || !isValidDateOnly(nextTo)) {
      setPeriodError('Укажите корректные даты периода — показан последний корректный отчёт.');
      return;
    }
    if (nextFrom > nextTo) {
      setPeriodError('Дата начала не может быть позже даты конца — показан последний корректный отчёт.');
      return;
    }
    setPeriodError(null);
    setFrom(nextFrom);
    setTo(nextTo);
  };

  const shiftWeek = (days: number) => {
    const nextFrom = addDays(from, days);
    const nextTo = addDays(to, days);
    setFrom(nextFrom);
    setTo(nextTo);
    setFromDraft(nextFrom);
    setToDraft(nextTo);
    setPeriodError(null);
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
              {shownPeriod}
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
              value={fromDraft}
              onChange={(e) => changePeriod(e.target.value, toDraft)}
            />
            <input
              type="date"
              className="an-date"
              aria-label="Конец периода"
              data-testid="analytics-period-to"
              value={toDraft}
              onChange={(e) => changePeriod(fromDraft, e.target.value)}
            />
            {periodError ? (
              <span className="an-period-error" role="alert" data-testid="analytics-period-error">
                {periodError}
              </span>
            ) : null}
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
              <option value="previous">
                Сравнить с {formatRu(base.from)} — {formatRu(base.to)}
              </option>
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
            {percentText(view.load.percent)}
          </span>
          <span data-testid="analytics-above-norm">
            Выше нормы {view.load.aboveNorm} из {view.load.employees} сотрудников
          </span>
        </div>
      </div>

      <Totals ws={ws} view={view} periodText={shownPeriod} />

      <div className="an-grid">
        <Timeline view={view} periodText={shownPeriod} />
        <Workload ws={ws} view={view} />
        <Deadlines view={view} />
        <WorkTypes ws={ws} view={view} />
        <Forecast ws={ws} view={view} />
        <PlanFact view={view} />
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
