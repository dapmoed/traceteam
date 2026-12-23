import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';

test.use({ locale: 'ru-RU' });

const csvFile = resolve(process.cwd(), 'tests/fixtures/absences/sample.csv');

test('T25 the absence file is previewed with line numbers and applied only after the confirmation', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByTestId('nav-team').click();
  await page.getByTestId('team-import-toggle').click();
  await expect(page.getByTestId('absence-import')).toBeVisible();

  await page.getByTestId('absence-file').setInputFiles(csvFile);
  await expect(page.getByTestId('absence-preview')).toBeVisible();

  // The rows keep their line numbers, the invalid date is reported.
  await expect(page.getByTestId('absence-row-2')).toContainText('Отпуск');
  await expect(page.getByTestId('absence-row-3')).toContainText('Отгул');
  await expect(page.getByTestId('absence-row-4')).toContainText('Ошибка');
  await expect(page.getByTestId('absence-row-4')).toContainText('раньше');

  // The replan shows the affected work of the employee with the day off.
  await expect(page.getByTestId('schedule-conflicts')).toContainText('Сидоров');

  await page.getByTestId('absence-apply').click();
  await expect(page.getByTestId('absence-notice')).toContainText('Отсутствия сохранены');
});

test('T25 the template of the import is offered', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByTestId('nav-team').click();
  await page.getByTestId('team-import-toggle').click();
  await expect(page.getByTestId('absence-template')).toBeVisible();
});
