import { test, expect, type Download, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test.use({ locale: 'ru-RU' });

async function openAnalytics(page: Page): Promise<void> {
  await page.goto('/?analytics=demo');
  await page.getByTestId('nav-analytics').click();
  await expect(page.getByTestId('analytics-screen')).toBeVisible();
}

test('T32 the export dialog lists the files of the selection', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnalytics(page);

  await page.getByTestId('analytics-export').click();
  await expect(page.getByTestId('export-dialog')).toBeVisible();
  await expect(page.getByTestId('export-period')).toContainText('2026-12-07');
  await expect(page.getByTestId('export-file-TraceTeam-2026-12-07_2026-12-13.xlsx')).toBeVisible();

  // The CSV export holds the four sections of the table of the decisions.
  await page.getByTestId('export-format').selectOption('csv');
  await expect(page.getByTestId('export-file-Реестр задач.csv')).toBeVisible();
  await expect(page.getByTestId('export-file-Загрузка сотрудников.csv')).toBeVisible();
  await expect(page.getByTestId('export-file-Справочник сотрудников.csv')).toBeVisible();
  await expect(page.getByTestId('export-file-График отпусков.csv')).toBeVisible();
  // The planner and the analytics are only exported to Excel.
  await expect(page.getByTestId('export-files').locator('li')).toHaveCount(4);

  // The dialog can be closed without any file.
  await page.getByTestId('export-cancel').click();
  await expect(page.getByTestId('export-dialog')).toHaveCount(0);
});

test('T32 the CSV export of the load matches the screen', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnalytics(page);

  await page.getByTestId('analytics-export').click();
  await page.getByTestId('export-format').selectOption('csv');

  const downloads: Download[] = [];
  page.on('download', (download) => {
    downloads.push(download);
  });
  await page.getByTestId('export-confirm').click();
  await expect.poll(() => downloads.length).toBe(4);
  const names = downloads.map((download) => download.suggestedFilename());
  expect(names).toContain('Загрузка сотрудников.csv');
  expect(names).not.toContain('TraceTeam-2026-12-07_2026-12-13.xlsx');

  const download = downloads.find((item) => item.suggestedFilename() === 'Загрузка сотрудников.csv');
  expect(download).toBeTruthy();

  const path = await download!.path();
  const content = await readFile(path, 'utf8');
  const lines = content.split('\r\n').filter((line) => line.length > 0);
  expect(lines[0]).toContain('Сотрудник');
  // The row of the employee holds the same numbers as the screen.
  const sidorov = lines.find((line) => line.startsWith('Сидоров Алексей'));
  expect(sidorov).toBeTruthy();
  expect(sidorov).toContain(';48;40;120;');
  const petrov = lines.find((line) => line.startsWith('Петров Сергей'));
  expect(petrov).toContain(';52;40;130;');
  // The sum of the planned hours of the file equals the sum on the screen.
  const sum = lines
    .slice(1)
    .map((line) => Number(line.split(';')[2]))
    .reduce((total, value) => total + value, 0);
  expect(sum).toBe(344);
});

test('T32 the stale success message is cleared when the next export fails', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnalytics(page);

  await page.getByTestId('analytics-export').click();
  await page.getByTestId('export-format').selectOption('csv');
  const downloads: Download[] = [];
  page.on('download', (download) => {
    downloads.push(download);
  });
  await page.getByTestId('export-confirm').click();
  await expect(page.getByTestId('export-done')).toBeVisible();
  await expect.poll(() => downloads.length).toBe(4);

  // Changing the format clears the success of the previous set.
  await page.getByTestId('export-format').selectOption('xlsx');
  await expect(page.getByTestId('export-done')).toHaveCount(0);
  await page.getByTestId('export-confirm').click();
  await expect(page.getByTestId('export-error')).toContainText('настольном приложении');
  await expect(page.getByTestId('export-done')).toHaveCount(0);
});

test('T32 the Excel export is written by the native side only', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnalytics(page);

  await page.getByTestId('analytics-export').click();
  await page.getByTestId('export-format').selectOption('xlsx');
  await page.getByTestId('export-confirm').click();

  // The browser preview does not pretend to write a book.
  await expect(page.getByTestId('export-error')).toContainText('настольном приложении');
  await expect(page.getByTestId('export-done')).toHaveCount(0);
});
