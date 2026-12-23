import { test, expect } from '@playwright/test';

test.use({ locale: 'ru-RU' });

test('T28 the finished meeting shows the snapshot and exports Markdown without private notes', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');

  // A private note about an employee is written first.
  await page.getByTestId('nav-team').click();
  await page.getByTestId('team-list').getByRole('button', { name: /Сидоров/ }).click();
  await page.getByTestId('profile-tab-notes').click();
  await page.getByTestId('employee-note-input').fill('ЛИЧНАЯ-СТРОКА-не для экспорта');
  await page.getByTestId('employee-note-save').click();
  await expect(page.getByTestId('employee-notes')).toContainText('ЛИЧНАЯ-СТРОКА-не для экспорта');

  // The daily is finished.
  await page.getByTestId('nav-daily').click();
  await page.getByTestId('daily-discuss-TT-125').click();
  await page.getByTestId('daily-notes').fill('ОБЩАЯ-СТРОКА-договорились');
  await page.getByTestId('daily-notes').blur();
  await page.getByTestId('daily-finish').click();

  const snapshot = page.getByTestId('meeting-snapshot');
  await expect(snapshot).toBeVisible();
  await expect(page.getByTestId('snapshot-parents')).not.toHaveText('0');
  await expect(page.getByTestId('snapshot-discussed')).toHaveText('1');

  const markdown = page.getByTestId('snapshot-markdown');
  await expect(markdown).toContainText('## Этап 1');
  await expect(markdown).toContainText('## Этап 2');
  await expect(markdown).toContainText('ОБЩАЯ-СТРОКА-договорились');
  await expect(markdown).not.toContainText('ЛИЧНАЯ-СТРОКА-не для экспорта');

  // The sections of the export can be switched off.
  await page.getByTestId('snapshot-section-stage2').uncheck();
  await expect(markdown).not.toContainText('## Этап 2');
  await expect(markdown).toContainText('## Этап 1');
});

test('T28 the history of the meetings shows the finished meeting', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByTestId('nav-daily').click();
  await page.getByTestId('daily-finish').click();
  await expect(page.getByTestId('meeting-snapshot')).toBeVisible();

  await page.getByTestId('daily-history').click();
  await expect(page.getByTestId('meeting-history')).toBeVisible();
  await expect(page.getByTestId('meeting-history').getByRole('button')).not.toHaveCount(0);
});
