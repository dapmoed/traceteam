/**
 * The single calculation of the analytics screen (T31).
 *
 * Every block of the dashboard and the profile take the same view: one
 * selection, one report, one deadline report. The filters of the screen are
 * the filters of the report, so the blocks never disagree with each other.
 */
import type { DateOnly, ID, Workspace } from '../domain/model';
import { deadlineReport, type DeadlineReport } from '../domain/deadlineReport';
import {
  comparePeriods,
  makeReport,
  type PeriodComparison,
  type Report,
  type ReportLevelStatus,
} from '../domain/statistics';
import type { ReportFilter } from '../domain/reportFilter';

export interface LoadSummary {
  /** Planned minutes of the period. */
  minutes: number;
  /** Available minutes of the period. */
  availableMin: number;
  /** Load by hours in percent; null without capacity. */
  percent: number | null;
  /** Planned task days of the period. */
  days: number;
  /** Available working days of the period. */
  availableDays: number;
  /** Load by duration in percent; null without capacity. */
  dayPercent: number | null;
  /** Employees above the norm of the period. */
  aboveNorm: number;
  /** Employees of the selection. */
  employees: number;
  /** The largest daily load of the period. */
  peak: { employeeId: ID; day: DateOnly; minutes: number } | null;
}

export interface AnalyticsView {
  filter: ReportFilter;
  report: Report;
  deadlines: DeadlineReport;
  load: LoadSummary;
  /** Comparison with another period; null when the comparison is switched off. */
  comparison: PeriodComparison | null;
  /** The report of the compared period. */
  base: Report | null;
}

/** Hours of a number of minutes without a trailing zero. */
export function hours(minutes: number): string {
  const value = minutes / 60;
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

/** Signed hours of a change, converted once for the screen and the export. */
export function formatSignedHours(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return rounded > 0 ? `+${text}` : text;
}

/** Signed percent of a comparison; null means the base is empty. */
export function formatSignedPercent(value: number | null): string {
  if (value === null) return 'Нет базы';
  return `${value > 0 ? '+' : ''}${value} %`;
}

/** Percent of a ratio; null without a base. */
export function percentOf(value: number, base: number): number | null {
  if (base <= 0) return null;
  return Math.round((value / base) * 100);
}

/** Summary of the load of the period: hours, duration and the norm. */
export function loadSummary(report: Report): LoadSummary {
  let minutes = 0;
  let availableMin = 0;
  let days = 0;
  let availableDays = 0;
  let aboveNorm = 0;
  let peak: LoadSummary['peak'] = null;
  for (const load of report.utilization) {
    minutes += load.allocatedMin;
    availableMin += load.availableMin;
    days += load.plannedDays;
    availableDays += load.availableDays;
    if ((load.minutesPercent ?? 0) > 100) aboveNorm += 1;
    if (load.peak && (!peak || load.peak.minutes > peak.minutes)) {
      peak = { employeeId: load.employeeId, day: load.peak.day, minutes: load.peak.minutes };
    }
  }
  return {
    minutes,
    availableMin,
    percent: percentOf(minutes, availableMin),
    days,
    availableDays,
    dayPercent: percentOf(days, availableDays),
    aboveNorm,
    employees: report.utilization.length,
    peak,
  };
}

/**
 * The view of the analytics: one selection, one report and one deadline
 * report. The comparison uses the same filters of another period.
 */
export function analyticsView(
  ws: Workspace,
  filter: ReportFilter,
  base?: ReportFilter | null,
): AnalyticsView {
  const report = makeReport(ws, filter);
  const deadlines = deadlineReport(ws, filter);
  const baseReport = base ? makeReport(ws, base) : null;
  return {
    filter,
    report,
    deadlines,
    load: loadSummary(report),
    comparison: baseReport ? comparePeriods(report, baseReport) : null,
    base: baseReport,
  };
}

/** Statuses of both levels of the selection. */
export interface LevelStatuses {
  upper: ReportLevelStatus;
  atomic: ReportLevelStatus;
}
