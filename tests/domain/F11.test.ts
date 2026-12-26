/**
 * F11 — the bars of the phone are cut by the visible interval.
 */
import { describe, expect, it } from 'vitest';
import { barGeometry } from '../../src/features/phone/Planner';

function days(count: number, from = '2026-11-02'): string[] {
  const start = new Date(`${from}T00:00:00Z`).getTime();
  return Array.from({ length: count }, (_, index) =>
    new Date(start + index * 86_400_000).toISOString().slice(0, 10),
  );
}

describe('F11 the geometry of the bars', () => {
  it('F11 one day of 63 days is one sixty-third of the track', () => {
    const track = days(63);
    const geometry = barGeometry({ start: track[10], end: track[10] }, track);
    expect(geometry).not.toBeNull();
    expect(geometry!.left).toBeCloseTo(10 / 63, 6);
    expect(geometry!.width).toBeCloseTo(1 / 63, 6);
    // The bar is not wider than its day.
    expect(geometry!.width).toBeLessThan(0.02);
  });

  it('F11 one day of a week is a seventh of the track', () => {
    const track = days(7, '2026-12-07');
    const geometry = barGeometry({ start: track[2], end: track[2] }, track);
    expect(geometry!.left).toBeCloseTo(2 / 7, 6);
    expect(geometry!.width).toBeCloseTo(1 / 7, 6);
  });

  it('F11 the right edge of the bar stays inside the track', () => {
    const track = days(7, '2026-12-07');
    const geometry = barGeometry({ start: track[6], end: track[6] }, track);
    expect(geometry!.left + geometry!.width).toBeCloseTo(1, 6);
  });

  it('F11 a bar that ends behind the track is cut by the visible days', () => {
    const track = days(7, '2026-12-07');
    const geometry = barGeometry({ start: '2026-12-01', end: '2026-12-09' }, track);
    expect(geometry!.left).toBe(0);
    expect(geometry!.width).toBeCloseTo(3 / 7, 6);
    // The bar that covers the whole track is not wider than the track.
    const whole = barGeometry({ start: '2026-12-01', end: '2026-12-31' }, track);
    expect(whole!.left).toBe(0);
    expect(whole!.width).toBeCloseTo(1, 6);
  });

  it('F11 a bar outside the track is not drawn', () => {
    const track = days(7, '2026-12-07');
    expect(barGeometry({ start: '2026-11-01', end: '2026-11-02' }, track)).toBeNull();
    expect(barGeometry({ start: '2027-01-01', end: '2027-01-02' }, track)).toBeNull();
  });

  it('F11 two neighbouring one-day bars do not merge', () => {
    const track = days(7, '2026-12-07');
    const first = barGeometry({ start: track[1], end: track[1] }, track);
    const second = barGeometry({ start: track[2], end: track[2] }, track);
    expect(first!.left + first!.width).toBeCloseTo(second!.left, 6);
  });
});
