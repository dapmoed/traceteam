import { test, expect, type Page } from '@playwright/test';

function bar(page: Page, key: string, start?: string) {
  const sel = start
    ? `.task-bar[data-task-key="${key}"][data-start="${start}"]`
    : `.task-bar[data-task-key="${key}"]`;
  return page.locator(sel).first();
}

async function dayCenter(page: Page, day: string): Promise<{ x: number; y: number }> {
  const cell = page.locator(`.date-cell[data-day="${day}"]`);
  const box = await cell.boundingBox();
  if (!box) throw new Error(`no day column ${day}`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test('T05 drag second part Wed→Thu shifts first Mon→Tue, Escape cancels, resize keeps neighbor', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const key = 'TT-134'; // demo task: Mon 7 Dec + Wed 9 Dec, gap Tue

  const second = bar(page, key, '2026-12-09');
  await second.scrollIntoViewIfNeeded();
  await expect(second).toBeVisible();
  const firstBefore = bar(page, key, '2026-12-07');
  await expect(firstBefore).toHaveCount(1);

  // Grab second period and drop it on Thursday 10 Dec
  const b2 = await second.boundingBox();
  const targetDay = await dayCenter(page, '2026-12-10');
  if (!b2) throw new Error('no bar box');
  const startX = b2.x + b2.width / 2;
  const startY = b2.y + b2.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(targetDay.x, startY, { steps: 8 });
  await expect(page.getByTestId('drop-preview')).toBeVisible();
  await page.mouse.up();

  // First period moved Mon→Tue, second Wed→Thu
  await expect(bar(page, key, '2026-12-08')).toHaveCount(1);
  await expect(bar(page, key, '2026-12-10')).toHaveCount(1);
  await expect(bar(page, key, '2026-12-07')).toHaveCount(0);
  await expect(bar(page, key, '2026-12-09')).toHaveCount(0);

  // Escape cancels a drag and returns both parts
  const secondNow = bar(page, key, '2026-12-10');
  // Repacking can move the two parts several rows below the grid viewport.
  // Center the gesture target before measuring its pointer coordinates.
  await secondNow.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
  const b3 = await secondNow.boundingBox();
  const friDay = await dayCenter(page, '2026-12-11');
  if (!b3) throw new Error('no bar box');
  await page.mouse.move(b3.x + b3.width / 2, b3.y + b3.height / 2);
  await page.mouse.down();
  await page.mouse.move(friDay.x, b3.y + b3.height / 2, { steps: 6 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(bar(page, key, '2026-12-08')).toHaveCount(1);
  await expect(bar(page, key, '2026-12-10')).toHaveCount(1);
  await expect(bar(page, key, '2026-12-11')).toHaveCount(0);

  // Resize right edge of first period to Wed 9 Dec; neighbor stays on Thu 10 Dec
  const firstNow = bar(page, key, '2026-12-08');
  await firstNow.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
  const bFirst = await firstNow.boundingBox();
  const wedDay = await dayCenter(page, '2026-12-09');
  if (!bFirst) throw new Error('no first bar');
  await page.mouse.move(bFirst.x + bFirst.width - 2, bFirst.y + bFirst.height / 2);
  await page.mouse.down();
  await page.mouse.move(wedDay.x, bFirst.y + bFirst.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator(`.task-bar[data-task-key="${key}"][data-start="2026-12-08"][data-end="2026-12-09"]`)).toHaveCount(1);
  await expect(bar(page, key, '2026-12-10')).toHaveCount(1);
  // the original first period is now two days long, neighbor did not move
  const neighbor = bar(page, key, '2026-12-10');
  expect(await neighbor.getAttribute('data-end')).toBe('2026-12-10');
});

test('T05 drag preview updates when scrolling the grid', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const grid = page.getByTestId('grid-scroll');
  const key = 'TT-134';
  const second = bar(page, key, '2026-12-09');
  await second.scrollIntoViewIfNeeded();
  const b = await second.boundingBox();
  if (!b) throw new Error('no box');
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await grid.evaluate((el) => {
    el.scrollLeft = el.scrollLeft + 100;
    el.scrollTop = el.scrollTop + 40;
    el.dispatchEvent(new Event('scroll'));
  });
  // move pointer slightly to trigger recalculation after scroll
  await page.mouse.move(b.x + b.width / 2 + 2, b.y + b.height / 2 + 2, { steps: 2 });
  const previewVisible = await page.getByTestId('drop-preview').count();
  expect(previewVisible).toBeGreaterThanOrEqual(1);
  await page.keyboard.press('Escape');
  await page.mouse.up();
});
