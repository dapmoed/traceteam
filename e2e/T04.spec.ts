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

  // No bars overlap within the same sub-row for any employee
  const rows = page.locator('.employee-row');
  const rowCount = await rows.count();
  for (let i = 0; i < rowCount; i++) {
    const bars = rows.nth(i).locator('.task-bar');
    const count = await bars.count();
    const boxes: Array<{ row: number; x: number; y: number; w: number; h: number }> = [];
    for (let j = 0; j < count; j++) {
      const b = bars.nth(j);
      const box = await b.boundingBox();
      const row = Number(await b.getAttribute('data-row'));
      if (box) boxes.push({ row, x: box.x, y: box.y, w: box.width, h: box.height });
    }
    for (let a = 0; a < boxes.length; a++) {
      for (let b = a + 1; b < boxes.length; b++) {
        if (boxes[a].row !== boxes[b].row) continue;
        const overlap = boxes[a].x < boxes[b].x + boxes[b].w && boxes[b].x < boxes[a].x + boxes[a].w;
        expect(
          overlap,
          `bars overlap in row ${i} sub-row ${boxes[a].row}: ${JSON.stringify(boxes[a])} vs ${JSON.stringify(boxes[b])} | ${await bars.nth(a).getAttribute('data-start')} ${await bars.nth(a).getAttribute('data-end')} / ${await bars.nth(b).getAttribute('data-start')} ${await bars.nth(b).getAttribute('data-end')}`,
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
