import { test, expect, type Page } from '@playwright/test';

test.use({ locale: 'ru-RU' });

async function openAnalytics(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByTestId('nav-analytics').click();
  await expect(page.getByTestId('analytics-screen')).toBeVisible();
}

test('T31 the dashboard shows the numbers of the mockup', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnalytics(page);

  // The load of the week: 344 h of 384 h and 90%.
  await expect(page.getByTestId('analytics-load-hours')).toContainText('344 из 384 ч');
  await expect(page.getByTestId('analytics-load-hours')).toContainText('90%');
  // The duration of the week: 69 task days of 48 available days and 144%.
  await expect(page.getByTestId('workload-total-days')).toContainText('69 из 48 дн.');
  await expect(page.getByTestId('workload-total-days')).toContainText('144%');
  await expect(page.getByTestId('analytics-above-norm')).toContainText('2 из 10 сотрудников');

  // Both levels are shown as separate rows with the same report.
  await expect(page.getByTestId('totals-upper-total')).not.toBeEmpty();
  await expect(page.getByTestId('totals-atomic-hours')).toHaveText('344 ч');
  await expect(page.getByTestId('totals-atomic-days')).toHaveText('69');
  await expect(page.getByTestId('totals-upper-hours')).toHaveText('344 ч');

  // The structure of the hours by the work types.
  await expect(page.getByTestId('worktype-hours-Разработка')).toHaveText('172 ч');
  await expect(page.getByTestId('worktype-hours-Тестирование')).toHaveText('86 ч');
  await expect(page.getByTestId('worktype-hours-Аналитика')).toHaveText('43 ч');
  await expect(page.getByTestId('worktype-hours-Ревью')).toHaveText('43 ч');

  // The agreed deadlines of the mockup: 2 of 3 and 1 of 3.
  await expect(page.getByTestId('deadlines-current')).toContainText('67% (2 из 3)');
  await expect(page.getByTestId('deadlines-initial')).toContainText('33% (1 из 3)');
  await expect(page.getByTestId('deadlines-overdue')).toContainText('Просрочено: 1');
  await expect(page.getByTestId('deadlines-at-risk')).toContainText('В зоне риска: 1');
});

test('T31 the peak of the load is 24 h of Sidorov on Monday', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnalytics(page);

  const sidorov = page.getByTestId('workload-list').locator('[data-employee="Сидоров Алексей"]');
  await expect(sidorov).toContainText('120%');
  await expect(sidorov).toContainText('48 ч');
  await expect(sidorov).toContainText('пик 24 ч');
  // The daily excess and the weekly excess belong to different intervals.
  await expect(sidorov).toContainText('07.12.2026');
});

test('T31 the filter changes every block of the same report', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnalytics(page);

  await page.getByTestId('analytics-filter-employees-summary').click();
  await page.getByTestId('analytics-filter-employees-Сидоров Алексей').check();
  await page.getByTestId('analytics-filter-employees-summary').click();

  // The load of the selection follows the same report.
  await expect(page.getByTestId('analytics-load-hours')).toContainText('48 из 40 ч');
  await expect(page.getByTestId('analytics-load-hours')).toContainText('120%');
  await expect(page.getByTestId('workload-total-days')).toContainText('9 из 5 дн.');
  await expect(page.getByTestId('totals-atomic-hours')).toHaveText('48 ч');
  await expect(page.getByTestId('workload-list').locator('li')).toHaveCount(1);

  // The reset of the filter returns the whole team.
  await page.getByTestId('analytics-filter-panel').getByTestId('analytics-filter-toggle').click();
  await page.getByTestId('analytics-filter-reset').click();
  await expect(page.getByTestId('analytics-load-hours')).toContainText('344 из 384 ч');
});

test('T31 the period of the report is changed by the screen', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnalytics(page);

  await expect(page.getByTestId('analytics-period')).toContainText('7–13 декабря 2026');
  await page.getByTestId('analytics-period-prev').click();
  await expect(page.getByTestId('analytics-period')).toContainText('30 ноября – 6 декабря 2026');
  // The base of the comparison has its own work.
  await expect(page.getByTestId('analytics-load-hours')).toContainText('36 из 400 ч');

  await page.getByTestId('analytics-period-next').click();
  await expect(page.getByTestId('analytics-period')).toContainText('7–13 декабря 2026');
  await expect(page.getByTestId('analytics-load-hours')).toContainText('344 из 384 ч');
});

test('T31 the comparison of the periods uses the same filters', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnalytics(page);

  await page.getByTestId('analytics-comparison-select').selectOption('previous');
  await expect(page.getByTestId('analytics-comparison')).toBeVisible();
  await expect(page.getByTestId('comparison-upper')).toContainText('ч');
  await expect(page.getByTestId('comparison-upper')).toContainText('+');
});

test('T31 the forecast does not announce a weekend or an absence as a free window', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnalytics(page);

  const days = await page
    .getByTestId('forecast-list')
    .locator('[data-day]')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-day')));
  expect(days.length).toBeGreaterThan(0);
  expect(days).not.toContain('2026-12-12');
  expect(days).not.toContain('2026-12-13');

  // The day off of Morozov and of Sokolova is never a free window.
  const morozov = await page
    .getByTestId('forecast-list')
    .locator('[data-employee="Морозов Игорь"] [data-day]')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-day')));
  expect(morozov).not.toContain('2026-12-08');
  const sokolova = await page
    .getByTestId('forecast-list')
    .locator('[data-employee="Соколова Елена"] [data-day]')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-day')));
  expect(sokolova).not.toContain('2026-12-11');
});

test('T31 the screen has no archive of alternative reports', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnalytics(page);

  // The single screen with the blocks of the report, without the tabs of the archive.
  await expect(page.getByTestId('analytics-screen')).toBeVisible();
  await expect(page.getByTestId('analytics-totals')).toBeVisible();
  await expect(page.getByTestId('analytics-timeline')).toBeVisible();
  await expect(page.getByTestId('analytics-workload')).toBeVisible();
  await expect(page.getByTestId('analytics-deadlines')).toBeVisible();
  await expect(page.getByTestId('analytics-worktypes')).toBeVisible();
  await expect(page.getByTestId('analytics-forecast')).toBeVisible();
  await expect(page.getByRole('tablist')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Сводка' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Отчёты' })).toHaveCount(0);
});

test('T31 the last employee of the load is reachable by scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnalytics(page);

  const rows = page.getByTestId('workload-list').locator('li');
  await expect(rows).toHaveCount(10);
  const last = rows.last();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeVisible();
  await expect(last.locator('.an-workload-name')).not.toBeEmpty();
});
