/**
 * F19 — a long report creates thousands of elements even when the table of the
 * days is hidden.
 *
 * The check: the markers of the graph are thinned by the visible width of the
 * chart, the ends and the extremes of both series stay on the screen, and the
 * maximum of a long series is counted without unpacking the array.
 */
import { describe, expect, it } from 'vitest';
import { chartMaxValue, markerIndexes } from '../../src/features/analytics/Timeline.tsx';
import type { ReportTimelinePoint } from '../../src/domain/statistics';

function points(days: number, value: (index: number) => [number, number]): ReportTimelinePoint[] {
  const result: ReportTimelinePoint[] = [];
  for (let index = 0; index < days; index += 1) {
    const [created, closed] = value(index);
    result.push({
      day: `2026-01-${String((index % 28) + 1).padStart(2, '0')}`,
      created,
      closed,
      reopened: 0,
    });
  }
  return result;
}

describe('F19 the long report does not create thousands of elements', () => {
  it('F19 the markers of a year are thinned and keep the ends', () => {
    const series = points(1095, (index) => [index % 7, index % 5]);
    const markers = markerIndexes(series, 78);

    expect(markers.length).toBeLessThanOrEqual(80);
    expect(markers[0]).toBe(0);
    expect(markers[markers.length - 1]).toBe(1094);
    expect(new Set(markers).size).toBe(markers.length);
    // The markers go from the first day to the last one without a gap.
    expect([...markers].sort((a, b) => a - b)).toEqual(markers);
  });

  it('F19 the extremes of both series stay among the markers', () => {
    const series = points(1095, (index) => [index === 500 ? 900 : 1, index === 700 ? 800 : 1]);
    const markers = markerIndexes(series, 78);

    expect(markers).toContain(500);
    expect(markers).toContain(700);
  });

  it('F19 a short period keeps every marker', () => {
    const series = points(7, () => [1, 1]);
    expect(markerIndexes(series, 78)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('F19 the maximum of a long series is counted without unpacking the array', () => {
    const series = points(200_000, (index) => [index === 199_999 ? 42 : 1, 1]);
    expect(chartMaxValue(series)).toBe(42);
  });
});
