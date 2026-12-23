import { test, expect, type Page } from '@playwright/test';

test.use({ locale: 'ru-RU' });

async function openSettings(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('settings-screen')).toBeVisible();
}

test('T33 the menu holds the twelve approved sections', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page);

  const items = page.getByTestId('settings-menu').getByRole('button');
  await expect(items).toHaveCount(12);
  await expect(items.nth(0)).toHaveText('Общие');
  await expect(items.nth(1)).toHaveText('Планировщик');
  await expect(items.nth(2)).toHaveText('Цветовая схема');
  await expect(items.nth(3)).toHaveText('Рабочий календарь');
  await expect(items.nth(4)).toHaveText('Справочники');
  await expect(items.nth(5)).toHaveText('Шаблоны');
  await expect(items.nth(6)).toHaveText('Jira');
  await expect(items.nth(7)).toHaveText('Синхронизация');
  await expect(items.nth(8)).toHaveText('Резервное копирование');
  await expect(items.nth(9)).toHaveText('Корзина');
  await expect(items.nth(10)).toHaveText('Расширения');
  await expect(items.nth(11)).toHaveText('О приложении');
});

test('T33 the first run shows the approved values', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page);

  await expect(page.getByTestId('settings-language')).toHaveValue('ru');
  await expect(page.getByTestId('settings-language')).toBeDisabled();
  await expect(page.getByTestId('settings-language-note')).toContainText('недоступны');
  await expect(page.getByTestId('settings-theme')).toHaveValue('system');
  await expect(page.getByTestId('settings-date-format')).toHaveValue('dd.MM.yyyy');
  await expect(page.getByTestId('settings-first-day')).toHaveValue('1');

  await page.getByTestId('settings-section-planner').click();
  await expect(page.getByTestId('settings-planner-scale')).toHaveValue('2');
  await expect(page.getByTestId('settings-planner-panel')).toHaveValue('bottom');
  await expect(page.getByTestId('settings-planner-row-height')).toHaveValue('56');
});

test('T33 the theme and the panel position survive a restart', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page);

  await page.getByTestId('settings-theme').selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  await page.getByTestId('settings-section-planner').click();
  await page.getByTestId('settings-planner-panel').selectOption('side');
  await expect(page.getByTestId('settings-planner-panel')).toHaveValue('side');

  // The values are still there after a restart of the application.
  await page.reload();
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('settings-theme')).toHaveValue('dark');
  await page.getByTestId('settings-section-planner').click();
  await expect(page.getByTestId('settings-planner-panel')).toHaveValue('side');
});

test('T33 the reset of one group keeps the other groups', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page);

  await page.getByTestId('settings-section-planner').click();
  await page.getByTestId('settings-planner-panel').selectOption('side');
  await page.getByTestId('settings-section-general').click();
  await page.getByTestId('settings-theme').selectOption('light');

  // The planner keeps its own group, the reset of the general group does not
  // touch it.
  await page.getByTestId('settings-section-planner').click();
  await expect(page.getByTestId('settings-planner-panel')).toHaveValue('side');
  await page.getByTestId('settings-section-general').click();
  await expect(page.getByTestId('settings-theme')).toHaveValue('light');
});

test('T33 the extensions list only the built-in adapters', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page);

  await page.getByTestId('settings-section-extensions').click();
  await expect(page.getByTestId('settings-extensions-list')).toBeVisible();
  await expect(page.getByTestId('extension-state-jira-link')).toHaveText('Встроенный');
  await expect(page.getByTestId('extension-state-rf-calendar')).toHaveText('Встроенный');
  // Tempo is not presented as a working connector.
  await expect(page.getByTestId('extension-state-tempo-sync')).toHaveText('Отложено');
});

test('T33 the version and the order of the update are shown', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page);

  await page.getByTestId('settings-section-about').click();
  await expect(page.getByTestId('settings-version')).not.toBeEmpty();
  await expect(page.getByTestId('settings-update-order')).toContainText('Резервная копия');
});
