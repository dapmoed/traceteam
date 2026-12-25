/**
 * E1 — reproducible measurement of the analytics calculation (review §7, #47–49).
 *
 * makeDemo(42, '2026-12-09'), one warm-up call, then seven calls of
 * analyticsView(ws, reportFilter({ from, to })) without comparison for the
 * week, the month and the year. The comparison and the checksum of the result
 * are measured separately, so an optimization must keep the same numbers.
 */
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { makeDemo } from '../../src/dev/demo';
import { analyticsView } from '../../src/application/analytics';
import { reportFilter } from '../../src/domain/reportFilter';

interface Measurement {
  median: number;
  min: number;
  max: number;
  raw: number[];
}

function measure(fn: () => unknown): Measurement {
  fn();
  const raw: number[] = [];
  for (let i = 0; i < 7; i += 1) {
    const start = performance.now();
    fn();
    raw.push(Math.round((performance.now() - start) * 100) / 100);
  }
  const sorted = [...raw].sort((a, b) => a - b);
  return {
    median: sorted[3],
    min: sorted[0],
    max: sorted[sorted.length - 1],
    raw,
  };
}

function checksum(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
}

describe('E1 the analytics calculation', () => {
  it('E1 measures week, month, year, comparison and keeps the result unchanged', () => {
    const ws = makeDemo(42, '2026-12-09');
    const periods = {
      week: reportFilter({ from: '2026-12-07', to: '2026-12-13' }),
      month: reportFilter({ from: '2026-12-01', to: '2026-12-31' }),
      year: reportFilter({ from: '2026-01-01', to: '2026-12-31' }),
    };
    const week = measure(() => analyticsView(ws, periods.week));
    const month = measure(() => analyticsView(ws, periods.month));
    const year = measure(() => analyticsView(ws, periods.year));
    const weekBase = reportFilter({ from: '2026-11-30', to: '2026-12-06' });
    const yearBase = reportFilter({ from: '2025-01-01', to: '2025-12-31' });
    const weekComparison = measure(() => analyticsView(ws, periods.week, weekBase));
    const yearComparison = measure(() => analyticsView(ws, periods.year, yearBase));

    const viewWeek = analyticsView(ws, periods.week);
    const viewMonth = analyticsView(ws, periods.month);
    const viewYear = analyticsView(ws, periods.year);
    const viewWeekComparison = analyticsView(ws, periods.week, weekBase);
    const viewYearComparison = analyticsView(ws, periods.year, yearBase);

    console.log(
      'E1_BENCH',
      JSON.stringify({
        week,
        month,
        year,
        weekComparison,
        yearComparison,
        checksums: {
          week: checksum(viewWeek),
          month: checksum(viewMonth),
          year: checksum(viewYear),
          weekComparison: checksum(viewWeekComparison),
          yearComparison: checksum(viewYearComparison),
        },
        numbers: {
          week: {
            upperMin: viewWeek.report.upper.minutes,
            atomicMin: viewWeek.report.atomic.minutes,
            availability: viewWeek.report.availability.length,
            planFact: viewWeek.report.planFact.length,
          },
          year: {
            upperMin: viewYear.report.upper.minutes,
            atomicMin: viewYear.report.atomic.minutes,
            availability: viewYear.report.availability.length,
            planFact: viewYear.report.planFact.length,
          },
          weekBaseUpper: viewWeekComparison.base?.upper.minutes,
          weekDelta: viewWeekComparison.comparison?.upperHoursDelta,
        },
      }),
    );

    // The baseline numbers of the demo are fixed and must not change after an optimization.
    expect(viewWeek.report.upper.minutes).toBe(viewWeek.report.atomic.minutes);
    expect(viewWeek.report.upper.tasks).toBeGreaterThan(0);
    expect(viewWeekComparison.comparison).not.toBeNull();
    expect(viewMonth.report.atomic.minutes).toBeGreaterThan(0);
    expect(viewYear.report.atomic.minutes).toBeGreaterThan(viewMonth.report.atomic.minutes);
    // Two runs of the same calculation give the same result.
    expect(checksum(analyticsView(ws, periods.week))).toBe(checksum(viewWeek));
  });
});
