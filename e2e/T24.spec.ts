import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';

test.use({ locale: 'ru-RU' });

const calendarFile = resolve(process.cwd(), 'tests/fixtures/calendar/ru-2026.json');

test('T24 the local calendar file is previewed and loaded only by an explicit command', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('settings-section-calendar').click();
  await expect(page.getByTestId('calendar-screen')).toBeVisible();

  await page.getByTestId('calendar-year').fill('2026');
  await page.getByTestId('calendar-file').setInputFiles(calendarFile);

  await expect(page.getByTestId('calendar-preview')).toBeVisible();
  await expect(page.getByTestId('calendar-summary-total')).toContainText('365');
  await expect(page.getByTestId('calendar-summary-holidays')).not.toContainText('0');
  await expect(page.getByTestId('calendar-summary-short')).toContainText('1');
  await expect(page.getByTestId('calendar-summary-saturdays')).not.toContainText('0');
  await expect(page.getByTestId('calendar-issues')).toHaveCount(0);

  // The markers of the sample days are shown in the preview.
  await expect(page.getByTestId('calendar-change-2026-11-03')).toContainText('*');
  await expect(page.getByTestId('calendar-change-2026-11-04')).toContainText('День народного единства');
  await expect(page.getByTestId('calendar-change-2026-12-31')).toContainText('выходной');

  await page.getByTestId('calendar-apply').click();
  await expect(page.getByTestId('calendar-notice')).toContainText('Календарь загружен');
});

test('T24 a manual correction is saved and shown in the list', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('settings-section-calendar').click();

  await page.getByTestId('calendar-manual-day').fill('2026-11-04');
  await page.getByTestId('calendar-manual-kind').selectOption('workday');
  await page.getByTestId('calendar-manual-minutes').fill('480');
  await page.getByTestId('calendar-manual-label').fill('Рабочий день по решению команды');
  await page.getByTestId('calendar-manual-save').click();

  await expect(page.getByTestId('calendar-notice')).toContainText('Ручная поправка сохранена');
  await expect(page.getByTestId('calendar-overrides')).toContainText('2026-11-04');
});
