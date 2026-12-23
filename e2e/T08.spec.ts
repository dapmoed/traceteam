import { test, expect } from '@playwright/test';

test('T08 autosave debounce, immediate field, disk error, record switch and retry', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('t08-harness')).toBeVisible();

  const title = page.getByTestId('t08-title');
  const desc = page.getByTestId('t08-description');
  const status = page.getByTestId('t08-status');
  const stored = page.getByTestId('t08-stored');

  // Debounced text: pending state first, then confirmation and stored value
  await title.fill('Новое имя');
  await expect(status).toHaveText('Сохранение…');
  await expect(status).toHaveText('Изменения сохранены', { timeout: 6000 });
  await expect(stored).toHaveText('Новое имя');

  // Immediate field (select/status-like) is confirmed
  await desc.fill('Новое описание');
  await expect(status).toHaveText('Изменения сохранены', { timeout: 6000 });

  // Disk failure: error reason shown, stored title stays old
  await page.getByTestId('t08-fail').click();
  await title.fill('Черновик при ошибке');
  await expect(status).toHaveText('Нет места на диске', { timeout: 6000 });
  await expect(stored).toHaveText('Новое имя');

  // Switching to another record and back keeps the unsaved draft in the form
  await page.getByTestId('t08-record').selectOption({ label: 'TT-128' });
  await expect(title).not.toHaveValue('Черновик при ошибке');
  await page.getByTestId('t08-record').selectOption({ label: 'TT-127' });
  await expect(title).toHaveValue('Черновик при ошибке');

  // Retry after the disk recovers saves the draft without loss
  await page.getByTestId('t08-fail').click();
  await page.getByTestId('t08-retry').click();
  await expect(status).toHaveText('Изменения сохранены', { timeout: 6000 });
  await expect(stored).toHaveText('Черновик при ошибке');
});

test('T08 second record draft is independent from the first', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByTestId('nav-settings').click();
  const title = page.getByTestId('t08-title');
  await page.getByTestId('t08-record').selectOption({ label: 'TT-128' });
  await title.fill('Заголовок 128');
  await expect(page.getByTestId('t08-status')).toHaveText('Изменения сохранены', { timeout: 6000 });
  await page.getByTestId('t08-record').selectOption({ label: 'TT-127' });
  await expect(title).not.toHaveValue('Заголовок 128');
  await page.getByTestId('t08-record').selectOption({ label: 'TT-128' });
  await expect(title).toHaveValue('Заголовок 128');
});
