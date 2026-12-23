/** Pointer-to-grid coordinate mapping for drag gestures (T05). */

export interface Point {
  x: number;
  y: number;
}

export interface Cell {
  employeeId: string;
  day: string;
}

export interface GridGeometry {
  /** Client coordinate of the day-content origin (day 0 left edge, accounting for scroll). */
  trackLeft: number;
  /** Visual viewport of the day area (client coordinates). */
  viewport: { left: number; right: number; top: number; bottom: number };
  dayWidth: number;
  days: string[];
  rows: Array<{ employeeId: string; top: number; bottom: number }>;
}

/** Return the grid cell under a client point, or null outside cells / over sticky names. */
export function hitTest(point: Point, geometry: GridGeometry): Cell | null {
  const v = geometry.viewport;
  if (point.x < v.left || point.x >= v.right) return null;
  if (point.y < v.top || point.y >= v.bottom) return null;
  const rowIndex = geometry.rows.findIndex((r) => point.y >= r.top && point.y < r.bottom);
  if (rowIndex === -1) return null;
  const dayIndex = Math.floor((point.x - geometry.trackLeft) / geometry.dayWidth);
  if (dayIndex < 0 || dayIndex >= geometry.days.length) return null;
  return { employeeId: geometry.rows[rowIndex].employeeId, day: geometry.days[dayIndex] };
}

/** Measure live grid geometry from the DOM (desktop and phone share layout). */
export function measureGeometry(scroll: HTMLElement, nameWidth: number, dayWidth: number, days: string[]): GridGeometry {
  const rect = scroll.getBoundingClientRect();
  const viewportLeft = rect.left + nameWidth;
  const rows: GridGeometry['rows'] = [];
  const rowEls = scroll.querySelectorAll<HTMLElement>('[data-employee-id]');
  rowEls.forEach((el) => {
    if (!el.classList.contains('employee-row')) return;
    const r = el.getBoundingClientRect();
    rows.push({ employeeId: el.dataset.employeeId!, top: r.top, bottom: r.bottom });
  });
  return {
    trackLeft: viewportLeft - scroll.scrollLeft,
    viewport: { left: viewportLeft, right: rect.right, top: rect.top, bottom: rect.bottom },
    dayWidth,
    days,
    rows,
  };
}
