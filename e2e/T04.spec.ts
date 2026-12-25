import { test, expect } from '@playwright/test';

test('T04 two months grid has 61 day columns and sticky areas stay aligned', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const grid = page.getByTestId('grid-scroll');
  await expect(grid).toBeVisible();
  await expect(page.getByTestId('day-column')).toHaveCount(61);
  await expect(page.getByTestId('month-header')).toHaveCount(2);
  await expect(page.getByTestId('planner-title')).toHaveText('Ноябрь — декабрь 2026');

  const scrollPositions = [0, 400, 1200];
  for (const pos of scrollPositions) {
    await grid.evaluate((el, top) => {
      el.scrollTop = top;
      el.scrollLeft = 120;
    }, pos);
    await page.waitForTimeout(30);
    const gridBox = await grid.boundingBox();
    if (!gridBox) throw new Error('no grid box');
    const headerBox = await page.getByTestId('time-header').boundingBox();
    expect(Math.abs((headerBox?.y ?? 0) - gridBox.y)).toBeLessThanOrEqual(1);
    const firstRow = page.locator('.employee-row').first();
    const firstName = firstRow.locator('.employee-name').first();
    const rowBox = await firstRow.boundingBox();
    const nameBox = await firstName.boundingBox();
    expect(Math.abs((rowBox?.y ?? 0) - (nameBox?.y ?? 0))).toBeLessThanOrEqual(1);
    // sticky name column remains at the left edge of the scroll viewport
    expect(Math.abs((nameBox?.x ?? 0) - gridBox.x)).toBeLessThanOrEqual(1);
  }
  await grid.evaluate((el) => {
    el.scrollTop = 0;
    el.scrollLeft = 0;
  });

  // No bars overlap within the same sub-row for any employee. The geometry
  // is read in one evaluate: hundreds of per-bar locator calls made this test
  // the tail of a parallel run and pushed it over the 30 s timeout.
  const barRows = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.employee-row')).map((row) =>
      Array.from(row.querySelectorAll<HTMLElement>('.task-bar')).flatMap((bar) => {
        const rect = bar.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) return [];
        return [
          {
            row: Number(bar.getAttribute('data-row')),
            start: bar.getAttribute('data-start'),
            end: bar.getAttribute('data-end'),
            x: rect.x,
            y: rect.y,
            w: rect.width,
            h: rect.height,
          },
        ];
      }),
    ),
  );
  for (let i = 0; i < barRows.length; i++) {
    const bars = barRows[i];
    for (let a = 0; a < bars.length; a++) {
      for (let b = a + 1; b < bars.length; b++) {
        if (bars[a].row !== bars[b].row) continue;
        const overlap = bars[a].x < bars[b].x + bars[b].w && bars[b].x < bars[a].x + bars[a].w;
        expect(
          overlap,
          `bars overlap in row ${i} sub-row ${bars[a].row}: ${JSON.stringify({ row: bars[a].row, x: bars[a].x, y: bars[a].y, w: bars[a].w, h: bars[a].h })} vs ${JSON.stringify({ row: bars[b].row, x: bars[b].x, y: bars[b].y, w: bars[b].w, h: bars[b].h })} | ${bars[a].start} ${bars[a].end} / ${bars[b].start} ${bars[b].end}`,
        ).toBe(false);
      }
    }
  }
});

test('T04 backlog is scrollable separately', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('backlog')).toBeVisible();
  const scroll = page.getByTestId('backlog-scroll');
  await expect(scroll).toBeVisible();
  const overflow = await scroll.evaluate((el) => getComputedStyle(el).overflowY);
  expect(['auto', 'scroll']).toContain(overflow);
  const gridOverflow = await page.getByTestId('grid-scroll').evaluate((el) => getComputedStyle(el).overflowY);
  expect(['auto', 'scroll']).toContain(gridOverflow);
});
