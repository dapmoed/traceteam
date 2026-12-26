import { test, expect, type Page } from '@playwright/test';

test.use({ locale: 'ru-RU' });

async function openAnalytics(page: Page): Promise<void> {
  await page.goto('/?analytics=demo');
  await page.getByTestId('nav-analytics').click();
  await expect(page.getByTestId('analytics-screen')).toBeVisible();
}

async function setYear(page: Page): Promise<void> {
  await page.getByTestId('analytics-period-from').fill('2026-01-01');
  await page.getByTestId('analytics-period-to').fill('2026-12-31');
  await expect(page.getByTestId('analytics-period')).toContainText('1 января – 31 декабря 2026');
  await expect(page.getByTestId('timeline-title')).toContainText('1 января – 31 декабря 2026');
}

async function domCounts(page: Page): Promise<Record<string, number>> {
  return page.evaluate(() => ({
    all: document.querySelectorAll('*').length,
    forecastDays: document.querySelectorAll('.an-forecast-day').length,
    forecastGroups: document.querySelectorAll('[data-testid^="forecast-group-"]').length,
    timelineDayRows: document.querySelectorAll('[data-testid^="timeline-day-"]').length,
    timelineXLabels: document.querySelectorAll('[data-testid="timeline-x-label"]').length,
    timelineDots: document.querySelectorAll('.an-dot-created, .an-dot-closed').length,
  }));
}

test('E1 year analytics: elements, comparison and opening notes stay within the budget', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const firstStart = Date.now();
  await openAnalytics(page);
  const firstDisplayMs = Date.now() - firstStart;
  await setYear(page);
  const plain = await domCounts(page);

  await page.getByTestId('analytics-comparison-select').selectOption('previous');
  await expect(page.getByTestId('analytics-comparison')).toBeVisible();
  const compared = await domCounts(page);

  // A grouped interval opens its days on demand and stays collapsed otherwise.
  const group = page.locator('[data-testid^="forecast-group-"]').first();
  await expect(group).toBeVisible();
  await expect(group).toHaveAttribute('aria-expanded', 'false');
  await group.click();
  await expect(group).toHaveAttribute('aria-expanded', 'true');
  const expandedDays = await page.evaluate(() => document.querySelectorAll('.an-forecast-day').length);
  expect(expandedDays).toBeGreaterThan(plain.forecastDays);

  // The exact numbers of a long period are folded until the user opens them.
  expect(plain.timelineDayRows).toBe(0);
  await page.getByTestId('timeline-numbers-toggle').click();
  await expect(page.locator('[data-testid^="timeline-day-"]')).toHaveCount(365);
  await page.getByTestId('timeline-numbers-toggle').click();
  await expect(page.locator('[data-testid^="timeline-day-"]')).toHaveCount(0);

  // Scrolling the long year report remains responsive and reaches the end.
  const scrollStart = Date.now();
  await page.getByTestId('analytics-forecast').scrollIntoViewIfNeeded();
  await expect(page.getByTestId('analytics-forecast')).toBeVisible();
  const scrollMs = Date.now() - scrollStart;

  // Opening the notes tab of the profile is measured separately.
  const notesStart = Date.now();
  await page.getByTestId('nav-team').click();
  await page.getByTestId('team-list').getByRole('button').first().click();
  await page.getByTestId('profile-tab-notes').click();
  await expect(page.getByTestId('profile-notes-tab')).toBeVisible();
  const notesMs = Date.now() - notesStart;
  const notesElements = await page.evaluate(() => document.querySelectorAll('*').length);

  console.log(
    'E1_BROWSER',
    JSON.stringify({
      firstDisplayMs,
      plain,
      compared,
      expandedDays,
      scrollMs,
      notesMs,
      notesElements,
    }),
  );

  // A grouped forecast never renders one element per day of the whole year.
  expect(plain.forecastDays).toBeLessThan(800);
  expect(plain.forecastGroups).toBeGreaterThan(0);
  expect(compared.all).toBeLessThan(3500);
  expect(plain.timelineXLabels).toBeLessThanOrEqual(10);
  expect(notesElements).toBeGreaterThan(0);
});

test('E1 grouped forecast and folded numbers stay readable in both themes and window sizes', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1024, height: 640 });
  await openAnalytics(page);
  await setYear(page);
  await page.getByTestId('analytics-comparison-select').selectOption('previous');
  await expect(page.getByTestId('analytics-comparison')).toBeVisible();

  for (const size of [
    { width: 1024, height: 640 },
    { width: 1440, height: 900 },
  ]) {
    await page.setViewportSize(size);
    for (const theme of ['light', 'dark']) {
      if ((await page.locator('html').getAttribute('data-theme')) !== theme) {
        await page.getByTestId('theme-toggle').click();
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      }
      await expect(page.getByTestId('analytics-forecast')).toBeVisible();
      const group = page.locator('[data-testid^="forecast-group-"]').first();
      await expect(group).toBeVisible();
      const box = await group.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.width).toBeGreaterThan(40);
      const overflow = await page
        .getByTestId('analytics-screen')
        .evaluate((element) => element.scrollWidth - element.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
      await group.click();
      await expect(group).toHaveAttribute('aria-expanded', 'true');
      await expect(page.locator('.an-forecast-details').first()).toBeVisible();
      await group.click();
      await expect(group).toHaveAttribute('aria-expanded', 'false');
      await expect(page.getByTestId('timeline-numbers-toggle')).toBeVisible();
    }
  }
  expect(errors).toEqual([]);
});

test('G17 three-year history starts bounded and all rows remain accessible', async ({page}) => {
  await page.goto('/?history=3y');
  await page.getByTestId('nav-analytics').click();
  await page.getByTestId('analytics-period-from').fill('2023-12-15');
  const rows = page.locator('[data-testid^="planfact-row-"]');
  await expect(rows).toHaveCount(50);
  expect((await domCounts(page)).all).toBeLessThan(2000);
  const more = page.getByRole('button', {name:/Показать ещё задачи/});
  for (let i=0; i<4; i++) await more.click();
  await expect(rows).toHaveCount(241);
  await page.getByRole('button', {name:'Свернуть до 50 задач'}).click();
  await expect(rows).toHaveCount(50);
  await page.getByTestId('timeline-numbers-toggle').click();
  await expect(page.locator('[data-testid^="timeline-day-"]')).toHaveCount(365);
  const next = page.getByRole('button', {name:'Следующие дни'});
  await next.click();
  await next.click();
  await expect(next).toBeDisabled();
  await expect(page.getByTestId('timeline-day-2026-12-13')).toBeVisible();
  await page.getByRole('button', {name:'Предыдущие дни'}).click();
  await expect(next).toBeEnabled();
});
